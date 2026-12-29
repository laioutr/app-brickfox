import { ProductrConflict } from './productrConflict';
import { ProductrError } from './productrError';
import { ProductrRefusal } from './productrRefusal';
import { ProductrUnreadable } from './productrUnreadable';
import { type ApiAnswer, apiCaller, type ApiOptions, fieldsOf } from '../laioutrApi';

/** Productr's public API. */
export const PRODUCTR_URL = 'https://api.laioutr.cloud/pim/v1/api';

/** The connected system the token is issued for, whose ids the variants carry. */
const CONNECTOR = 'brickfox';

/** What a column of an import may be in this project. */
export interface FileColumns {
  priceLists: { key: string }[];
  sources: { key: string }[];
  locales: string[];
}

export interface PriceList {
  id: string;
  key: string;
  currency: string;
  /** `regular`, `sale`, `recommended` or `cost`. */
  kind: string;
  /** Null where nobody said it. */
  taxIncluded: boolean | null;
}

/** A price on a list, in minor units. */
export interface ListedPrice {
  variantId: string;
  price: { amount: number };
  minQuantity: number;
  validFrom: string | null;
  validTo: string | null;
  /** `connector` for one written with a connected system's token. */
  originKind: string;
}

/** Which price of one unit without a start is meant. */
interface PriceNamed {
  variantId: string;
  priceListId: string;
  amount: number;
}

/** A category of a tree; the root is none of them. */
export interface Category {
  id: string;
  key: string;
  parentId: string | null;
  label: Record<string, string>;
  description: Record<string, string>;
  /** Names the state a change was read at; Productr refuses one made since. */
  revision: number;
}

/** A tree, by its root category. */
export type CategoryTree = Pick<Category, 'id' | 'key' | 'label' | 'revision'>;

type CategoryTexts = Partial<Pick<Category, 'label' | 'description'>>;
export type Written = Pick<Category, 'id' | 'revision'>;

/** An attribute of a family, as far as an import needs to know it. */
export interface Attribute {
  key: string;
  type: string;
  perLanguage: boolean;
  multiple: boolean;
  unit?: string | null;
}

export interface FamilyDetail {
  attributes: Attribute[];
  /** Whether Productr cut the attributes, as it cuts every long answer. */
  attributesMore?: boolean;
  variants: { key: string; levels: { axes: string[]; attributes: string[] }[] }[];
}

/** What a column of an uploaded file is read as, as Productr suggests it by the column's name. */
export interface ImportColumn {
  column: string;
  target: { kind: string };
}

export interface ImportRun {
  status: string;
  created: number;
  changed: number;
  unchanged: number;
  failed: number;
  /** The first of the rows refused; the file's header is row 1. */
  failures: { row: number; problem: string; column: string | null }[];
}

export interface FoundProduct {
  id: string;
  modelCode: string | null;
  enabled: boolean;
}

export interface HeldVariant {
  id: string;
  sku: string | null;
  gtin: string | null;
  revision: number;
}

/** What a product's variants are called in brickfox. */
export interface ProductLinks {
  code: string | null;
  variants: Map<string, string>;
  /** Whether the product has more variants than Productr hands out. */
  isCut: boolean;
}

