import { categoryKeyOf } from './categoryKey';
import { elementsOf, idOf, languageOf, objectOf, plainText, slugged, type Texts } from '../brickfox/values';

/** What Productr takes at most, per language. */
const NAME_CHARS = 200;
const DESCRIPTION_CHARS = 5000;
const SLUG_CHARS = 200;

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
  for (const texts of elementsOf(descriptions)) {
    const language = languageOf(texts.language);
    if (language === '') continue;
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
