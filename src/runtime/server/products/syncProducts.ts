import { type BrickfoxProduct, productOf } from './brickfoxProduct';
import { sameKey } from './familyModel';
import { heldProducts } from './heldProducts';
import { importProducts, type PreparedProduct } from './importProducts';
import { type ProductReports, productReports } from './productReports';
import { type HeldProduct, type ProductRow, type RowsContext, rowsOf } from './productRows';
import type { BrickfoxClient } from '../brickfox/client';
import type { ProductrClient } from '../productr/client';
import type { TaskLogger } from '@laioutr-core/core-types/tasks';
import { changesOf } from '../brickfox/changes';
import { reportsTo } from '../brickfox/reportsTo';
import { TREE_NAME } from '../categories/treeName';
import { nameSome } from '../nameSome';
import { askForPrices, importTree, renameTree } from '../prices/pricesPending';

/** One import holds a page, and a page is acknowledged once its import is through. */
const PRODUCTS_PER_PAGE = 100;
/** Attribute keys one run names in its log. */
const KEYS_NAMED = 50;

/** The run of Sunday 03:03 UTC reads everything. */
export const isWeeklyProductExport = (now: Date) => now.getUTCDay() === 0 && now.getUTCHours() === 3 && now.getUTCMinutes() < 15;

/** A project's own mapping of one product, run before its rows are sent. It changes `rows` in place. */
export type MapProduct = (context: { product: unknown; rows: ProductRow[] }) => void | Promise<void>;

/** The tree of the categories, with where the first import stands. */
async function openCategories(productr: ProductrClient) {
  const root = await importTree(productr);
  if (!root || root.label.en === TREE_NAME.categoriesMissing) return undefined;
  return { root, keys: new Set((await productr.categoriesOf(root.id)).map(({ key }) => key)) };
}

