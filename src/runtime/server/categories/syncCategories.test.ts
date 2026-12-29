import { describe, expect, it } from 'vitest';
import { categoryOf } from './brickfoxCategory';
import { categoryKeyOf } from './categoryKey';
import { isWeeklyExport, syncCategories } from './syncCategories';
import type { Category } from '../productr/client';
import { createBrickfoxClient } from '../brickfox/client';
import { createProductrClient } from '../productr/client';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PRODUCTR_KEY = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;

interface Sent {
  id: string;
  parent?: string;
  name?: string;
  text?: string;
  deleted?: boolean;
}
const record = ({ id, parent, name = `Name ${id}`, text, deleted }: Sent) => ({
  externalId: id,
  ...(parent && { externalParentId: parent }),
  ...(deleted && { deleted }),
  descriptions: { elements: [{ name, description: text, language: { shortIsoCode: 'de' } }] },
});

/** brickfox's list, a page per read, with what each read asked for. */
function brickfoxWith(...pages: Sent[][]) {
  const reads: string[] = [];
  const fetcher = (async (url: string | URL | Request) => {
    const { pathname, search, searchParams } = new URL(String(url));
    if (pathname === '/api/login_check') return json(200, { token: 'jwt' });
    reads.push(search);
    const page = Number(searchParams.get('cursor') ?? 0);
    return json(200, { elements: (pages[page] ?? []).map(record), nextCursor: String(page + 1), hasMore: page + 1 < pages.length });
  }) as typeof fetch;
  return { reads, client: createBrickfoxClient({ email: 'connector@example.test', password: 'x' }, { fetcher }) };
}

/** Productr's categories, kept as its API keeps them: keys and slugs once each, a revision per write. */
function productr({
  maxDepth = 99,
  refuse = [],
  down = [],
  cut = false,
}: { maxDepth?: number; refuse?: string[]; down?: string[]; cut?: boolean } = {}) {
  const rows: (Category & { slugs: Record<string, string> })[] = [];
  const writes: string[] = [];
  const depthOf = (id: string | null | undefined): number => (id ? 1 + depthOf(rows.find((row) => row.id === id)?.parentId) : 0);
  const refused = (field: string) => json(400, { error: 'refused', field });
  const fetcher = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(String(url));
    const [, id, action] = pathname.split('/api/')[1]!.split('/');
    if (init.method === 'GET') {
      if (searchParams.has('treeId'))
        return json(200, { categories: rows.filter((row) => row.parentId), ...(cut && { categoriesMore: true }) });
      return json(200, { trees: rows.filter((row) => !row.parentId) });
    }
    const body = JSON.parse(String(init.body)) as Category & { slugs?: Record<string, string> };
    if (id === undefined) {
      if (down.includes(body.key)) return json(500, {});
      if (refuse.includes(body.key)) return refused('label: missing');
      if (rows.some((row) => row.key === body.key)) return refused('key: keyTaken');
      if (depthOf(body.parentId) >= maxDepth) return refused('parentId: tooDeep');
      const slugs = body.slugs ?? { '': body.key };
      if (rows.some((row) => Object.entries(slugs).some(([language, slug]) => row.slugs[language] === slug)))
        return refused('slugs: slugTaken');
      rows.push({
        ...body,
        id: `id-${body.key}`,
        parentId: body.parentId ?? null,
        description: body.description ?? {},
        slugs,
        revision: 1,
      });
      writes.push(`create ${body.key}`);
      return json(201, { id: `id-${body.key}`, revision: 1 });
    }
    const row = rows.find((candidate) => candidate.id === id)!;
    if (body.revision !== row.revision) return json(409, { error: 'changed' });
    const isBelow = (from: string | null | undefined): boolean =>
      from === id || (!!from && isBelow(rows.find((other) => other.id === from)?.parentId));
    if (action === 'move' && isBelow(body.parentId)) return refused('parentId: badParent');
    const { revision: _, ...change } = body;
    Object.assign(row, change, { revision: row.revision + 1 });
    writes.push(`${action ?? 'update'} ${row.key}`);
    return json(200, { id, revision: row.revision });
  }) as typeof fetch;
  const parentOf = (externalId: string) =>
    rows.find((row) => row.id === rows.find(({ key }) => key === categoryKeyOf(externalId))?.parentId)?.key;
  const rowOf = (externalId: string) => rows.find(({ key }) => key === categoryKeyOf(externalId));
  return { writes, parentOf, rowOf, rows, client: createProductrClient('prt_x', { fetcher }) };
}

