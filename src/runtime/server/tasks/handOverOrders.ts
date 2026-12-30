import { z } from 'zod/v4';
import { useNitroApp, useRuntimeConfig } from '#imports';
import { checkoutrOf, clientsOf } from '../clients';
import { defineBrickfox } from '../middleware/defineBrickfox';
import { handOverOrders } from '../orders/handOverOrders';
import { startOfOrders } from '../orders/startOfOrders';
import { settingsIfSet } from '../settings';

export default defineBrickfox.task({
  name: 'hand-over-orders',
  description: "Hands Checkoutr's paid orders over to brickfox, from the day the settings name.",
  input: z.object({
    handledByHand: z
      .array(z.string().max(100))
      .max(1000)
      .optional()
      .describe('Numbers of orders entered in brickfox by hand: marked as taken over in Checkoutr and never sent.'),
  }),
  on: { cron: '*/5 * * * *' },
  timeout: '1h',
  concurrency: { max: 1, whenFull: 'skip' },
  run: async ({ handledByHand }, ctx) => {
    const settings = settingsIfSet(useRuntimeConfig(), ctx.log);
    if (!settings) return undefined;
    if (!settings.checkoutrToken || !settings.checkoutrOrdersFrom) {
      ctx.log.info('No orders are handed over: the settings name no Checkoutr token or no day to begin');
      return undefined;
    }
    const from = startOfOrders(settings.checkoutrOrdersFrom);
    if (from.getTime() > Date.now()) {
      ctx.log.info('No orders are handed over yet', { from: from.toISOString() });
      return undefined;
    }
    const { hooks } = useNitroApp();
    const clients = { ...clientsOf(settings, { signal: ctx.signal }), checkoutr: checkoutrOf(settings, ctx.signal) };
    const done = await handOverOrders(clients, ctx.log, {
      from,
      handledByHand,
      mapOrder: (context) => hooks.callHook('brickfox:order', context),
    });
    ctx.log.info('Orders handed over', done);
    return done;
  },
});
