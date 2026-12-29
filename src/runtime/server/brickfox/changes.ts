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
 * more read. `fullExport` starts from the beginning.
 */
export async function* changesOf(brickfox: BrickfoxClient, list: string, { fullExport, limit }: { fullExport: boolean; limit?: number }) {
  const limits = limit ? [limit, ...SMALLER_PAGES] : [undefined];
  let position: Record<string, string> = fullExport ? { fullExport: 'true' } : {};

  /** The same cursor may be asked for again: nothing is lost by it. */
  async function read() {
    for (;;) {
      const [size] = limits;
      try {
        return await brickfox.get(list, { acknowledge: '1', ...(size && { limit: String(size) }), ...position });
      } catch (error) {
        if (!(error instanceof BrickfoxTimeout) || limits.length === 1) throw error;
        limits.shift();
      }
    }
  }

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { elements, nextCursor, hasMore } = await read();
    if (!Array.isArray(elements) || typeof nextCursor !== 'string' || nextCursor === '') {
      throw new BrickfoxError('brickfox gave an answer that cannot be read.');
    }
    if (elements.length > 0) yield elements as unknown[];
    else if (hasMore !== true) return;
    position = { cursor: nextCursor };
  }
  throw new BrickfoxError(`brickfox did not come to an end of ${list}.`);
}