function logger() {
  const lines: [string, unknown][] = [];
  const line = (message: string, fields?: unknown) => {
    lines.push([message, fields]);
  };
  return { lines, log: { info: line, warn: line, error: line } };
}

const run = (from: ReturnType<typeof brickfoxWith>, to: ReturnType<typeof productr>, { fullExport = false, log = logger().log } = {}) =>
  syncCategories(from.client, to.client, log, { fullExport });

describe('syncCategories', () => {
  it('moves a child below its parent when the parent comes on a later page', async () => {
    const to = productr();
    const done = await run(brickfoxWith([{ id: '2', parent: '1' }], [{ id: '1' }]), to);
    expect(to.parentOf('2')).toBe(categoryKeyOf('1'));
    expect(to.parentOf('1')).toBe('brickfox');
    expect(done).toMatchObject({ created: 2, moved: 1, withoutParent: 0 });
  });

  it('leaves a known category where it is while its parent is unknown', async () => {
    const to = productr();
    await run(brickfoxWith([{ id: '1' }, { id: '2', parent: '1' }]), to);
    const done = await run(brickfoxWith([{ id: '2', parent: '9' }]), to);
    expect(to.parentOf('2')).toBe(categoryKeyOf('1'));
    expect(done).toMatchObject({ moved: 0, withoutParent: 1 });
  });

  it('writes nothing for what Productr holds already', async () => {
    const to = productr();
    const pages = [{ id: '1' }, { id: '2', parent: '1' }];
    await run(brickfoxWith(pages), to);
    const before = to.writes.length;
    await run(brickfoxWith(pages), to);
    expect(to.writes).toHaveLength(before);
  });

  it('changes a name without touching a translation or the address', async () => {
    const to = productr();
    await run(brickfoxWith([{ id: '1', name: 'Zelte' }]), to);
    const row = to.rowOf('1')!;
    row.label.en = 'Tents';
    await run(brickfoxWith([{ id: '1', name: 'Große Zelte' }]), to);
    expect(row.label).toEqual({ de: 'Große Zelte', en: 'Tents' });
    expect(row.slugs).toEqual({ de: 'zelte-1' });
  });

  it('acknowledges every page, the last one too, and starts from the beginning only the first time', async () => {
    const to = productr();
    const first = brickfoxWith([{ id: '1' }], [{ id: '2' }]);
    await run(first, to);
    expect(first.reads).toEqual(['?acknowledge=1&fullExport=true', '?acknowledge=1&cursor=1', '?acknowledge=1&cursor=2']);
    const second = brickfoxWith([]);
    await run(second, to);
    expect(second.reads).toEqual(['?acknowledge=1']);
  });

  it('does not acknowledge a page Productr could not take', async () => {
    const from = brickfoxWith([{ id: '1' }], [{ id: '2' }]);
    await expect(run(from, productr({ down: [categoryKeyOf('1')] }))).rejects.toThrow('unexpected answer (500)');
    expect(from.reads).toHaveLength(1);
  });

  it('reads everything again after a first import that broke off, and only then', async () => {
    const down = [categoryKeyOf('2')];
    const to = productr({ down });
    const pages: Sent[][] = [[{ id: '1' }], [{ id: '2' }]];
    await expect(run(brickfoxWith(...pages), to)).rejects.toThrow('unexpected answer (500)');
    down.length = 0;
    const again = brickfoxWith(...pages);
    await run(again, to);
    expect(again.reads[0]).toBe('?acknowledge=1&fullExport=true');
    expect(to.rowOf('2')).toBeDefined();
    const later = brickfoxWith([]);
    await run(later, to);
    expect(later.reads).toEqual(['?acknowledge=1']);
  });

  it('swaps a parent and its child, whichever comes first', async () => {
    const to = productr();
    await run(brickfoxWith([{ id: '1' }, { id: '2', parent: '1' }]), to);
    const done = await run(brickfoxWith([{ id: '1', parent: '2' }], [{ id: '2' }]), to);
    expect(to.parentOf('1')).toBe(categoryKeyOf('2'));
    expect(to.parentOf('2')).toBe('brickfox');
    expect(done).toMatchObject({ moved: 2, refused: 0 });
  });

  it('reports a move Productr goes on refusing', async () => {
    const to = productr();
    const { lines, log } = logger();
    const done = await run(
      brickfoxWith([
        { id: '1', parent: '2' },
        { id: '2', parent: '1' },
      ]),
      to,
      { log }
    );
    expect(done.refused).toBe(1);
    expect(lines).toEqual([['Productr refused to move a category', { category: '1', reason: 'parentId: badParent' }]]);
  });

  it('puts a category below the parent it was sent with last', async () => {
    const to = productr();
    await run(brickfoxWith([{ id: '3', parent: '1' }], [{ id: '3', parent: '2' }], [{ id: '2' }, { id: '1' }]), to);
    expect(to.parentOf('3')).toBe(categoryKeyOf('2'));
  });

  it('stops before the tree is too large for Productr to hand out', async () => {
    const to = productr();
    const many = Array.from({ length: 60 }, (_, index) => ({ id: String(index), text: 'x'.repeat(5000) }));
    await expect(run(brickfoxWith(many), to)).rejects.toThrow('reached the size');
    expect(JSON.stringify(to.rows).length).toBeLessThan(170_000);
    expect(to.rows.length).toBeGreaterThan(25);
  });

  it('does not count a refused category against the room', async () => {
    const many = Array.from({ length: 45 }, (_, index) => ({ id: String(index), text: 'x'.repeat(4500) }));
    const to = productr({ refuse: many.map(({ id }) => categoryKeyOf(id)) });
    expect(await run(brickfoxWith([...many, { id: '99' }]), to)).toMatchObject({ created: 1, refused: 45 });
  });

  it('takes a child whose parent is still too deep and moves up in the same page', async () => {
    const to = productr({ maxDepth: 3 });
    await run(brickfoxWith([{ id: '1' }, { id: '2', parent: '1' }]), to);
    const done = await run(brickfoxWith([{ id: '2' }, { id: '3', parent: '2' }]), to);
    expect(to.parentOf('3')).toBe(categoryKeyOf('2'));
    expect(done).toMatchObject({ created: 1, refused: 0 });
  });

  it('says what holds the place of its tree', async () => {
    await expect(run(brickfoxWith([]), productr({ refuse: ['brickfox'] }))).rejects.toThrow('needs a category tree with the key brickfox');
  });

  it('names a refused category and takes the others', async () => {
    const to = productr({ refuse: [categoryKeyOf('1')] });
    const { lines, log } = logger();
    const done = await run(brickfoxWith([{ id: '1' }, { id: '2' }]), to, { log });
    expect(done).toMatchObject({ created: 1, refused: 1 });
    expect(lines).toEqual([['Productr refused a category', { category: '1', reason: 'label: missing' }]]);
  });

  it('gives a category the address of its key when another holds the one of its name', async () => {
    const to = productr();
    await run(
      brickfoxWith([
        { id: 'A 1', name: 'Zelte' },
        { id: 'a-1', name: 'Zelte' },
      ]),
      to
    );
    expect(to.rowOf('A 1')!.slugs).toEqual({ de: 'zelte-a-1' });
    expect(to.rowOf('a-1')!.slugs).toEqual({ '': categoryKeyOf('a-1') });
  });

  it('only reports a deleted category, and only one Productr holds', async () => {
    const to = productr();
    await run(brickfoxWith([{ id: '1' }]), to);
    const done = await run(
      brickfoxWith([
        { id: '1', deleted: true },
        { id: '7', deleted: true },
      ]),
      to
    );
    expect(done).toMatchObject({ deletedInBrickfox: 1, created: 0 });
    expect(to.rowOf('1')).toBeDefined();
  });

  it('stops before writing when Productr hands out a part of the tree only', async () => {
    const to = productr({ cut: true });
    await to.client.createCategory({ key: 'brickfox' });
    const from = brickfoxWith([{ id: '1' }]);
    await expect(run(from, to)).rejects.toThrow('larger than Productr hands out');
    expect(from.reads).toHaveLength(0);
  });
});

