import { type BrickfoxClient, BrickfoxError } from './client';

/** Far more than any catalogue has; a list that goes on past it repeats itself. */
const MAX_PAGES = 2000;

/**
 * The changes of one of brickfox's lists, a page at a time. brickfox counts a page as collected only once the next one is
 * asked for, so a page whose handling throws is handed out again by the next run; the last page is acknowledged by one
 * more read. `fullExport` starts from the beginning.
 */
export async function* changesOf(brickfox: BrickfoxClient, list: string, { fullExport }: { fullExport: boolean }) {
  let query: Record<string, string> = fullExport ? { acknowledge: '1', fullExport: 'true' } : { acknowledge: '1' };
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { elements, nextCursor, hasMore } = await brickfox.get(list, query);
    if (!Array.isArray(elements) || typeof nextCursor !== 'string' || nextCursor === '') {
      throw new BrickfoxError('brickfox gave an answer that cannot be read.');
    }
    if (elements.length > 0) yield elements as unknown[];
    else if (hasMore !== true) return;
    query = { acknowledge: '1', cursor: nextCursor };
  }
  throw new BrickfoxError(`brickfox did not come to an end of ${list}.`);
}
