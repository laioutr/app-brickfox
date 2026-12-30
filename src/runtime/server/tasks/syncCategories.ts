import { z } from 'zod/v4';
import { useRuntimeConfig } from '#imports';
import { isWeeklyExport, syncCategories } from '../categories/syncCategories';
import { clientsOf } from '../clients';
import { defineBrickfox } from '../middleware/defineBrickfox';
import { settingsIfSet } from '../settings';

export default defineBrickfox.task({
  name: 'sync-categories',
  description: "Takes brickfox's changed categories over into Productr, below the category brickfox. Every category on Sundays.",
  input: z.object({
    fullExport: z.boolean().optional().describe('Reads every category instead of the changed ones.'),
  }),
  on: { cron: '7 * * * *' },
  timeout: '1h',
  // brickfox shares its changes out between two reads at the same time.
  concurrency: { max: 1, whenFull: 'skip' },
  run: async ({ fullExport }, ctx) => {
    const settings = settingsIfSet(useRuntimeConfig(), ctx.log);
    if (!settings) return undefined;
    const { brickfox, productr } = clientsOf(settings, { signal: ctx.signal });
    const done = await syncCategories(brickfox, productr, ctx.log, { fullExport: fullExport ?? isWeeklyExport(new Date()) });
    ctx.log.info('Categories taken over', done);
    return done;
  },
});
