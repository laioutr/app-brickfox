import type { FileColumns, PriceList, ProductrClient } from '../productr/client';
import type { BrickfoxSettings } from '../settings';
import { ProductrError } from '../productr/productrError';
import { sameKey } from '../products/familyModel';

/** The source every project has. */
const DEFAULT_SOURCE = 'default';

type ListsByCurrency = ReadonlyMap<string, PriceList>;

/** Where brickfox's prices and stock go in Productr. */
export interface Places {
  regular: ListsByCurrency;
  sale: ListsByCurrency;
  recommended: ListsByCurrency;
  /** The source of a warehouse, by brickfox's id of it. */
  sourceOf: (location: string) => string | undefined;
  /** Whether anything can be placed at all. */
  isAny: boolean;
}

const KINDS = {
  regular: { setting: 'productrPriceList', label: 'Price list' },
  sale: { setting: 'productrSalePriceList', label: 'Sale price list' },
  recommended: { setting: 'productrRecommendedPriceList', label: 'Recommended price list' },
} as const;

const keysOf = (setting: string) =>
  setting
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);

/** The lists one setting names, one per currency; a price on a list of another kind would be charged or shown wrongly. */
function listsOf(kind: keyof typeof KINDS, keys: string[], lists: readonly PriceList[]): ListsByCurrency {
  const { label } = KINDS[kind];
  const byCurrency = new Map<string, PriceList>();
  for (const key of keys) {
    const list = lists.find((one) => one.key === key);
    if (!list) throw new ProductrError(`Productr has no price list with the key ${key}, which the setting ${label} names.`);
    if (list.kind !== kind)
      throw new ProductrError(`The price list ${key} in the setting ${label} is of the kind ${list.kind}, not ${kind}.`);
    if (byCurrency.has(list.currency)) throw new ProductrError(`The setting ${label} names two price lists in ${list.currency}.`);
    byCurrency.set(list.currency, list);
  }
  return byCurrency;
}

function sourceFinder(sources: FileColumns['sources'], all: string) {
  if (all) {
    if (!sources.some(({ key }) => key === all))
      throw new ProductrError(`Productr has no stock source with the key ${all}, which the setting Stock source names.`);
    return () => all;
  }
  const bySameKey = new Map(sources.map(({ key }) => [sameKey(key), key]));
  return (location: string) => sources.find(({ key }) => key === location)?.key ?? bySameKey.get(sameKey(location));
}

/** The lists and sources of the settings, or a failure that says which is wrong. */
export async function readPlaces(productr: ProductrClient, settings: BrickfoxSettings): Promise<Places> {
  const keys = {
    regular: keysOf(settings[KINDS.regular.setting]),
    sale: keysOf(settings[KINDS.sale.setting]),
    recommended: keysOf(settings[KINDS.recommended.setting]),
  };
  const isPriced = Object.values(keys).some(({ length }) => length > 0);
  const lists = isPriced ? await productr.priceLists() : [];
  const { sources } = await productr.fileColumns();
  const all = settings.productrStockSource.trim();
  return {
    regular: listsOf('regular', keys.regular, lists),
    sale: listsOf('sale', keys.sale, lists),
    recommended: listsOf('recommended', keys.recommended, lists),
    sourceOf: sourceFinder(sources, all),
    isAny: isPriced || all !== '' || sources.some(({ key }) => key !== DEFAULT_SOURCE),
  };
}
