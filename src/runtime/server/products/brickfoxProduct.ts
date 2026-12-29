import { createHash } from 'node:crypto';
import { sameKey } from './familyModel';
import { elementsOf, idOf, languageOf, objectOf } from '../brickfox/values';
import { categoryKeyOf } from '../categories/categoryKey';

/** Productr searches for at most 100 characters, and a code is that plus what stands around the id. */
const PLAIN_ID_CHARS = 64;
/** What Productr takes as a SKU or as the id of a linked variant. */
const CODE_CHARS = 200;

/** Whether Productr takes an id of brickfox as the one a variant is linked by. */
export const isVariantId = (id: string) => id.trim() !== '' && id.length <= CODE_CHARS;

/** What brickfox says of one attribute: its values by language, `''` for those without one. */
export type Said = Map<string, string[]>;
/** By `sameKey`. */
export type Values = Map<string, Said>;

export interface BrickfoxVariant {
  externalId: string;
  /** Empty for none, and for one longer than Productr takes. */
  sku: string;
  hasLongSku: boolean;
  ean: string;
  active: boolean;
  deleted: boolean;
  values: Values;
}

/** A product as brickfox sends it, read as far as Productr has a place for it. */
export interface BrickfoxProduct {
  externalId: string;
  /** Its product code in Productr. */
  code: string;
  active: boolean;
  deleted: boolean;
  /** The keys of its categories in Productr, the main one first. */
  categories: string[];
  values: Values;
  variants: BrickfoxVariant[];
  /** The attributes and options brickfox's users named, as they are written there. */
  named: string[];
  /** Variants without an id Productr could link them by. */
  unnamedVariants: number;
}

/**
 * The product's code in Productr. It ends in a word of its own, because Productr finds a code by a part of it:
 * `brickfox-1` would bring every id that starts with 1.
 */
export function productCodeOf(externalId: string): string {
  const id = externalId.length <= PLAIN_ID_CHARS ? externalId : createHash('sha256').update(externalId).digest('hex');
  return `brickfox-${id}-product`;
}

/** brickfox's id in a code `productCodeOf` made; undefined for any other code and for a digest. */
export function productIdOfCode(code: string | null): string | undefined {
  const [, id] = /^brickfox-(.+)-product$/.exec(code ?? '') ?? [];
  return id !== undefined && !/^[\da-f]{64}$/.test(id) ? id : undefined;
}

const textOf = (value: unknown) => (['string', 'number', 'boolean'].includes(typeof value) ? String(value).trim() : '');

function say(values: Values, key: string, language: string, value: unknown) {
  const text = textOf(value);
  const name = sameKey(key);
  if (text === '' || name === '') return;
  const said = values.get(name) ?? new Map<string, string[]>();
  values.set(name, said.set(language, [...(said.get(language) ?? []), text]));
}

/** The fields of brickfox's own that go to the attribute of the same key, where the family has one. */
const TEXTS = ['name', 'shortName', 'description', 'shortDescription', 'seoTitle', 'seoDescription', 'seoKeywords'];
const MEASURES = ['width', 'height', 'length', 'weight', 'packageWidth', 'packageHeight', 'packageLength', 'packageWeight'];
/** brickfox names a unit in words of its users' languages; Productr knows its sign. */
const UNIT_SIGNS = new Map(
  Object.entries({
    millimeter: 'mm',
    millimetre: 'mm',
    zentimeter: 'cm',
    centimeter: 'cm',
    centimetre: 'cm',
    dezimeter: 'dm',
    meter: 'm',
    metre: 'm',
    milligramm: 'mg',
    milligram: 'mg',
    gramm: 'g',
    gram: 'g',
    kilogramm: 'kg',
    kilogram: 'kg',
    kilo: 'kg',
    tonne: 't',
  })
);
const PLAIN = ['manufacturerItemNumber', 'isbn', 'customsTariffNumber'];

function sayTexts(values: Values, descriptions: unknown) {
  for (const texts of elementsOf(descriptions)) {
    for (const key of TEXTS) say(values, key, languageOf(texts.language), texts[key]);
  }
}

/** The names brickfox's users gave attributes and options; brickfox's own fields are laid over one of the same key. */
function sayNamed(values: Values, record: Record<string, unknown>): string[] {
  const names: string[] = [];
  for (const attribute of elementsOf(record.attributes)) {
    const code = textOf(attribute.code);
    names.push(code);
    for (const { value, language } of elementsOf(attribute.values)) say(values, code, languageOf(language), value);
  }
  for (const option of elementsOf(record.options)) {
    const inLanguages = elementsOf(option.descriptions);
    // The option's own name is what it is found by in every language: "Farbe" and "Color" are one option.
    const name = textOf(option.name) || textOf(inLanguages[0]?.name);
    names.push(name);
    if (inLanguages.length === 0) say(values, name, '', option.value);
    for (const { value, language } of inLanguages) say(values, name, languageOf(language), value);
  }
  return names;
}

function sayFields(values: Values, record: Record<string, unknown>) {
  const own: Values = new Map();
  sayTexts(own, record.descriptions);
  for (const key of PLAIN) say(own, key, '', record[key]);
  for (const key of MEASURES) {
    const { measurement, unit } = objectOf(record[key]);
    const number = textOf(measurement);
    if (number === '') continue;
    const names = elementsOf(objectOf(unit).descriptions)
      .map(({ name }) => textOf(name))
      .filter(Boolean);
    const sign = names.map((name) => UNIT_SIGNS.get(name.toLowerCase())).find(Boolean) ?? names[0];
    say(own, key, '', [number, sign].filter(Boolean).join(' '));
  }
  for (const [key, said] of own) values.set(key, said);
}

/** The product of one record, or undefined for a record without an id. */
export function productOf(record: unknown): BrickfoxProduct | undefined {
  const product = objectOf(record);
  const externalId = idOf(product.externalId);
  if (externalId === '') return undefined;
  const values: Values = new Map();
  const named = sayNamed(values, product);
  sayFields(values, product);
  const { name: manufacturer } = objectOf(product.manufacturer);
  const makers: Values = new Map();
  say(makers, 'manufacturer', '', manufacturer);
  for (const { name, language } of elementsOf(objectOf(product.brand).descriptions)) say(makers, 'brand', languageOf(language), name);
  if (!makers.has('brand') && !values.has('brand')) say(makers, 'brand', '', manufacturer);
  for (const [key, said] of makers) values.set(key, said);

  const variations = elementsOf(product.variations);
  const variants = variations.flatMap((variation): BrickfoxVariant[] => {
    const id = idOf(variation.externalId);
    if (!isVariantId(id)) return [];
    const sku = textOf(variation.itemNumber);
    const own: Values = new Map();
    named.push(...sayNamed(own, variation));
    sayFields(own, variation);
    return [
      {
        externalId: id,
        sku: sku.length > CODE_CHARS ? '' : sku,
        hasLongSku: sku.length > CODE_CHARS,
        ean: textOf(variation.ean),
        active: variation.status !== false,
        deleted: variation.deleted === true,
        values: own,
      },
    ];
  });
  const groups = elementsOf(product.groups).filter((group) => idOf(group.externalId) !== '');
  const mainFirst = [...groups.filter(({ main }) => main === true), ...groups.filter(({ main }) => main !== true)];
  return {
    externalId,
    code: productCodeOf(externalId),
    active: product.status !== false,
    deleted: product.deleted === true,
    categories: [...new Set(mainFirst.map((group) => categoryKeyOf(idOf(group.externalId))))],
    values,
    variants,
    named: named.filter(Boolean),
    unnamedVariants: variations.length - variants.length,
  };
}
