import { sameKey } from './familyModel';
import { elementsOf, idOf, languageOf, objectOf } from '../brickfox/values';
import { categoryKeyOf } from '../categories/categoryKey';

/** What brickfox says of one attribute: its values by language, `''` for those without one. */
export type Said = Map<string, string[]>;
/** By `sameKey`. */
export type Values = Map<string, Said>;

export interface BrickfoxVariant {
  externalId: string;
  sku: string;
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
}

export const productCodeOf = (externalId: string) => `brickfox-${externalId}`;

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
    const { value, unit } = objectOf(record[key]);
    const { code, name } = objectOf(unit);
    say(own, key, '', [textOf(value), textOf(unit) || textOf(code) || textOf(name)].filter(Boolean).join(' '));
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

  const variants = elementsOf(product.variations).flatMap((variation): BrickfoxVariant[] => {
    const id = idOf(variation.externalId);
    if (id === '') return [];
    const own: Values = new Map();
    named.push(...sayNamed(own, variation));
    sayFields(own, variation);
    return [
      {
        externalId: id,
        sku: textOf(variation.itemNumber),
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
  };
}
