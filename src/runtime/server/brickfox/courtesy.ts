import { BrickfoxError } from './brickfoxError';

/** After so many in a row brickfox is not taking them, and each may cost a minute of the run. */
const FAILURES = 3;

/**
 * Sends brickfox what its users read in its log. The work itself is done by then, so brickfox not taking the word is
 * reported and never ends the run.
 */
export function courtesyOf(report: (message: string, fields: Record<string, string>) => void) {
  let failures = 0;
  return async (send: () => Promise<void>, message: string, fields: Record<string, string>) => {
    if (failures >= FAILURES) return;
    try {
      await send();
      failures = 0;
    } catch (error) {
      if (!(error instanceof BrickfoxError)) throw error;
      failures += 1;
      report(message, { ...fields, reason: error.message });
    }
  };
}
