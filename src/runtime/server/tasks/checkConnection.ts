import { z } from 'zod/v4';
import { useRuntimeConfig } from '#imports';
import { createBrickfoxClient } from '../brickfox/client';
import { checkConnection } from '../checkConnection';
import { defineBrickfox } from '../middleware/defineBrickfox';
import { createProductrClient } from '../productr/client';
import { settingsOf } from '../settings';

export default defineBrickfox.task({
  name: 'check-connection',
  description: 'Signs in at brickfox and at Productr and reads one thing of each. Changes nothing.',
  input: z.object({}),
  // Repeated failed sign-ins could make brickfox lock the access.
  retries: 0,
  concurrency: { max: 1, whenFull: 'skip' },
  run: async (_input, ctx) => {
    const { brickfoxEmail, brickfoxPassword, productrToken } = settingsOf(useRuntimeConfig());
    const found = await checkConnection(
      createBrickfoxClient({ email: brickfoxEmail, password: brickfoxPassword }, { signal: ctx.signal }),
      createProductrClient(productrToken, { signal: ctx.signal })
    );
    ctx.log.info('brickfox and Productr answered', found);
    return found;
  },
});
