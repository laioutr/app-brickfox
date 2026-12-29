import { type BrickfoxProduct, type BrickfoxVariant, productOf } from './brickfoxProduct';
import { sameKey } from './familyModel';
import { filesOf, importRows } from './importFile';
import { type HeldProduct, isGtin, type ProductRow, type RowsContext, rowsOf } from './productRows';
import type { BrickfoxClient } from '../brickfox/client';
import type { ProductrClient } from '../productr/client';
import type { TaskLogger } from '@laioutr-core/core-types/tasks';
import { changesOf } from '../brickfox/changes';
import { ROOT_KEY } from '../categories/categoryKey';
import { TREE_NAME, treeLabel } from '../categories/treeName';
import { nameSome } from '../nameSome';
import { ProductrRefusal } from '../productr/productrRefusal';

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
  const root = (await productr.categoryTrees()).find((tree) => tree.key === ROOT_KEY);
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
    mapProduct,
    signal,
    pollMs,
  }: { family: RowsContext['family']; fullExport: boolean; mapProduct?: MapProduct; signal?: AbortSignal; pollMs?: number }
) {
  const done = {
    created: 0,
    changed: 0,
    unchanged: 0,
    refused: 0,
    switchedOff: 0,
    deletedVariants: 0,
    unknownCategories: 0,
    valuesLeftOut: 0,
  };
  const report = nameSome(log);
  const opened = await openCategories(productr);
  if (!opened) {
    log.info('The products wait until every category was taken over once');
    return done;
  }
  const { root, keys: categories } = opened;
  const context: RowsContext = { family, categories, languages: (await productr.fileColumns()).locales };
  const withoutAttribute = new Set<string>();
  const ignoredColumns = new Set<string>();
  let isFirst = root.label.en === TREE_NAME.productsMissing;

  async function attempt(product: BrickfoxProduct, write: () => Promise<unknown>): Promise<boolean> {
    try {
      await write();
      return true;
    } catch (error) {
      if (!(error instanceof ProductrRefusal)) throw error;
      done.refused += 1;
      report('Productr refused a change of a product', { product: product.externalId, reason: error.reason });
      return false;
    }
  }

  /** Productr's product of one it holds in part. */
  async function findHeld({ code }: BrickfoxProduct, sku: string | undefined) {
    const bySku = sku === undefined ? undefined : await productr.productBySku(sku);
    if (bySku) return bySku;
    const own = await productr.productByCode(code);
    return own && { id: own.id, variants: await productr.variantsOf(own.id) };
  }

  /** Switches off a product that is gone from brickfox: a connector may not delete it. */
  async function switchOff(product: BrickfoxProduct) {
    const found = await productr.productByCode(product.code);
    if (!found) {
      report('A product gone from brickfox was not made by this app: if Productr has it, switch it off there', {
        product: product.externalId,
      });
    } else if (found.enabled && (await attempt(product, () => productr.setEnabled(found.id, false)))) done.switchedOff += 1;
  }

  /** Brings the SKU and EAN of linked variants up to date, which an import only finds by and never changes. */
  async function correct(
    product: BrickfoxProduct,
    changed: BrickfoxVariant[],
    linked: Map<string, string>,
    found: Awaited<ReturnType<typeof findHeld>>
  ) {
    for (const { externalId, sku, ean } of changed) {
      const current = found?.variants.find(({ id }) => id === linked.get(externalId));
      if (!current) {
        report('The SKU of a variant changed in brickfox and its product was not found in Productr: correct it there', {
          variant: externalId,
        });
        continue;
      }
      const gtin = isGtin(ean) && ean !== current.gtin ? ean : undefined;
      await attempt(product, () => productr.correctVariant(current.id, { sku, ...(gtin && { gtin }), revision: current.revision }));
    }
  }

  async function heldOf(product: BrickfoxProduct, linked: Map<string, string>, skus: Set<string>): Promise<HeldProduct | undefined> {
    const variants = product.variants.filter(({ deleted }) => !deleted);
    const isLinked = ({ externalId }: BrickfoxVariant) => linked.has(externalId);
    const bySku = variants.filter((variant) => !isLinked(variant) && skus.has(variant.sku));
    const known = [...variants.filter(isLinked), ...bySku];
    if (known.length === 0) return undefined;
    const held: HeldProduct = { linked: new Set(linked.keys()), bySku: new Set(bySku.map(({ externalId }) => externalId)) };
    const isChanged = (variant: BrickfoxVariant) =>
      isLinked(variant) && variant.sku !== '' && !variant.sku.includes(',') && !skus.has(variant.sku);
    const changed = variants.filter(isChanged);
    const added = variants.some((variant) => variant.active && !known.includes(variant));
    if (changed.length === 0 && !added) return held;
    const found = await findHeld(product, known.find(({ sku }) => skus.has(sku))?.sku);
    await correct(product, changed, linked, found);
    if (added && !found) report('A new variant was left out: its product was not found in Productr', { product: product.externalId });
    return found ? { ...held, product: { product_id: found.id } } : held;
  }

  async function rowsFor(record: unknown, product: BrickfoxProduct, held: HeldProduct | undefined): Promise<ProductRow[]> {
    const { rows, unfit, unknownCategories } = rowsOf(product, context, held);
    for (const name of product.named) if (!family.attributes.has(sameKey(name))) withoutAttribute.add(name);
    done.unknownCategories += unknownCategories;
    done.valuesLeftOut += unfit.length;
    if (unfit.length > 0)
      report('Values that do not fit their attribute were left out', { product: product.externalId, attributes: unfit.join(', ') });
    try {
      await mapProduct?.({ product: record, rows });
    } catch (error) {
      done.refused += 1;
      report("The project's own mapping failed for a product, which is left out", {
        product: product.externalId,
        reason: error instanceof Error ? error.message : 'unknown',
      });
      return [];
    }
    return rows;
  }

  async function takePage(records: unknown[]) {
    const read = records.flatMap((record) => {
      const product = productOf(record);
      return product ? [{ record, product }] : [];
    });
    const variants = read.flatMap(({ product }) => product.variants);
    const linked = await productr.linkedVariants([...new Set(variants.map(({ externalId }) => externalId))]);
    const skus = await productr.heldSkus([...new Set(variants.map(({ sku }) => sku).filter(Boolean))]);
    const products: ProductRow[][] = [];
    for (const { record, product } of read) {
      for (const { externalId, deleted } of product.variants) {
        if (!deleted || !linked.has(externalId)) continue;
        done.deletedVariants += 1;
        report('A variant deleted in brickfox is still in Productr: remove it there', { variant: externalId });
      }
      const isGone = product.deleted || (product.variants.length > 0 && product.variants.every(({ deleted }) => deleted));
      if (isGone) {
        await switchOff(product);
        continue;
      }
      if (product.variants.length === 0) report('A product came without variants and was left out', { product: product.externalId });
      const rows = await rowsFor(record, product, await heldOf(product, linked, skus));
      if (rows.length > 0) products.push(rows);
    }
    for (const rows of filesOf(products)) {
      const { run, ignored } = await importRows(productr, rows, { signal, pollMs });
      for (const column of ignored) ignoredColumns.add(column);
      done.created += run.created;
      done.changed += run.changed;
      done.unchanged += run.unchanged;
      done.refused += run.failed;
      for (const { row, problem, column } of run.failures) {
        report('Productr refused a variant', { variant: rows[row - 2]?.external_id ?? '', problem, ...(column && { column }) });
      }
    }
  }

  /** From here on brickfox knows where the first import stands, so a run that breaks off is gone on with. */
  async function markStarted() {
    if (!isFirst) return;
    await productr.updateCategory(root.id, { label: treeLabel(TREE_NAME.done), revision: root.revision });
    isFirst = false;
  }

  let isAcknowledged = false;
  for await (const records of changesOf(brickfox, 'products/sync', { fullExport: fullExport || isFirst, limit: PRODUCTS_PER_PAGE })) {
    if (isAcknowledged) await markStarted();
    await takePage(records);
    isAcknowledged = true;
  }
  await markStarted();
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
