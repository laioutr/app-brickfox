import { BrickfoxError } from './brickfoxError';
import type { TaskLogger } from '@laioutr-core/core-types/tasks';

/** Reports brickfox takes in one call. */
const REPORTS_PER_CALL = 500;
/** After so many calls in a row brickfox is not taking them, and each may cost a minute of the run. */
const FAILURES = 3;
/** Reports kept for the end of the run. */
const KEPT = 20_000;

interface Report {
  action?: string;
  externalEntityId: string;
}

const keyOf = ({ action = '', externalEntityId }: Report) => `${action} ${externalEntityId}`;

/**
 * Tells brickfox what its users read at each record. The work itself is done by then, so brickfox not taking it never ends
 * the run: what it did not take is sent once more by `finish`, which says in the log what stayed untold.
 */
export function reportsTo<R extends Report>(send: (reports: readonly R[]) => Promise<void>, log: TaskLogger) {
  const waiting = new Map<string, R>();
  let failures = 0;
  let dropped = 0;
  let reason = '';

  async function isSent(reports: readonly R[]) {
    try {
      await send(reports);
    } catch (error) {
      if (!(error instanceof BrickfoxError)) throw error;
      failures += 1;
      reason = error.message;
      return false;
    }
    failures = 0;
    // An older word on the same record must not follow the newer one.
    for (const report of reports) waiting.delete(keyOf(report));
    return true;
  }

  async function sendAll(reports: readonly R[]) {
    for (let at = 0; at < reports.length; at += REPORTS_PER_CALL) {
      const part = reports.slice(at, at + REPORTS_PER_CALL);
      if (failures < FAILURES && (await isSent(part))) continue;
      for (const report of part) {
        if (waiting.size < KEPT || waiting.has(keyOf(report))) waiting.set(keyOf(report), report);
        else dropped += 1;
      }
    }
  }

  return {
    tell: sendAll,
    async finish() {
      if (waiting.size > 0) {
        failures = 0;
        await sendAll([...waiting.values()]);
      }
      const reports = waiting.size + dropped;
      if (reports > 0)
        log.warn('brickfox did not take the word on some records, so it does not show what became of them', { reports, reason });
    },
  };
}
