const LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export type Texts = Record<string, string>;

export const objectOf = (value: unknown) => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
export const idOf = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');

/** The records of one of brickfox's lists: `{ elements: [...] }`. */
export function elementsOf(list: unknown): Record<string, unknown>[] {
  const { elements } = objectOf(list);
  return Array.isArray(elements) ? elements.map(objectOf) : [];
}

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

/** A text without the HTML brickfox may send, of at most `chars` characters. */
export const plainText = (value: unknown, chars: number) =>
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

/** brickfox's `DE` or `de_AT` as Productr writes it; empty for none. */
export function languageOf(language: unknown): string {
  const code = objectOf(language).shortIsoCode;
  if (typeof code !== 'string') return '';
  const written = code.replace(/_/g, '-').replace(/^[A-Za-z]+/, (letters) => letters.toLowerCase());
  return LANGUAGE.test(written) ? written : '';
}

export const slugged = (text: string) =>
  text
    .toLowerCase()
    .replace(/[äöüß]/g, (letter) => ({ ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' })[letter]!)
    .normalize('NFD')
    .replace(/[\u0300-\u036F]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
