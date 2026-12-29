import type { Attribute, FamilyDetail, ProductrClient } from '../productr/client';
import { slugged } from '../brickfox/values';
import { ProductrError } from '../productr/productrError';

/** An attribute of the family; `ofVariant` where its variants may differ in it. */
export interface FamilyAttribute extends Attribute {
  ofVariant: boolean;
}

/** The family new products are made in, as the settings name it. */
export interface FamilyModel {
  key: string;
  familyVariant?: { key: string; axes: string[] };
  /** By `sameKey`. */
  attributes: ReadonlyMap<string, FamilyAttribute>;
}

/** What two spellings of one key share: `short_description` and `shortDescription`, `Größe` and `groesse`. */
export const sameKey = (key: string) => slugged(key).replace(/-/g, '');

const missing = (what: string, key: string) =>
  new ProductrError(`Productr has no ${what} with the key ${key}, which the settings name. Make it there or correct the setting.`);

function variantOf({ variants }: FamilyDetail, key: string) {
  const variant = variants.find((one) => one.key === key);
  if (!variant) throw missing('family variant', key);
  return variant;
}

/** The family of the settings, or a failure that says what is missing in Productr. */
export async function readFamily(productr: ProductrClient, familyKey: string, variantKey?: string): Promise<FamilyModel> {
  const id = await productr.familyId(familyKey);
  if (id === undefined) throw missing('family', familyKey);
  const detail = await productr.family(id);
  if (detail.attributesMore) throw new ProductrError('The family of the settings has more attributes than Productr hands out at once.');
  const levels = variantKey ? variantOf(detail, variantKey).levels : [];
  const ofVariant = new Set(levels.flatMap(({ axes, attributes }) => [...axes, ...attributes]));
  return {
    key: familyKey,
    ...(variantKey && { familyVariant: { key: variantKey, axes: levels.flatMap(({ axes }) => axes) } }),
    attributes: new Map(
      detail.attributes.map((attribute) => [sameKey(attribute.key), { ...attribute, ofVariant: ofVariant.has(attribute.key) }])
    ),
  };
}
