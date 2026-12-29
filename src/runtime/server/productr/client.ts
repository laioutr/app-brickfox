import { setTimeout } from 'node:timers/promises';
import { ProductrError } from './productrError';
import { ProductrRefusal } from './productrRefusal';

/** Productr's public API. */
export const PRODUCTR_URL = 'https://api.laioutr.cloud/pim/v1/api';

const TIMEOUT_MS = 30_000;

/** What a column of an import may be in this project. */
export interface FileColumns {
  priceLists: { key: string }[];
  sources: { key: string }[];
  locales: string[];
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

export interface ProductrClient {
  fileColumns(): Promise<FileColumns>;
  categoryTrees(): Promise<CategoryTree[]>;
  categoriesOf(treeId: string): Promise<Category[]>;
  /** Without a parent it makes a tree of its own. */
  createCategory(category: CategoryTexts & { key: string; parentId?: string; slugs?: Record<string, string> }): Promise<Written>;
  updateCategory(id: string, change: CategoryTexts & { revision: number }): Promise<Written>;
  moveCategory(id: string, to: { parentId: string; revision: number }): Promise<Written>;
}

/** Productr takes a bounded number of calls a minute; a long run waits instead of failing. */
const BUSY_WAIT_MS = 20_000;
const BUSY_WAITS = 6;

/**
 * What a tree may grow to: Productr cuts its answer near 200,000 bytes, and translations, product counts and texts a person
 * adds there take room too.
 */
export const TREE_BYTES = 160_000;

const unreadable = () => new ProductrError('Productr gave an answer that cannot be read.');

export function createProductrClient(
  token: string,
  { signal, fetcher = fetch, busyWaitMs = BUSY_WAIT_MS }: { signal?: AbortSignal; fetcher?: typeof fetch; busyWaitMs?: number } = {}
): ProductrClient {
  async function send(method: string, path: string, body?: object) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const response = await fetcher(`${PRODUCTR_URL}/${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${token}`,
          ...(body && { 'content-type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
        redirect: 'manual',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      return { status: response.status, text: await response.text() };
    } catch {
      signal?.throwIfAborted();
      throw new ProductrError('Productr did not answer. Try again later.');
    }
  }

  async function ask(method: string, path: string, body?: object): Promise<Record<string, unknown>> {
    let answer = await send(method, path, body);
    for (let waits = 0; answer.status === 429 && waits < BUSY_WAITS; waits += 1) {
      await setTimeout(busyWaitMs, undefined, { signal });
      answer = await send(method, path, body);
    }
    const { status, text } = answer;
    if (status === 401) throw new ProductrError('Productr refused the token: it is wrong, revoked or expired. Issue a new one.');
    if (status === 403) throw new ProductrError('The Productr token lacks a scope this app needs.');
    if (status === 409) throw new ProductrError('Someone changed the same record in Productr meanwhile. The next run takes it over.');
    let read: Record<string, unknown>;
    try {
      read = Object(JSON.parse(text)) as Record<string, unknown>;
    } catch {
      read = {};
    }
    if (status === 400 && typeof read.field === 'string') throw new ProductrRefusal(read.field);
    if (status !== 200 && status !== 201) throw new ProductrError(`Productr gave an unexpected answer (${status}).`);
    return read;
  }

  async function write(method: string, path: string, body: object): Promise<Written> {
    const { id, revision } = await ask(method, path, body);
    if (typeof id !== 'string' || typeof revision !== 'number') throw unreadable();
    return { id, revision };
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
  };
}
