import { z } from 'zod/v4';
import { useNitroApp, useRuntimeConfig } from '#imports';
import { clientsOf } from '../clients';
import { defineBrickfox } from '../middleware/defineBrickfox';
import { readFamily } from '../products/familyModel';
import { isWeeklyProductExport, syncProducts } from '../products/syncProducts';
import { settingsIfSet } from '../settings';

export default defineBrickfox.task({
  name: 'sync-products',
  description: "Takes brickfox's changed products and variants over into Productr. Every product on Sundays.",
  input: z.object({
    fullExport: z.boolean().optional().describe('Reads every product instead of the changed ones.'),
  }),
  on: { cron: '3,18,33,48 * * * *' },
  timeout: '1h',
  // brickfox shares its changes out between two reads at the same time.
  concurrency: { max: 1, whenFull: 'skip' },
  run: async ({ fullExport }, ctx) => {
    const settings = settingsIfSet(useRuntimeConfig(), ctx.log);
    if (!settings) return undefined;
    if (!settings.productrFamily) {
      ctx.log.info('No products are taken over: the setting Family is empty');
      return undefined;
    }
    const { brickfox, productr } = clientsOf(settings, { signal: ctx.signal });
    const { hooks } = useNitroApp();
    const done = await syncProducts(brickfox, productr, ctx.log, {
      family: await readFamily(productr, settings.productrFamily, settings.productrFamilyVariant || undefined),
      fullExport: fullExport ?? isWeeklyProductExport(new Date()),
      isRetry: ctx.attempt > 1,
      mapProduct: (context) => hooks.callHook('brickfox:product', context),
      signal: ctx.signal,
    });
    ctx.log.info('Products taken over', done);
    return done;
  },
});
