import { createBrickfoxClient } from './brickfox/client';
import { RefusedAccess } from './brickfox/refusedAccess';
import { createCheckoutrClient } from './checkoutr/client';
import { createProductrClient } from './productr/client';
import type { BrickfoxSettings } from './settings';

const refused = new RefusedAccess();

/** Both sides, signed in with the settings. `checkAgain` sends an access brickfox refused before once more. */
export function clientsOf(
  { brickfoxEmail: email, brickfoxPassword: password, productrToken }: BrickfoxSettings,
  { signal, checkAgain = false }: { signal: AbortSignal; checkAgain?: boolean }
) {
  const access = { email, password };
  if (checkAgain) refused.forget(access);
  return { brickfox: createBrickfoxClient(access, { signal, refused }), productr: createProductrClient(productrToken, { signal }) };
}

export const checkoutrOf = ({ checkoutrToken }: BrickfoxSettings, signal: AbortSignal) => createCheckoutrClient(checkoutrToken, { signal });
