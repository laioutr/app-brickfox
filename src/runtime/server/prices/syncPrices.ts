import { offersOf } from './brickfoxOffer';
import { cellsOf, type Sale, type Unplaced } from './offerCells';
import { askForPrices, importTree, renameTree } from './pricesPending';
import { salePrices } from './salePrices';
import type { BrickfoxClient } from '../brickfox/client';
import type { PriceList, ProductrClient } from '../productr/client';
import type { Places } from './places';
import type { TaskLogger } from '@laioutr-core/core-types/tasks';
import { changesOf } from '../brickfox/changes';
import { TREE_NAME } from '../categories/treeName';
import { nameSome } from '../nameSome';
import { ProductrRefusal } from '../productr/productrRefusal';
import { importProducts, type PreparedProduct } from '../products/importProducts';

const PRODUCTS_PER_PAGE = 100;
/** Currencies and warehouses one run names in its log. */
const NAMED = 50;

/** The run of Sunday 04:00 UTC reads everything, an hour after the products. */
export const isWeeklyPriceExport = (now: Date) => now.getUTCDay() === 0 && now.getUTCHours() === 4 && now.getUTCMinutes() < 5;

/** Takes brickfox's changed prices and stock over into Productr, for the variants it holds; the first time, all of them. */
export async function syncPrices(
  brickfox: BrickfoxClient,
  productr: ProductrClient,
  log: TaskLogger,
  { places, fullExport, signal, pollMs }: { places: Places; fullExport: boolean; signal?: AbortSignal; pollMs?: number }
) {
  const done = { changed: 0, salePrices: 0, refused: 0, valuesLeftOut: 0, notInProductr: 0, withoutId: 0 };
  if (!places.isAny) {
    log.info('No prices or stock are taken over: the settings name no price list and no stock source');
    return done;
  }
  // Asked for as the products' task does, so that a read longer than one run is gone on with by the next.
  if (fullExport) await askForPrices(productr);
  const tree = await importTree(productr);
  if (!tree || tree.label.en === TREE_NAME.categoriesMissing || tree.label.en === TREE_NAME.productsMissing) {
    log.info('The prices and stock wait until the first products were taken over');
    return done;
  }
  const report = nameSome(log);
  const unplaced: Unplaced = { currencies: new Set(), locations: new Set(), neverOutOfStock: 0, taxUnsaid: new Set() };
  const ignoredColumns = new Set<string>();
  const onSale = salePrices(productr);
  const isPending = tree.label.en === TREE_NAME.pricesMissing;

  async function settle(variant: string, variantId: string, list: PriceList, sale: Sale | undefined) {
    try {
      if (await onSale.settle(list, variantId, sale)) done.salePrices += 1;
    } catch (error) {
      if (!(error instanceof ProductrRefusal)) throw error;
      done.refused += 1;
      report('Productr refused a special price', { variant, list: list.key, reason: error.reason });
    }
  }

  async function takePage(records: unknown[]) {
    const products = records.map(offersOf);
    const linked = await productr.linkedVariants([
      ...new Set(products.flatMap(({ variants }) => variants.map(({ externalId }) => externalId))),
    ]);
    const prepared: PreparedProduct[] = [];
    const sales: Parameters<typeof settle>[] = [];
    for (const { externalId: product, variants, unnamed } of products) {
      done.withoutId += unnamed;
      const rows: PreparedProduct['rows'] = [];
      for (const variant of variants) {
        const { externalId } = variant;
        const variantId = linked.get(externalId);
        if (variantId === undefined) {
          done.notInProductr += 1;
          continue;
        }
        const offer = cellsOf(variant, places, unplaced, new Date());
        done.valuesLeftOut += offer.unfit.length;
        if (offer.unfit.length > 0)
          report('Prices or stock of a variant were left out', { variant: externalId, values: offer.unfit.join(', ') });
        if (Object.keys(offer.cells).length > 0) rows.push({ variant_id: variantId, external_id: externalId, ...offer.cells });
        for (const { list, sale } of offer.sales) sales.push([externalId, variantId, list, sale]);
      }
      if (rows.length > 0) prepared.push({ externalId: product, rows });
    }
    const imported = await importProducts(productr, prepared, { attributesOf: async () => undefined, report, signal, pollMs });
    for (const column of imported.ignored) ignoredColumns.add(column);
    done.changed += imported.changed;
    done.refused += imported.refused;
    done.valuesLeftOut += imported.valuesLeftOut;
    for (const sale of sales) await settle(...sale);
  }

  /** Variants that became new while the first page was read may have been passed over by it. */
  const markStarted = () =>
    renameTree(productr, ({ label, revision }) => {
      if (label.en !== TREE_NAME.pricesMissing) return undefined;
      return revision === tree.revision ? TREE_NAME.pricesReading : TREE_NAME.pricesAgain;
    });
  const markDone = () =>
    renameTree(productr, ({ label }) => {
      if (label.en === TREE_NAME.pricesReading) return TREE_NAME.done;
      return label.en === TREE_NAME.pricesAgain ? TREE_NAME.pricesMissing : undefined;
    });

  const pages = changesOf(brickfox, 'price-stock/sync', {
    fullExport: isPending,
    limit: PRODUCTS_PER_PAGE,
    ...(isPending && { onStarted: markStarted }),
  });
  for await (const records of pages) await takePage(records);
  if (tree.label.en !== TREE_NAME.done) await markDone();

  const named = (names: Set<string>) => ({ count: names.size, names: [...names].slice(0, NAMED).join(', ') });
  if (unplaced.currencies.size > 0) log.warn('The settings name no price list for these currencies', named(unplaced.currencies));
  if (unplaced.locations.size > 0)
    log.warn('Productr has no stock source with the key of these warehouses of brickfox', named(unplaced.locations));
  if (unplaced.taxUnsaid.size > 0)
    log.warn('Prices went to these lists though brickfox or the list does not say whether they include tax', named(unplaced.taxUnsaid));
  if (unplaced.neverOutOfStock > 0)
    log.warn('Variants brickfox never lets run out are sold in Productr only as far as their quantity goes', {
      count: unplaced.neverOutOfStock,
    });
  if (ignoredColumns.size > 0) log.warn('Productr has no place for these columns', named(ignoredColumns));
  return done;
}
