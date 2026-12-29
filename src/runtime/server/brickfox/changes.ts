import { BrickfoxError } from './brickfoxError';
import { BrickfoxTimeout } from './brickfoxTimeout';
import type { BrickfoxClient } from './client';

/** Far more than any catalogue has; a list that goes on past it repeats itself. */
const MAX_PAGES = 20_000;
/** The page sizes tried when brickfox takes too long to answer one. */
const SMALLER_PAGES = [25, 5];

/**
 * The changes of one of brickfox's lists, a page at a time. brickfox counts a page as collected only once the next one is
 * asked for, so a page whose handling throws is handed out again by the next run; the last page is acknowledged by one
 * more read. `fullExport` starts from the beginning; from `onStarted` on brickfox knows where that read stands.
 */
export async function* changesOf(
  brickfox: BrickfoxClient,
  list: string,
  {
    fullExport,
    limit,
    onStarted,
    isAsked = true,
  }: {
    fullExport: boolean;
    limit?: number;
    onStarted?: () => Promise<void>;
    /** Whether the list acknowledges only when asked to. */ isAsked?: boolean;
  }
) {
  const limits = limit ? [limit, ...SMALLER_PAGES] : [undefined];
  let position: Record<string, string> = fullExport ? { fullExport: 'true' } : {};

  /** The same cursor may be asked for again: nothing is lost by it. */
  async function read() {
    for (;;) {
      const [size] = limits;
      try {
        return await brickfox.get(list, { ...(isAsked && { acknowledge: '1' }), ...(size && { limit: String(size) }), ...position });
      } catch (error) {
        if (!(error instanceof BrickfoxTimeout) || limits.length === 1) throw error;
        limits.shift();
      }
    }
  }

  let isStarted = false;
  async function started() {
    if (!isStarted) await onStarted?.();
    isStarted = true;
  }

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { elements, nextCursor, hasMore } = await read();
    if (!Array.isArray(elements) || typeof nextCursor !== 'string' || nextCursor === '') {
      throw new BrickfoxError('brickfox gave an answer that cannot be read.');
    }
    if (page > 0) await started();
    if (elements.length > 0) yield elements as unknown[];
    else if (hasMore !== true) return started();
    position = { cursor: nextCursor };
  }
  throw new BrickfoxError(`brickfox did not come to an end of ${list}.`);
}
