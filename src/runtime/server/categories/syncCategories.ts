import { type BrickfoxCategory, categoryOf, type Texts } from './brickfoxCategory';
import { ROOT_KEY } from './categoryKey';
import type { BrickfoxClient } from '../brickfox/client';
import type { Category, ProductrClient } from '../productr/client';
import type { TaskLogger } from '@laioutr-core/core-types/tasks';
import { changesOf } from '../brickfox/changes';
import { TREE_BYTES } from '../productr/client';
import { ProductrError } from '../productr/productrError';
import { ProductrRefusal } from '../productr/productrRefusal';

/** The refusals and deletions one run names in its log; the counts hold them all. */
const NAMED = 50;

/** The held texts with ours laid over them: a language brickfox does not send, such as a translation, stays. */
const laidOver = (held: Texts, ours: Texts): Texts | undefined =>
  Object.entries(ours).some(([language, text]) => held[language] !== text) ? { ...held, ...ours } : undefined;

/**
 * The tree's name until its first full export is through. The app keeps nothing itself, so this is what tells a later run
 * to read everything again instead of going on where brickfox stands.
 */
const UNFINISHED = 'brickfox (first import not finished)';

/** What a category takes in Productr's answer beside its texts: ids, counts and the names of the fields. */
const ROW_BYTES = 420;
const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Productr's tree of brickfox's categories, made when there is none. */
async function openTree(productr: ProductrClient) {
  const root = (await productr.categoryTrees()).find((tree) => tree.key === ROOT_KEY);
  if (root) return { root, categories: await productr.categoriesOf(root.id) };
  const label = { en: UNFINISHED };
  try {
    return { root: { ...(await productr.createCategory({ key: ROOT_KEY, label })), key: ROOT_KEY, label }, categories: [] };
  } catch (error) {
    if (!(error instanceof ProductrRefusal)) throw error;
    throw new ProductrError(
      `The app needs a category tree with the key ${ROOT_KEY} and Productr refused it (${error.reason}). Another category may hold that key or address.`
    );
  }
}

/** The run of Sunday 02:07 UTC reads everything. One schedule, so it never runs beside an hourly one. */
export const isWeeklyExport = (now: Date) => now.getUTCDay() === 0 && now.getUTCHours() === 2;

/**
 * Takes brickfox's changed categories over into one tree of Productr; the first time, all of them. A category Productr
 * refuses is named and passed over, since it would hold back every later one. A page's categories are put below their
 * parents once all of it is there; one that cannot be yet is tried again with every later page of the run.
 */
