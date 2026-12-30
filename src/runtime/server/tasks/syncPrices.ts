import { z } from 'zod/v4';
import { useRuntimeConfig } from '#imports';
import { clientsOf } from '../clients';
import { defineBrickfox } from '../middleware/defineBrickfox';
import { readPlaces } from '../prices/places';
import { isWeeklyPriceExport, syncPrices } from '../prices/syncPrices';
import { settingsIfSet } from '../settings';

export default defineBrickfox.task({
  name: 'sync-prices',
  description: "Takes brickfox's changed prices and stock over into Productr. All of them on Sundays.",
  input: z.object({
    fullExport: z
      .boolean()
      .optional()
      .describe('Reads every price and stock instead of the changed ones. Run it after a change of the settings.'),
  }),
  on: { cron: '*/5 * * * *' },
  timeout: '1h',
  // brickfox shares its changes out between two reads at the same time.
  concurrency: { max: 1, whenFull: 'skip' },
  run: async ({ fullExport }, ctx) => {
    const settings = settingsIfSet(useRuntimeConfig(), ctx.log);
    if (!settings) return undefined;
    const { brickfox, productr } = clientsOf(settings, { signal: ctx.signal });
    const done = await syncPrices(brickfox, productr, ctx.log, {
      places: await readPlaces(productr, settings),
      // Asked for once: a retry goes on where the attempt before broke off.
      fullExport: ctx.attempt === 1 && (fullExport ?? isWeeklyPriceExport(new Date())),
      signal: ctx.signal,
    });
    ctx.log.info('Prices and stock taken over', done);
    return done;
  },
});
