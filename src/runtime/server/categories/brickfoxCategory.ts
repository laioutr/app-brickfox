import { categoryKeyOf } from './categoryKey';

/** What Productr takes at most, per language. */
const NAME_CHARS = 200;
const DESCRIPTION_CHARS = 5000;
const SLUG_CHARS = 200;
const LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export type Texts = Record<string, string>;

/** A category as brickfox sends it, in Productr's terms. */
export interface BrickfoxCategory {
  externalId: string;
  key: string;
  /** Absent for a category at the top. */
  parentKey?: string;
  deleted: boolean;
  label: Texts;
  description: Texts;
  /** For a new category only: an address that is in use is never changed. */
  slugs: Texts;
}

const objectOf = (value: unknown) => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
const idOf = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');

const ENTITIES = new Map(
  Object.entries({
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    auml: 'ä',
    ouml: 'ö',
    uuml: 'ü',
    Auml: 'Ä',
    Ouml: 'Ö',
    Uuml: 'Ü',
    szlig: 'ß',
    eacute: 'é',
    egrave: 'è',
    ndash: '–',
    mdash: '—',
    euro: '€',
    frac12: '½',
  })
);

const decoded = (entity: string, name: string) => {
  if (!name.startsWith('#')) return ENTITIES.get(name) ?? entity;
  const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
};

/** Productr keeps a category's texts as plain text; brickfox may send HTML. */
const plainText = (value: unknown, chars: number) =>
  typeof value === 'string' ?
    value
      .replace(/<[^>]*>/g, ' ')
      .replace(/&(#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, decoded)
      // Productr's database takes neither a control character nor half of an emoji.
      .replace(/[\p{Cc}\p{Cs}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, chars)
      .replace(/\p{Cs}/gu, '')
      .trim()
  : '';

/** brickfox's `DE` or `de_AT` as Productr writes it. */
const languageOf = (value: unknown) =>
  typeof value === 'string' ? value.replace(/_/g, '-').replace(/^[A-Za-z]+/, (code) => code.toLowerCase()) : '';

const slugged = (text: string) =>
  text
    .toLowerCase()
    .replace(/[äöüß]/g, (letter) => ({ ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' })[letter]!)
    .normalize('NFD')
    .replace(/[\u0300-\u036F]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** The id keeps two categories of one name apart ("Shoes" under Women and under Men). */
function slugsOf(label: Texts, externalId: string): Texts {
  const id = slugged(externalId);
  return Object.fromEntries(
    Object.entries(label).flatMap(([language, name]) => {
      const slug = [slugged(name), id].filter(Boolean).join('-');
      return slug !== '' && slug.length <= SLUG_CHARS ? [[language, slug]] : [];
    })
  );
}

/** The category of one record, or undefined for a record without an id. */
export function categoryOf(record: unknown): BrickfoxCategory | undefined {
  const { externalId: rawId, externalParentId, deleted, descriptions } = objectOf(record);
  const externalId = idOf(rawId);
  if (externalId === '') return undefined;
  const label: Texts = {};
  const description: Texts = {};
  const elements = objectOf(descriptions).elements;
  for (const element of Array.isArray(elements) ? elements : []) {
    const texts = objectOf(element);
    const language = languageOf(objectOf(texts.language).shortIsoCode);
    if (!LANGUAGE.test(language)) continue;
    const name = plainText(texts.name, NAME_CHARS);
    const text = plainText(texts.description, DESCRIPTION_CHARS);
    if (name) label[language] = name;
    if (text) description[language] = text;
  }
  const parentId = idOf(externalParentId);
  return {
    externalId,
    key: categoryKeyOf(externalId),
    ...(parentId !== '' && { parentKey: categoryKeyOf(parentId) }),
    deleted: deleted === true,
    label,
    description,
    slugs: slugsOf(label, externalId),
  };
}
