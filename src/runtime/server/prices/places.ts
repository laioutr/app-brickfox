import type { FileColumns, PriceList, ProductrClient } from '../productr/client';
import type { BrickfoxSettings } from '../settings';
import { slugged } from '../brickfox/values';
import { ProductrError } from '../productr/productrError';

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
  /** Whether the settings have every warehouse added up in one source. */
  isSummed: boolean;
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
function listsOf(kind: keyof typeof KINDS, keys: string[], lists: readonly PriceList[], problems: string[]): ListsByCurrency {
  const { label } = KINDS[kind];
  const byCurrency = new Map<string, PriceList>();
  for (const key of keys) {
    const list = lists.find((one) => one.key === key);
    if (!list) problems.push(`Productr has no price list with the key ${key}, which the setting ${label} names.`);
    else if (list.kind !== kind) problems.push(`The price list ${key} in the setting ${label} is of the kind ${list.kind}, not ${kind}.`);
    else if (byCurrency.has(list.currency)) problems.push(`The setting ${label} names two price lists in ${list.currency}.`);
    else byCurrency.set(list.currency, list);
  }
  return byCurrency;
}

function sourceFinder(sources: FileColumns['sources'], all: string, problems: string[]) {
  if (all) {
    if (!sources.some(({ key }) => key === all))
      problems.push(`Productr has no stock source with the key ${all}, which the setting Stock source names.`);
    return () => all;
  }
  /** Case and the kind of separator do not count, as long as they leave one source. */
  const loosely = (name: string) => {
    const found = sources.filter(({ key }) => slugged(key) === slugged(name));
    return found.length === 1 ? found[0]!.key : undefined;
  };
  // Productr's keys start with a letter, brickfox's ids may be numbers.
  return (location: string) =>
    slugged(location) === '' ? undefined : (
      (sources.find(({ key }) => key === location)?.key ?? loosely(location) ?? loosely(`brickfox-${location}`))
    );
}

/** The lists and sources of the settings, or a failure that names all that is wrong. */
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
  const problems: string[] = [];
  const places = {
    regular: listsOf('regular', keys.regular, lists, problems),
    sale: listsOf('sale', keys.sale, lists, problems),
    recommended: listsOf('recommended', keys.recommended, lists, problems),
    sourceOf: sourceFinder(sources, all, problems),
    isSummed: all !== '',
    isAny: isPriced || all !== '' || sources.some(({ key }) => key !== DEFAULT_SOURCE),
  };
  if (problems.length > 0) throw new ProductrError(problems.join(' '));
  return places;
}