export interface ProductrClient {
  fileColumns(): Promise<FileColumns>;
  categoryTrees(): Promise<CategoryTree[]>;
  categoriesOf(treeId: string): Promise<Category[]>;
  /** Without a parent it makes a tree of its own. */
  createCategory(category: CategoryTexts & { key: string; parentId?: string; slugs?: Record<string, string> }): Promise<Written>;
  updateCategory(id: string, change: CategoryTexts & { revision: number }): Promise<Written>;
  moveCategory(id: string, to: { parentId: string; revision: number }): Promise<Written>;
  familyId(key: string): Promise<string | undefined>;
  family(id: string): Promise<FamilyDetail>;
  /** The variants linked to these ids of brickfox, by them. */
  linkedVariants(externalIds: readonly string[]): Promise<Map<string, string>>;
  /** Those of the SKUs that a variant holds. */
  heldSkus(skus: readonly string[]): Promise<Set<string>>;
  productByCode(code: string): Promise<FoundProduct | undefined>;
  /** The variant with this SKU and its product. */
  productBySku(sku: string): Promise<{ productId: string; variantId: string } | undefined>;
  /** The family a product is in. */
  familyIdOf(productId: string): Promise<string | undefined>;
  /** brickfox's ids of a product's first variants, by Productr's, and the product's code; undefined where Productr has no such product. */
  linksOf(productId: string): Promise<ProductLinks | undefined>;
  /** A product's first variants with what a change of one names: Productr hands out no more than 20 of them. */
  firstVariantsOf(productId: string): Promise<HeldVariant[]>;
  correctVariant(id: string, codes: { sku?: string; gtin?: string; revision: number }): Promise<unknown>;
  setEnabled(productId: string, enabled: boolean): Promise<unknown>;
  uploadImport(csv: string): Promise<{ id: string; total: number; columns: ImportColumn[] }>;
  startImport(id: string, columns: ImportColumn[], total: number): Promise<unknown>;
  importRun(id: string): Promise<ImportRun>;
  priceLists(): Promise<PriceList[]>;
  /** Every current price of a list. */
  pricesOf(priceListId: string): Promise<ListedPrice[]>;
  setPrice(price: PriceNamed & { validTo: string | null }): Promise<unknown>;
  /** `amount` is the one read; Productr refuses the removal where it holds another by now. */
  removePrice(price: PriceNamed): Promise<unknown>;
}

/**
 * What a tree may grow to: Productr cuts its answer near 200,000 bytes, and translations, product counts and texts a person
 * adds there take room too.
 */
export const TREE_BYTES = 160_000;

const LINKS_PER_READ = 100;
const SKUS_PER_READ = 50;
/** Families and price lists are read a page at a time; no project has as many. */
const LIST_PAGES = 50;
/** Of 100 prices each; a list with more is no list of special prices. */
const PRICE_PAGES = 2000;

const SEARCH_CHARS = 100;
/** Productr's search finds a part of a code or SKU too: pages read for the exact one. */
const SEARCH_PAGES = 4;
/** Products whose variants are read to find the one with a SKU. */
const SKU_PRODUCTS = 20;
/** SKUs go into an address, which has to stay short. */
const ADDRESS_CHARS = 4000;

const inParts = <T>(items: readonly T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, part) => items.slice(part * size, (part + 1) * size));

/** SKUs in lists of at most `ADDRESS_CHARS` as an address writes them. */
function addressParts(skus: readonly string[]): string[][] {
  const parts: string[][] = [];
  let chars = Infinity;
  for (const sku of skus) {
    const size = encodeURIComponent(sku).length + 3;
    if (chars + size > ADDRESS_CHARS || parts.at(-1)!.length >= SKUS_PER_READ) {
      parts.push([]);
      chars = 0;
    }
    parts.at(-1)!.push(sku);
    chars += size;
  }
  return parts;
}

const unreadable = () => new ProductrUnreadable('Productr gave an answer that cannot be read.');