/** Takes brickfox's changed products over into Productr, a page an import; the first time, all of them. */
export async function syncProducts(
  brickfox: BrickfoxClient,
  productr: ProductrClient,
  log: TaskLogger,
  {
    family,
    fullExport,
    isRetry = false,
    mapProduct,
    signal,
    pollMs,
  }: {
    family: RowsContext['family'];
    fullExport: boolean;
    /** Whether an attempt of the same run broke off before. */
    isRetry?: boolean;
    mapProduct?: MapProduct;
    signal?: AbortSignal;
    pollMs?: number;
  }
) {
  const done = {
    created: 0,
    changed: 0,
    refused: 0,
    switchedOff: 0,
    deletedVariants: 0,
    unknownCategories: 0,
    valuesLeftOut: 0,
    withoutId: 0,
  };
  const report = nameSome(log);
  const toBrickfox = reportsTo(brickfox.reportProducts, log);
  const opened = await openCategories(productr);
  if (!opened) {
    log.info('The products wait until every category was taken over once');
    return done;
  }
  const { root, keys: categories } = opened;
  let isRepeated = isRetry;
  const context: RowsContext = { family, categories, languages: (await productr.fileColumns()).locales };
  const withoutAttribute = new Set<string>();
  const ignoredColumns = new Set<string>();
  let isFirst = root.label.en === TREE_NAME.productsMissing;

  /** The attributes of the family a product is in, asked for only when Productr says it is not the one of the settings. */
  const familyKeys = new Map<string, Promise<ReadonlySet<string> | undefined>>();
  function attributesOfFamily(name: string, find: () => Promise<string | undefined>) {
    const read = async () => {
      const id = await find();
      if (id === undefined) return undefined;
      const { attributes, attributesMore } = await productr.family(id);
      // Cut, it does not tell what the family lacks; Productr then names it a column at a time.
      return attributesMore ? undefined : new Set(attributes.map(({ key }) => sameKey(key)));
    };
    const keys = familyKeys.get(name) ?? read();
    familyKeys.set(name, keys);
    return keys;
  }

  async function preparedOf(
    record: unknown,
    product: BrickfoxProduct,
    held: HeldProduct | undefined,
    reports: ProductReports
  ): Promise<PreparedProduct | undefined> {
    const { rows, unfit, codesLeftOut, unknownCategories } = rowsOf(product, context, held);
    for (const name of product.named) if (!family.attributes.has(sameKey(name))) withoutAttribute.add(name);
    done.unknownCategories += unknownCategories;
    done.valuesLeftOut += unfit.length + codesLeftOut.length;
    if (unfit.length > 0)
      report('Values that do not fit their attribute were left out', { product: product.externalId, attributes: unfit.join(', ') });
    for (const key of unfit) reports.leftOut('productExport', product.externalId, key);
    for (const { variant, code } of codesLeftOut) {
      report('A SKU or an EAN Productr does not take was left out', { variant, code });
      reports.leftOut('variationExport', variant, code);
    }
    try {
      await mapProduct?.({ product: record, rows });
      if (rows.some((row) => Object.values(row).some((cell) => typeof cell !== 'string')))
        throw new TypeError('it wrote a cell that is no text');
    } catch (error) {
      done.refused += 1;
      report("The project's own mapping failed for a product, which is left out", {
        product: product.externalId,
        reason: error instanceof Error ? error.message : 'unknown',
      });
      const message = "The project's own mapping failed. The log of the task says why.";
      reports.problem('productExport', product.externalId, 'error', 'mapping-failed', message);
      return undefined;
    }
    return rows.length > 0 ? { externalId: product.externalId, rows } : undefined;
  }

  async function takePage(records: unknown[]) {
    const read = records.flatMap((record) => {
      const product = productOf(record);
      if (!product) done.withoutId += 1;
      return product ? [{ record, product }] : [];
    });
    const reports = productReports(read.flatMap(({ product }) => product.variants.map(({ externalId }) => externalId)));
    const known = await heldProducts(
      productr,
      read.map(({ product }) => product),
      report,
      reports
    );
    const byId = new Map(read.map(({ product }) => [product.externalId, product]));
    const prepared: PreparedProduct[] = [];
    for (const { record, product } of read) {
      done.withoutId += product.unnamedVariants;
      for (const variant of product.variants) {
        if (!variant.deleted || !known.isLinked(variant)) continue;
        done.deletedVariants += 1;
        report('A variant deleted in brickfox is still in Productr: remove it there', { variant: variant.externalId });
        reports.problem('variationExport', variant.externalId, 'warning', 'variant-not-removed', 'It has to be removed in Productr.');
      }
      if (product.deleted || (product.variants.length > 0 && product.variants.every(({ deleted }) => deleted))) {
        if (await known.switchOff(product)) done.switchedOff += 1;
        continue;
      }
      if (product.variants.length === 0) {
        report('A product came without variants and was left out', { product: product.externalId });
        const message = product.unnamedVariants > 0 ? 'The ids of its variants are missing or too long.' : 'It came without variants.';
        reports.problem('productExport', product.externalId, 'error', 'no-variants', message);
      }
      const ready = await preparedOf(record, product, await known.held(product), reports);
      if (ready) prepared.push(ready);
    }
    const imported = await importProducts(productr, prepared, {
      report,
      signal,
      pollMs,
      async attributesOf({ externalId, rows }) {
        const key = rows.find((row) => row.family)?.family;
        if (key) return attributesOfFamily(`key ${key}`, () => productr.familyId(key));
        const id = await known.idOf(byId.get(externalId)!);
        const familyId = id && (await productr.familyIdOf(id));
        return familyId ? attributesOfFamily(`id ${familyId}`, async () => familyId) : undefined;
      },
    }).finally(async () => {
      // What Productr refused is no longer among the rows.
      const hasNew = prepared.some(({ rows }) => rows.some((row) => !known.isLinked({ externalId: row.external_id ?? '' })));
      // After a failure too: the page comes again with its variants linked already.
      if (hasNew || isRepeated) await askForPrices(productr);
      isRepeated = false;
    });
    for (const column of imported.ignored) ignoredColumns.add(column);
    done.created += imported.created;
    done.changed += imported.changed;
    done.refused += imported.refused + known.refused();
    done.valuesLeftOut += imported.valuesLeftOut;
    reports.imported(prepared, imported);
    // Before the next page is asked for, which acknowledges this one.
    await toBrickfox.tell(reports.all());
  }

  /** From here on brickfox knows where the first import stands, so a run that breaks off is gone on with. */
  async function markStarted() {
    if (!isFirst) return;
    await renameTree(productr, () => TREE_NAME.pricesMissing);
    isFirst = false;
  }

  const pages = changesOf(brickfox, 'products/sync', {
    fullExport: fullExport || isFirst,
    limit: PRODUCTS_PER_PAGE,
    onStarted: markStarted,
  });
  try {
    for await (const records of pages) await takePage(records);
  } finally {
    await toBrickfox.finish();
  }
  if (done.withoutId > 0) log.warn('Products or variants without an id Productr takes were left out', { count: done.withoutId });
  if (withoutAttribute.size > 0) {
    log.warn('The family has no attribute with the key of these attributes and options of brickfox', {
      count: withoutAttribute.size,
      keys: [...withoutAttribute].slice(0, KEYS_NAMED).join(', '),
    });
  }
  if (ignoredColumns.size > 0)
    log.warn('Productr has no place for these columns', { columns: [...ignoredColumns].slice(0, KEYS_NAMED).join(', ') });
  return done;
}
