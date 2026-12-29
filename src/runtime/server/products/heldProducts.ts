import { isVariantId } from './brickfoxProduct';
import { type HeldProduct, isGtin } from './productRows';
import type { ProductReport } from '../brickfox/client';
import type { ProductrClient } from '../productr/client';
import type { BrickfoxProduct, BrickfoxVariant } from './brickfoxProduct';
import type { ProductReports } from './productReports';
import { ProductrRefusal } from '../productr/productrRefusal';

/** Variants tried to find the product of one that was taken over. */
const SKUS_TRIED = 5;

export type Report = (message: string, fields: Record<string, string>) => void;

/** What Productr holds of the products of one page, and the changes an import cannot make. */
export async function heldProducts(
  productr: ProductrClient,
  products: readonly BrickfoxProduct[],
  report: Report,
  reports: ProductReports
) {
  const variants = products.flatMap((product) => product.variants);
  const gone = products.filter(({ deleted, externalId }) => deleted && isVariantId(externalId));
  const linked = await productr.linkedVariants([...new Set([...variants, ...gone].map(({ externalId }) => externalId))]);
  const skus = await productr.heldSkus([...new Set(variants.map(({ sku }) => sku).filter(Boolean))]);
  const isLinked = ({ externalId }: Pick<BrickfoxVariant, 'externalId'>) => linked.has(externalId);
  let refused = 0;

  async function attempt(
    product: BrickfoxProduct,
    write: () => Promise<unknown>,
    [action, id]: [ProductReport['action'], string] = ['productExport', product.externalId]
  ): Promise<boolean> {
    try {
      await write();
      return true;
    } catch (error) {
      if (!(error instanceof ProductrRefusal)) throw error;
      refused += 1;
      report('Productr refused a change of a product', { product: product.externalId, reason: error.reason });
      reports.problem(action, id, 'warning', 'change-refused', `Productr refused a change: ${error.reason}.`);
      return false;
    }
  }

  /** Productr's id of a product it holds in part: made by the app, or taken over and found by a variant it is known to have. */
  async function idOf(product: BrickfoxProduct): Promise<string | undefined> {
    const own = await productr.productByCode(product.code);
    if (own) return own.id;
    const known = product.variants.filter(({ sku, deleted }) => !deleted && skus.has(sku));
    known.sort((one, other) => Number(isLinked(other)) - Number(isLinked(one)));
    for (const { externalId, sku } of known.slice(0, SKUS_TRIED)) {
      const found = await productr.productBySku(sku);
      const link = linked.get(externalId);
      // Another product's variant may hold the SKU this one was given in brickfox.
      if (found && (link === undefined || link === found.variantId)) return found.productId;
    }
    return undefined;
  }

  /** Brings the SKU and EAN of linked variants up to date, which an import only finds by and never changes. */
  async function correct(product: BrickfoxProduct, changed: BrickfoxVariant[], id: string | undefined) {
    if (changed.length === 0) return;
    const held = id === undefined ? [] : await productr.firstVariantsOf(id);
    for (const { externalId, sku, ean } of changed) {
      const current = held.find((variant) => variant.id === linked.get(externalId));
      if (!current) {
        report('The SKU of a variant changed in brickfox and could not be changed in Productr: correct it there', { variant: externalId });
        reports.problem('variationExport', externalId, 'warning', 'sku-not-changed', 'The changed SKU has to be corrected in Productr.');
        continue;
      }
      const gtin = isGtin(ean) && ean !== current.gtin ? ean : undefined;
      const write = () => productr.correctVariant(current.id, { sku, ...(gtin && { gtin }), revision: current.revision });
      await attempt(product, write, ['variationExport', externalId]);
    }
  }

  return {
    isLinked,
    idOf,
    refused: () => refused,
    /** What rows need to know of a product, its codes brought up to date; undefined for one that is new. */
    async held(product: BrickfoxProduct): Promise<HeldProduct | undefined> {
      const here = product.variants.filter(({ deleted }) => !deleted);
      const bySku = here.filter((variant) => !isLinked(variant) && skus.has(variant.sku));
      const known = new Set([...here.filter(isLinked), ...bySku]);
      if (known.size === 0) return undefined;
      const held: HeldProduct = {
        linked: new Set(here.filter(isLinked).map(({ externalId }) => externalId)),
        bySku: new Set(bySku.map(({ externalId }) => externalId)),
      };
      const changed = here.filter(
        (variant) => isLinked(variant) && variant.sku !== '' && !variant.sku.includes(',') && !skus.has(variant.sku)
      );
      for (const { externalId, sku, hasLongSku } of here.filter(isLinked)) {
        if (hasLongSku || sku.includes(','))
          reports.problem('variationExport', externalId, 'warning', 'sku-not-changed', 'Its SKU is too long or has a comma.');
      }
      const added = here.filter((variant) => variant.active && !known.has(variant));
      if (changed.length === 0 && added.length === 0) return held;
      const id = await idOf(product);
      await correct(product, changed, id);
      if (id !== undefined) return { ...held, product: { product_id: id } };
      if (added.length > 0) report('A new variant was left out: its product was not found in Productr', { product: product.externalId });
      for (const { externalId } of added)
        reports.problem('variationExport', externalId, 'error', 'product-not-found', 'Its product was not found in Productr.');
      return held;
    },
    /** Switches off a product that is gone from brickfox: a connector may not delete it. True when this changed something. */
    async switchOff(product: BrickfoxProduct): Promise<boolean> {
      const found = await productr.productByCode(product.code);
      if (found) {
        const isOff = !found.enabled || (await attempt(product, () => productr.setEnabled(found.id, false)));
        // brickfox takes the word on a product as one on a variant of the same id, which may be on sale in another product.
        if (isOff && product.deleted && !linked.has(product.externalId)) reports.deleted(product.externalId);
        return isOff && found.enabled;
      }
      report('A product gone from brickfox was not found by its code: if Productr has it, switch it off there', {
        product: product.externalId,
      });
      return false;
    },
  };
}
