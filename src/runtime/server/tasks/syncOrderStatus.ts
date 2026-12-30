import { z } from 'zod/v4';
import { useRuntimeConfig } from '#imports';
import { checkoutrOf, clientsOf } from '../clients';
import { defineBrickfox } from '../middleware/defineBrickfox';
import { syncOrderStatus } from '../orders/syncOrderStatus';
import { settingsIfSet } from '../settings';

export default defineBrickfox.task({
  name: 'sync-order-status',
  description: 'Takes what brickfox shipped and got back over into Checkoutr. A cancellation is only reported.',
  input: z.object({
    skipUnknown: z.boolean().optional().describe('Goes past statuses of orders Checkoutr does not know, which are lost then.'),
  }),
  on: { cron: '2-59/5 * * * *' },
  timeout: '1h',
  // brickfox keeps one place in the list for the access.
  concurrency: { max: 1, whenFull: 'skip' },
  run: async ({ skipUnknown }, ctx) => {
    const settings = settingsIfSet(useRuntimeConfig(), ctx.log);
    if (!settings) return undefined;
    if (!settings.checkoutrToken) {
      ctx.log.info('No order status is taken over: the settings hold no Checkoutr token');
      return undefined;
    }
    const { brickfox } = clientsOf(settings, { signal: ctx.signal });
    const done = await syncOrderStatus(brickfox, checkoutrOf(settings, ctx.signal), ctx.log, { skipUnknown });
    ctx.log.info('Order status taken over', done);
    return done;
  },
});
