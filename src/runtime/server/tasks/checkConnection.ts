import { z } from 'zod/v4';
import { useRuntimeConfig } from '#imports';
import { checkConnection } from '../checkConnection';
import { clientsOf } from '../clients';
import { defineBrickfox } from '../middleware/defineBrickfox';
import { settingsOf } from '../settings';

export default defineBrickfox.task({
  name: 'check-connection',
  description: 'Signs in at brickfox and at Productr and reads one thing of each. Changes nothing.',
  input: z.object({}),
  // Repeated failed sign-ins could make brickfox lock the access.
  retries: 0,
  concurrency: { max: 1, whenFull: 'skip' },
  run: async (_input, ctx) => {
    const { brickfox, productr } = clientsOf(settingsOf(useRuntimeConfig()), { signal: ctx.signal, checkAgain: true });
    const found = await checkConnection(brickfox, productr);
    ctx.log.info('brickfox and Productr answered', found);
    return found;
  },
});