export async function syncCategories(
  brickfox: BrickfoxClient,
  productr: ProductrClient,
  log: TaskLogger,
  { fullExport }: { fullExport: boolean }
) {
  const { root, categories } = await openTree(productr);
  const isFirst = root.label.en === UNFINISHED;
  const held = new Map(categories.map((category) => [category.key, category]));
  /** The categories to be put below a parent, and which; none is the top. */
  const wanted = new Map<string, BrickfoxCategory>();
  let treeBytes = categories.reduce((sum, category) => sum + bytesOf(category), 0);
  const done = { created: 0, updated: 0, moved: 0, refused: 0, deletedInBrickfox: 0, withoutParent: 0 };
  let named = 0;
  const report = (message: string, fields: Record<string, string>) => {
    if ((named += 1) <= NAMED) log.warn(message, fields);
  };

  /** Stops before the tree outgrows what Productr can hand out: past that, no run could read it again. */
  function checkRoom(bytes: number) {
    if (treeBytes + bytes > TREE_BYTES) {
      throw new ProductrError(`The category tree has reached the size Productr hands out at once (${held.size} categories).`);
    }
  }

  /** Runs one write; a refusal is counted and named, and answers undefined. */
  async function attempt<T>(externalId: string, write: () => Promise<T>): Promise<T | undefined> {
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof ProductrRefusal)) throw error;
      done.refused += 1;
      report('Productr refused a category', { category: externalId, reason: error.reason });
      return undefined;
    }
  }

  async function create(category: BrickfoxCategory, parentId: string): Promise<Category | undefined> {
    const { key, label, description, slugs } = category;
    if (Object.keys(label).length === 0) report('A category came without a name', { category: category.externalId });
    const bytes = ROW_BYTES + bytesOf({ key, label, description, slugs });
    checkRoom(bytes);
    let below = parentId;
    const createBelow = async (id: string) => {
      below = id;
      const body = { key, label, description, parentId: id };
      try {
        return await productr.createCategory({ ...body, slugs });
      } catch (error) {
        // Another category holds the address: this one takes its key's.
        if (error instanceof ProductrRefusal && /^slugs[^;]*: slugTaken$/.test(error.reason)) return productr.createCategory(body);
        throw error;
      }
    };
    const made = await attempt(category.externalId, async () => {
      try {
        return await createBelow(parentId);
      } catch (error) {
        // The parent may have to move first (too deep where it is now): made at the top, it is moved with the page's others.
        if (parentId !== root.id && error instanceof ProductrRefusal && error.reason.startsWith('parentId')) return createBelow(root.id);
        throw error;
      }
    });
    if (!made) return undefined;
    treeBytes += bytes;
    done.created += 1;
    return { id: made.id, key, parentId: below, label, description, revision: made.revision };
  }

  async function update(category: BrickfoxCategory, current: Category) {
    const label = laidOver(current.label, category.label);
    const description = laidOver(current.description, category.description);
    if (!label && !description) return;
    const parts = { ...(label && { label }), ...(description && { description }) };
    const bytes = bytesOf({ ...current, ...parts }) - bytesOf(current);
    if (bytes > 0) checkRoom(bytes);
    const next = await attempt(category.externalId, () => productr.updateCategory(current.id, { ...parts, revision: current.revision }));
    if (!next) return;
    Object.assign(current, parts, { revision: next.revision });
    treeBytes += bytes;
    done.updated += 1;
  }

  async function take(category: BrickfoxCategory) {
    const { key, parentKey } = category;
    const current = held.get(key);
    if (current) {
      await update(category, current);
    } else {
      const made = await create(category, (parentKey !== undefined && held.get(parentKey)?.id) || root.id);
      if (!made) return;
      held.set(key, made);
    }
    wanted.set(key, category);
  }

  const parentIdOf = ({ parentKey }: BrickfoxCategory) => (parentKey === undefined ? root.id : held.get(parentKey)?.id);

  /** Puts every category below its parent; one move can make room for another, so it goes on while any succeeds. */
  async function place() {
    const refusals = new Map<string, string>();
    for (let moved = true; moved;) {
      moved = false;
      for (const [key, category] of wanted) {
        const parentId = parentIdOf(category);
        if (parentId === undefined) continue;
        const current = held.get(key)!;
        if (current.parentId !== parentId) {
          try {
            const { revision } = await productr.moveCategory(current.id, { parentId, revision: current.revision });
            Object.assign(current, { parentId, revision });
          } catch (error) {
            if (!(error instanceof ProductrRefusal)) throw error;
            refusals.set(category.externalId, error.reason);
            continue;
          }
          done.moved += 1;
          moved = true;
        }
        wanted.delete(key);
        refusals.delete(category.externalId);
      }
    }
    return refusals;
  }

  let unplaced = new Map<string, string>();
  for await (const records of changesOf(brickfox, 'categories', { fullExport: fullExport || isFirst })) {
    for (const record of records) {
      const category = categoryOf(record);
      if (!category) continue;
      if (!category.deleted) {
        await take(category);
      } else if (held.has(category.key)) {
        done.deletedInBrickfox += 1;
        report('A category deleted in brickfox is still in Productr: remove it there', { category: category.externalId });
      }
    }
    unplaced = await place();
  }
  for (const [category, reason] of unplaced) report('Productr refused to move a category', { category, reason });
  done.refused += unplaced.size;
  done.withoutParent = [...wanted.values()].filter((category) => parentIdOf(category) === undefined).length;
  if (isFirst) await productr.updateCategory(root.id, { label: { en: 'brickfox', de: 'brickfox' }, revision: root.revision });
  return done;
}