export function createProductrClient(token: string, options: ApiOptions = {}): ProductrClient {
  const unanswered = () => new ProductrError('Productr did not answer. Try again later.');
  const call = apiCaller(PRODUCTR_URL, token, unanswered, options);

  const ask = async (method: string, path: string, body?: object | string) => read(method, await call(method, path, body));

  function read(method: string, answer: ApiAnswer): Record<string, unknown> {
    const { status, text } = answer;
    if (status === 401) throw new ProductrError('Productr refused the token: it is wrong, revoked or expired. Issue a new one.');
    if (status === 403) throw new ProductrError('The Productr token lacks a scope this app needs.');
    if (status === 409 || (status === 404 && method === 'DELETE')) throw new ProductrConflict();
    const fields = fieldsOf(text);
    if (status === 400 && typeof fields.field === 'string') throw new ProductrRefusal(fields.field);
    // An upload names its problems as the pages do.
    const [first] = Array.isArray(fields.problems) ? (fields.problems as { path?: unknown; problem?: unknown }[]) : [];
    if (status === 400 && first) throw new ProductrRefusal([first.path, first.problem].filter(Boolean).join(': '));
    if (status !== 200 && status !== 201) throw new ProductrError(`Productr gave an unexpected answer (${status}).`);
    return fields;
  }

  async function write(method: string, path: string, body: object): Promise<Written> {
    const { id, revision } = await ask(method, path, body);
    if (typeof id !== 'string' || typeof revision !== 'number') throw unreadable();
    return { id, revision };
  }

  async function searched(search: string, after?: string) {
    const { products, next } = await ask('POST', 'products/search', { search, ...(after && { after }) });
    if (!Array.isArray(products)) throw unreadable();
    return { products: products as FoundProduct[], next: typeof next === 'string' ? next : undefined };
  }

  /** The records of every page of a list. */
  async function everyPage(path: string, name: string, pages: number): Promise<unknown[]> {
    const all: unknown[] = [];
    let after: string | undefined;
    for (let page = 0; page < pages; page += 1) {
      const { [name]: records, next } = await ask('GET', after === undefined ? path : `${path}?${new URLSearchParams({ after })}`);
      if (!Array.isArray(records)) throw unreadable();
      all.push(...(records as unknown[]));
      if (typeof next !== 'string') return all;
      after = next;
    }
    throw new ProductrError(`Productr did not come to an end of ${path}.`);
  }

  async function heldVariant(productId: string, sku: string) {
    const { variants } = await ask('GET', `products/${productId}/variants?${new URLSearchParams({ search: sku })}`);
    if (!Array.isArray(variants)) throw unreadable();
    return (variants as { id: string; sku: string | null }[]).find((variant) => variant.sku === sku);
  }

  return {
    async fileColumns() {
      const { priceLists, sources, locales } = await ask('GET', 'file-columns');
      if (![priceLists, sources, locales].every(Array.isArray)) throw unreadable();
      return { priceLists, sources, locales } as FileColumns;
    },
    async categoryTrees() {
      const { trees } = await ask('GET', 'categories');
      if (!Array.isArray(trees)) throw unreadable();
      return trees as CategoryTree[];
    },
    async categoriesOf(treeId) {
      const { categories, categoriesMore } = await ask('GET', `categories?${new URLSearchParams({ treeId })}`);
      if (!Array.isArray(categories)) throw unreadable();
      // Productr cuts a long answer and has no way to read on; a sync over a part of the tree would make the rest twice.
      if (categoriesMore === true) {
        throw new ProductrError(`The category tree is larger than Productr hands out at once (${categories.length} read).`);
      }
      return categories as Category[];
    },
    createCategory: (category) => write('POST', 'categories', category),
    updateCategory: (id, change) => write('PUT', `categories/${id}`, change),
    moveCategory: (id, to) => write('POST', `categories/${id}/move`, { ...to, position: 'last' }),
    async familyId(key) {
      let after: unknown;
      for (let page = 0; page < LIST_PAGES; page += 1) {
        const { families, next } = await ask('GET', typeof after === 'string' ? `families?${new URLSearchParams({ after })}` : 'families');
        if (!Array.isArray(families)) throw unreadable();
        const found = (families as { id: string; key: string }[]).find((family) => family.key === key);
        if (found) return found.id;
        if (typeof next !== 'string') return undefined;
        after = next;
      }
      return undefined;
    },
    async family(id) {
      const { attributes, attributesMore, variants } = await ask('GET', `families/${id}`);
      if (!Array.isArray(attributes) || !Array.isArray(variants)) throw unreadable();
      return { attributes, attributesMore: attributesMore === true, variants } as FamilyDetail;
    },
    async linkedVariants(externalIds) {
      const linked = new Map<string, string>();
      for (const ids of inParts(externalIds, LINKS_PER_READ)) {
        const { found } = await ask('POST', 'external-ids/lookup', { recordType: 'variant', ids });
        if (!Array.isArray(found)) throw unreadable();
        for (const { externalId, recordId } of found as { externalId: string; recordId: string }[]) linked.set(externalId, recordId);
      }
      return linked;
    },
    async heldSkus(skus) {
      const held = new Set<string>();
      // The SKUs go as one list with commas between them, so one that holds a comma cannot be asked for.
      for (const part of addressParts(skus.filter((sku) => !sku.includes(',')))) {
        const { items } = await ask('GET', `stock?${new URLSearchParams({ skus: part.join(',') })}`);
        if (!Array.isArray(items)) throw unreadable();
        for (const { sku, known } of items as { sku: string; known: boolean }[]) if (known) held.add(sku);
      }
      return held;
    },
    async productByCode(code) {
      let after: string | undefined;
      for (let page = 0; page < SEARCH_PAGES; page += 1) {
        const { products, next } = await searched(code, after);
        const found = products.find(({ modelCode }) => modelCode === code);
        if (found || !next) return found;
        after = next;
      }
      return undefined;
    },
    async productBySku(sku) {
      // The search takes no more, and would be refused.
      if (sku.length > SEARCH_CHARS) return undefined;
      const { products } = await searched(sku);
      for (const { id } of products.slice(0, SKU_PRODUCTS)) {
        const variant = await heldVariant(id, sku);
        if (variant) return { productId: id, variantId: variant.id };
      }
      return undefined;
    },
    async linksOf(productId) {
      const answer = await call('GET', `products/${encodeURIComponent(productId)}`);
      // An id of another shop system is none Productr could have made, which it answers with a 400.
      if (answer.status === 404 || answer.status === 400) return undefined;
      const { identifiers, variants } = read('GET', answer) as {
        identifiers?: { modelCode?: string | null };
        variants?: {
          items?: { id: string; externalIds?: { connector: string; recordType: string; externalId: string }[] }[];
          more?: boolean;
        };
      };
      if (!Array.isArray(variants?.items)) throw unreadable();
      const links = variants.items.flatMap(({ id, externalIds = [] }) =>
        externalIds
          .filter(({ connector, recordType }) => connector === CONNECTOR && recordType === 'variant')
          .map(({ externalId }) => [id, externalId] as const)
      );
      return { code: identifiers?.modelCode ?? null, variants: new Map(links), isCut: variants.more === true };
    },
    async firstVariantsOf(productId) {
      const { items } = Object((await ask('GET', `products/${productId}`)).variants) as { items?: unknown };
      if (!Array.isArray(items)) throw unreadable();
      return items as HeldVariant[];
    },
    async familyIdOf(productId) {
      const { family } = Object((await ask('GET', `products/${productId}`)).product) as { family?: { id: string } | null };
      return family?.id;
    },
    correctVariant: (id, codes) => ask('PUT', `variants/${id}`, codes),
    setEnabled: (productId, enabled) => ask('PUT', `products/${productId}/enabled`, { enabled }),
    async uploadImport(csv) {
      const { id, total, file } = await ask('POST', `imports?${new URLSearchParams({ name: 'brickfox.csv' })}`, csv);
      const { suggested } = Object(file) as { suggested?: unknown };
      if (typeof id !== 'string' || typeof total !== 'number' || !Array.isArray(suggested)) throw unreadable();
      return { id, total, columns: suggested as ImportColumn[] };
    },
    startImport: (id, columns, total) => ask('POST', `imports/${id}/start`, { mapping: { columns }, expected: total }),
    async importRun(id) {
      const run = await ask('GET', `file-runs/${id}`);
      if (typeof run.status !== 'string' || !Array.isArray(run.failures)) throw unreadable();
      return run as unknown as ImportRun;
    },
    priceLists: async () => (await everyPage('price-lists', 'lists', LIST_PAGES)) as PriceList[],
    pricesOf: async (priceListId) => (await everyPage(`price-lists/${priceListId}`, 'prices', PRICE_PAGES)) as ListedPrice[],
    setPrice: ({ validTo, ...price }) => ask('PUT', 'prices', { ...price, ...(validTo !== null && { validTo }) }),
    // Named in the address: Productr reads no body of a removal.
    removePrice: ({ variantId, priceListId, amount }) =>
      ask('DELETE', `prices?${new URLSearchParams({ variantId, priceListId, amount: String(amount) })}`),
  };
}
