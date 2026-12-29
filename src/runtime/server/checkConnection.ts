import type { BrickfoxClient } from './brickfox/client';
import type { CheckoutrClient } from './checkoutr/client';
import type { ProductrClient } from './productr/client';

/** Reads one thing of each side, of Checkoutr only where its token is set. Nothing is written, and no change is acknowledged at brickfox. */
export async function checkConnection(brickfox: BrickfoxClient, productr: ProductrClient, checkoutr?: CheckoutrClient) {
  // Without a `cursor` this read acknowledges nothing, so no status change is lost to a later sync.
  const status = await brickfox.get('orderstatus', { limit: '1' });
  if (typeof status.nextCursor !== 'string') throw new Error('brickfox gave an answer that cannot be read.');
  const { priceLists, sources, locales } = await productr.fileColumns();
  if (checkoutr) await checkoutr.waitingOrders().next();
  return { priceLists: priceLists.length, stockSources: sources.length, languages: locales.length };
}
