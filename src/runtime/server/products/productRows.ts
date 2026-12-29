import { cellsOf } from './attributeCells';
import { type FamilyAttribute, type FamilyModel, sameKey } from './familyModel';
import type { BrickfoxProduct, BrickfoxVariant, Said } from './brickfoxProduct';

/** One variant in Productr's import, by column name. An empty or absent cell says nothing. */
export type ProductRow = Record<string, string>;

/** How Productr knows a product already; absent for one it does not hold. */
export interface HeldProduct {
  /** The brickfox ids of the variants linked to one of Productr's. */
  linked: ReadonlySet<string>;
  /** The brickfox ids of the variants not linked whose SKU Productr holds: they are taken over. */
  bySku: ReadonlySet<string>;
  /** Productr's id of the product, to add a variant to it; absent when it was not found. */
  product?: { product_id: string };
}

export interface RowsContext {
  family: FamilyModel;
  languages: readonly string[];
  /** The keys of the categories Productr holds; one it does not would refuse the whole row. */
  categories: ReadonlySet<string>;
}

/** What a product's own values may take up in the rows of all its variants. */
const REPEATED_CHARS = 2_000_000;
/** A name is shorter, a description longer. */
const SHORT_CHARS = 500;

/** The check digit of a GTIN: Productr refuses the whole row of a variant with a wrong one. */
export function isGtin(code: string): boolean {
  if (!/^(?:\d{8}|\d{12,14})$/.test(code)) return false;
  const digits = [...code].reverse().map(Number);
  return digits.reduce((sum, digit, at) => sum + digit * (at % 2 === 0 ? 1 : 3), 0) % 10 === 0;
}

const textOf = (said: Said | undefined) => JSON.stringify([...(said ?? [])]);

/** What a product says of an attribute it keeps itself: its own value, else the one all its variants share. */
function ofProduct(key: string, product: BrickfoxProduct, variants: BrickfoxVariant[]): Said | undefined {
  const own = product.values.get(key);
  if (own) return own;
  const [first, ...others] = variants.map(({ values }) => values.get(key));
  return others.every((said) => textOf(said) === textOf(first)) ? first : undefined;
}

/**
 * A product's rows, and the attributes and codes left out because a value does not fit. What finds a variant differs: a linked one
 * goes by its link alone, since a row with another SKU or EAN than Productr holds is refused whole; one taken over by its
 * SKU; a new one brings everything it is made of.
 */
export function rowsOf(product: BrickfoxProduct, { family, languages, categories }: RowsContext, held?: HeldProduct) {
  const isHeld = ({ externalId }: BrickfoxVariant) => held !== undefined && (held.linked.has(externalId) || held.bySku.has(externalId));
  // One that is not active is made once it is, and one whose product was not found would start a second product.
  const canAdd = held === undefined || held.product !== undefined;
  const variants = product.variants.filter((variant) => !variant.deleted && (isHeld(variant) || (variant.active && canAdd)));
  // A product's own values are taken from a row of a variant it has; those of one just being added are not.
  variants.sort((one, other) => Number(isHeld(other)) - Number(isHeld(one)));
  const { familyVariant } = family;
  const hasAxes = familyVariant?.axes.every((axis) => variants.every(({ values }) => values.has(sameKey(axis))));
  const differs = familyVariant !== undefined && (variants.length > 1 || hasAxes === true);
  const unfit = new Set<string>();
  const codesLeftOut: { variant: string; code: string }[] = [];
  const cells = (attribute: FamilyAttribute, said: Said | undefined): ProductRow => {
    if (!said) return {};
    const found = cellsOf(attribute, said, languages);
    if (!found) unfit.add(attribute.key);
    return found ?? {};
  };
  const known = product.categories.filter((key) => categories.has(key));
  const enabled = product.active && product.variants.some(({ active, deleted }) => active && !deleted);

  const ofTheProduct: ProductRow = {};
  for (const [key, attribute] of family.attributes) {
    if (!differs || !attribute.ofVariant) Object.assign(ofTheProduct, cells(attribute, ofProduct(key, product, variants)));
  }
  // Every row carries them, so that one refused does not leave the product without a name; long texts stand once.
  const isLong = variants.length * Object.values(ofTheProduct).join('').length > REPEATED_CHARS;

  const short = Object.fromEntries(Object.entries(ofTheProduct).filter(([, cell]) => cell.length <= SHORT_CHARS));

  const rows = variants.map((variant, at) => {
    const row: ProductRow = { external_id: variant.externalId };
    if (!held?.linked.has(variant.externalId)) {
      if (variant.sku) row.sku = variant.sku;
      if (variant.hasLongSku) codesLeftOut.push({ variant: variant.externalId, code: 'sku' });
      if (!isHeld(variant)) {
        if (isGtin(variant.ean)) row.gtin = variant.ean;
        else if (variant.ean) codesLeftOut.push({ variant: variant.externalId, code: 'ean' });
        Object.assign(row, held?.product ?? { product_code: product.code, family: family.key });
        if (differs && !held?.product) row.family_variant = familyVariant.key;
      }
    }
    row.enabled = String(enabled);
    if (known.length > 0) row.categories = known.join('|');
    Object.assign(row, at === 0 || !isLong ? ofTheProduct : short);
    for (const [key, attribute] of family.attributes) {
      if (differs && attribute.ofVariant) Object.assign(row, cells(attribute, variant.values.get(key) ?? product.values.get(key)));
    }
    return row;
  });
  return { rows, unfit: [...unfit], codesLeftOut, unknownCategories: product.categories.length - known.length };
}