describe('categoryKeyOf', () => {
  it('gives every id a key of its own that Productr takes', () => {
    const long = 'x'.repeat(300);
    const ids = [
      '1',
      '01',
      'cat-1',
      'CAT-1',
      'cat_1',
      'cat 1',
      'CAT 1',
      'cat--1',
      '-1',
      'ä',
      'a\u0308',
      '636174',
      'c-1',
      'x-31',
      long,
      `${long}y`,
      '/',
      '1.0',
    ];
    const keys = ids.map(categoryKeyOf);
    expect(new Set(keys).size).toBe(ids.length);
    for (const key of keys) {
      expect(key).toMatch(PRODUCTR_KEY);
      expect(key.length).toBeLessThanOrEqual(64);
    }
  });
});

describe('categoryOf', () => {
  it('takes HTML as plain text and leaves out a language without a code', () => {
    const elements = [
      { name: 'Töpfe &amp; Pfannen', description: '<p>Für <b>draußen</b></p>', language: { shortIsoCode: 'de' } },
      { name: 'Pots', language: { name: 'English' } },
    ];
    expect(categoryOf({ externalId: 12, descriptions: { elements } })).toMatchObject({
      externalId: '12',
      label: { de: 'Töpfe & Pfannen' },
      description: { de: 'Für draußen' },
      slugs: { de: 'toepfe-pfannen-12' },
    });
  });

  it('leaves nothing in a text that Productr cannot store', () => {
    const name = `${'x'.repeat(199)}😀`;
    const elements = [{ name, description: 'a\u0000b \uD83D c 😀', language: { shortIsoCode: 'de' } }];
    const category = categoryOf({ externalId: '1', descriptions: { elements } })!;
    expect(category.label.de).toBe('x'.repeat(199));
    expect(category.description.de).toBe('a b c 😀');
  });

  it('reads entities and a language written another way', () => {
    const elements = [{ name: 'K&uuml;che &#38; Bad &#x20AC; &foo; &constructor; &#99999999;', language: { shortIsoCode: 'de_AT' } }];
    expect(categoryOf({ externalId: '1', descriptions: { elements } })!.label).toEqual({
      'de-AT': 'Küche & Bad € &foo; &constructor; &#99999999;',
    });
    expect(categoryOf({ externalId: '1', descriptions: { elements: [{ name: 'A', language: { shortIsoCode: 'DE' } }] } })!.label).toEqual({
      de: 'A',
    });
  });

  it('passes over a record without an id', () => {
    expect(categoryOf({ externalId: '' })).toBeUndefined();
    expect(categoryOf(null)).toBeUndefined();
  });
});

describe('the Productr client', () => {
  it('waits and asks again while Productr is busy', async () => {
    const answers = [json(429, {}), json(201, { id: 'a', revision: 1 })];
    const fetcher = (async () => answers.shift()!) as typeof fetch;
    const client = createProductrClient('prt_x', { fetcher, busyWaitMs: 1 });
    await expect(client.createCategory({ key: 'a' })).resolves.toEqual({ id: 'a', revision: 1 });
  });
});

describe('isWeeklyExport', () => {
  it.each([
    ['2026-12-27T02:07:00Z', true],
    ['2026-12-27T03:07:00Z', false],
    ['2026-12-28T02:07:00Z', false],
  ])('%s: %s', (now, weekly) => expect(isWeeklyExport(new Date(now))).toBe(weekly));
});
