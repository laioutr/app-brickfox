import { startOfOrders } from './orders/startOfOrders';
import { readPlaces } from './prices/places';
import { readFamily } from './products/familyModel';
import type { BrickfoxClient } from './brickfox/client';
import type { CheckoutrClient } from './checkoutr/client';
import type { ProductrClient } from './productr/client';
import type { BrickfoxSettings } from './settings';

/** Reads what the settings name as the tasks do, and fails with everything that is wrong at once. */
async function checkSettings(productr: ProductrClient, settings: BrickfoxSettings) {
  const { productrFamily, productrFamilyVariant, checkoutrOrdersFrom } = settings;
  const checks = await Promise.allSettled([
    (async () => {
      if (productrFamilyVariant && !productrFamily) throw new Error('The setting Family variant needs the setting Family, which is empty.');
    })(),
    productrFamily ? readFamily(productr, productrFamily, productrFamilyVariant || undefined) : undefined,
    readPlaces(productr, settings),
    (async () => checkoutrOrdersFrom && startOfOrders(checkoutrOrdersFrom))(),
  ]);
  const problems = checks.flatMap((check) => (check.status === 'rejected' ? [check.reason instanceof Error ? check.reason.message : String(check.reason)] : []));
  if (problems.length > 0) throw new Error([...new Set(problems)].join(' '));
}

/** Reads one thing of each side, of Checkoutr only where its token is set, and what the settings name. Nothing is written, and no change is acknowledged at brickfox. */
export async function checkConnection(
  brickfox: BrickfoxClient,
  productr: ProductrClient,
  settings: BrickfoxSettings,
  checkoutr?: CheckoutrClient
) {
  // Without a `cursor` this read acknowledges nothing, so no status change is lost to a later sync.
  const status = await brickfox.get('orderstatus', { limit: '1' });
  if (typeof status.nextCursor !== 'string') throw new Error('brickfox gave an answer that cannot be read.');
  const { priceLists, sources, locales } = await productr.fileColumns();
  if (checkoutr) await checkoutr.waitingOrders().next();
  await checkSettings(productr, settings);
  return { priceLists: priceLists.length, stockSources: sources.length, languages: locales.length };
}
