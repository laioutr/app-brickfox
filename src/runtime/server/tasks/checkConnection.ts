import { z } from 'zod/v4';
import { useRuntimeConfig } from '#imports';
import { checkConnection } from '../checkConnection';
import { checkoutrOf, clientsOf } from '../clients';
import { defineBrickfox } from '../middleware/defineBrickfox';
import { settingsOf } from '../settings';

export default defineBrickfox.task({
  name: 'check-connection',
  description: 'Signs in at brickfox, at Productr and, where its token is set, at Checkoutr and reads one thing of each. Changes nothing.',
  input: z.object({}),
  // Repeated failed sign-ins could make brickfox lock the access.
  retries: 0,
  concurrency: { max: 1, whenFull: 'skip' },
  run: async (_input, ctx) => {
    const settings = settingsOf(useRuntimeConfig());
    const { brickfox, productr } = clientsOf(settings, { signal: ctx.signal, checkAgain: true });
    const found = await checkConnection(brickfox, productr, settings.checkoutrToken ? checkoutrOf(settings, ctx.signal) : undefined);
    ctx.log.info('Every connected side answered', found);
    return found;
  },
});
