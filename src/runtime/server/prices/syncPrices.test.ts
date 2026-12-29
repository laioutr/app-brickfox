import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPlaces } from './places';
import { isWeeklyPriceExport, syncPrices } from './syncPrices';
import { json, logger, pagesOfBrickfox, type Row, rowsIn } from '../../../../test/fakes';
import { createBrickfoxClient } from '../brickfox/client';
import { TREE_NAME } from '../categories/treeName';
import { createProductrClient } from '../productr/client';
import { type BrickfoxSettings, settingsOf } from '../settings';

const EUR = { code: 'default', isoCode: 'EUR' };
const price = (amount: number, more: object = {}) => ({ price: amount, net: false, currency: EUR, ...more });
const stock = (location: string, quantity?: number, more: object = {}) => ({ quantity, stockLocation: { externalId: location }, ...more });
const variation = (id: string, prices: object[], stocks: object[] = []) => ({
  externalId: id,
  prices: { elements: prices },
  stocks: { elements: stocks },
});
const product = (...variations: object[]) => ({ externalId: 'p', variations: { elements: variations } });

const list = (key: string, kind: string, more: object = {}) => ({
  id: `id-${key}`,
  key,
  kind,
  currency: 'EUR',
  taxIncluded: true,
  ...more,
});
const LISTS = [
  list('retail', 'regular'),
  list('sale', 'sale'),
  list('rrp', 'recommended'),
  list('retailHuf', 'regular', { currency: 'HUF', taxIncluded: null }),
  list('retailJpy', 'regular', { currency: 'JPY' }),
  list('saleHuf', 'sale', { currency: 'HUF' }),
  list('second', 'regular'),
];
const listed = (variantId: string, amount: number, more: object = {}) => ({
  variantId,
  price: { amount, currency: 'EUR' },
  minQuantity: 1,
  validFrom: null,
  validTo: null,
  originKind: 'connector',
  ...more,
});

/** Productr with the variants `a`, `b` and `c` linked; the id of each is `v-` and brickfox's. */
function productrWith({
  tree = TREE_NAME.done as string | null,
  sources = ['default', 'lager-1', 'shop'],
  held = [] as object[],
  refuses = () => undefined as { problem: string; column: string | null } | undefined,
  refusesSale = false,
  givesUpAt = 0,
  conflicts = 0,
  outrun = 0,
  onImport,
}: {
  tree?: string | null;
  sources?: string[];
  held?: object[];
  refuses?: (row: Row) => { problem: string; column: string | null } | undefined;
  refusesSale?: boolean;
  /** The import that ends as failed, counted from 1. */
  givesUpAt?: number;
  /** Price writes answered as changed meanwhile. */
  conflicts?: number;
  /** Times the tree was renamed just before the app does. */
  outrun?: number;
  onImport?: (rename: (to: string) => void) => void;
} = {}) {
  const imports: Row[][] = [];
  const writes: unknown[] = [];
  /** What the tree was named, in order. */
  const names: string[] = [];
  const reads: string[] = [];
  let revision = 1;
  let name = tree;
  /** The products' task naming the tree in between. */
  const rename = (to: string) => {
    name = to;
    revision += 1;
  };
  const fetcher = (async (url: string | URL | Request, { method = 'GET', body }: RequestInit = {}) => {
    const { pathname, searchParams, search } = new URL(String(url));
    const path = pathname.split('/v1/api/')[1]!;
    const [root, id, action] = path.split('/');
    if (method === 'PUT' || method === 'DELETE') {
      if (root === 'categories') {
        if (outrun > 0) {
          outrun -= 1;
          rename(TREE_NAME.pricesAgain);
        }
        const change = JSON.parse(String(body)) as { label: { en: string }; revision: number };
        if (change.revision !== revision) return json(409, {});
        rename(change.label.en);
        names.push(change.label.en);
        return json(200, { id, revision });
      }
      if (conflicts > 0) {
        conflicts -= 1;
        return json(409, {});
      }
      if (refusesSale && root === 'prices') return json(400, { error: 'invalidRequest', field: 'amount' });
      writes.push(method === 'PUT' ? { path, body: JSON.parse(String(body)) as unknown } : { removed: Object.fromEntries(searchParams) });
      return json(200, { id: id ?? 'x', revision: 2 });
    }
    reads.push(`${path}${search}`);
    switch (root) {
      case 'categories':
        return json(200, { trees: name === null ? [] : [{ id: 'tree', key: 'brickfox', label: { en: name }, revision }] });
      case 'file-columns':
        return json(200, { priceLists: [], sources: sources.map((key) => ({ key })), locales: ['de'] });
      case 'price-lists':
        // One a page, so that what comes later is read too.
        if (id !== undefined) {
          const at = Number(searchParams.get('after') ?? 0);
          return json(200, { prices: held.slice(at, at + 1), next: at + 1 < held.length ? String(at + 1) : null });
        }
        return searchParams.has('after') ? json(200, { lists: LISTS.slice(3) }) : json(200, { lists: LISTS.slice(0, 3), next: 'n' });
      case 'external-ids':
        return json(200, {
          found: (JSON.parse(String(body)) as { ids: string[] }).ids
            .filter((one) => ['a', 'b', 'c'].includes(one))
            .map((externalId) => ({ externalId, recordId: `v-${externalId}` })),
        });
      case 'imports': {
        if (action === 'start') return json(200, { id });
        imports.push(rowsIn(String(body)));
        onImport?.(rename);
        return json(201, { id: 'run', total: imports.at(-1)!.length, file: { suggested: [] } });
      }
      default: {
        const failures = imports.at(-1)!.flatMap((row, at) => {
          const refusal = refuses(row);
          return refusal ? [{ row: at + 2, ...refusal }] : [];
        });
        const changed = imports.at(-1)!.length - failures.length;
        return json(200, {
          status: imports.length === givesUpAt ? 'failed' : 'done',
          created: 0,
          changed,
          failed: failures.length,
          failures,
        });
      }
    }
  }) as typeof fetch;
  return { imports, writes, names, reads, client: createProductrClient('prt_x', { fetcher }) };
}

const LISTED = { productrPriceList: 'retail', productrSalePriceList: 'sale', productrRecommendedPriceList: 'rrp' };
const EMPTY = { productrPriceList: '', productrSalePriceList: '', productrRecommendedPriceList: '', productrStockSource: '' };

async function run(
  pages: object[][],
  productr: ReturnType<typeof productrWith>,
  settings: Partial<BrickfoxSettings> = LISTED,
  fullExport = false
) {
  const log = logger();
  const brickfox = pagesOfBrickfox(...pages);
  const access = { brickfoxEmail: 'connector@example.test', brickfoxPassword: 'x', productrToken: 'prt_x' };
  const places = await readPlaces(productr.client, settingsOf({ '@laioutr/app-brickfox': { ...access, ...EMPTY, ...settings } }));
  const client = createBrickfoxClient({ email: access.brickfoxEmail, password: 'x' }, { fetcher: brickfox.fetcher });
  const done = await syncPrices(client, productr.client, log as never, { places, fullExport, pollMs: 0 });
  return { done, reads: brickfox.reads, says: (text: string) => log.lines.find(({ message }) => message.includes(text))?.fields };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-29T10:00:00Z'), toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('prices', () => {
  it('go to the lists of the settings, and those of a variant Productr does not hold are left out', async () => {
    const productr = productrWith();
    const variations = [variation('a', [price(79.95, { recommendedRetailPrice: 99 })]), variation('new', [price(5)])];
    const { done } = await run([[product(...variations)]], productr);
    expect(productr.imports).toEqual([[{ variant_id: 'v-a', external_id: 'a', 'price:retail': '79.95', 'price:rrp': '99.00' }]]);
    expect(done).toMatchObject({ changed: 1, notInProductr: 1, refused: 0, valuesLeftOut: 0 });
  });

  it('are written with the digits their currency has, rounded', async () => {
    const productr = productrWith();
    const variations = [
      variation('a', [price(1.005), price(1990, { currency: { isoCode: 'HUF' } }), price(1200.4, { currency: { code: 'jpy' } })]),
    ];
    await run([[product(...variations)]], productr, { productrPriceList: 'retail, retailHuf,retailJpy' });
    expect(productr.imports[0]).toEqual([
      { variant_id: 'v-a', external_id: 'a', 'price:retail': '1.01', 'price:retailHuf': '1990.00', 'price:retailJpy': '1200' },
    ]);
  });

  it('are left out where they would be charged wrongly, and the rest is taken', async () => {
    const productr = productrWith();
    const variations = [
      variation('a', [price(10, { net: true })], [stock('lager-1', 1)]),
      variation('b', [price(0)], [stock('lager-1', 2)]),
      variation('c', [price(10), price(12)], [stock('lager-1', 3)]),
    ];
    const { done, says } = await run([[product(...variations)]], productr, { productrPriceList: 'retail' });
    expect(productr.imports[0]!.map((row) => [row['price:retail'], row['stock:lager-1']])).toEqual([
      [undefined, '1'],
      [undefined, '2'],
      [undefined, '3'],
    ]);
    expect(done.valuesLeftOut).toBe(3);
    expect(says('were left out')).toEqual({ variant: 'a', values: 'net price for the list retail' });
  });

  it('are without tax where the currency says so, and are told of where nothing does', async () => {
    const inNet = price(10, { net: undefined, currency: { isoCode: 'EUR', net: true } });
    const productr = productrWith();
    const { says } = await run([[product(variation('a', [inNet]), variation('b', [price(5, { net: undefined })]))]], productr, {
      productrPriceList: 'retail',
    });
    expect(productr.imports).toEqual([[{ variant_id: 'v-b', external_id: 'b', 'price:retail': '5.00' }]]);
    expect(says('whether they include tax')).toEqual({ count: 1, names: 'retail' });
  });

  it('in a currency without a list are named once', async () => {
    const usd = price(5, { currency: { isoCode: 'USD' } });
    const { says } = await run([[product(variation('a', [usd]), variation('b', [usd]))]], productrWith());
    expect(says('no price list for these currencies')).toEqual({ count: 1, names: 'USD' });
  });

  it('do not cost a variant its stock when Productr refuses one', async () => {
    const refuses = (row: Row) => (row['price:retail'] ? { problem: 'value', column: 'price:retail' } : undefined);
    const productr = productrWith({ refuses });
    const { done } = await run([[product(variation('a', [price(5)], [stock('lager-1', 4)]))]], productr);
    expect(productr.imports.at(-1)).toEqual([{ variant_id: 'v-a', external_id: 'a', 'stock:lager-1': '4' }]);
    expect(done).toMatchObject({ refused: 0, valuesLeftOut: 1 });
  });

  it('need lists of the right kind, one a currency', async () => {
    const places = (settings: Partial<BrickfoxSettings>) => run([], productrWith(), settings);
    await expect(places({ productrPriceList: 'gone' })).rejects.toThrow('no price list with the key gone');
    await expect(places({ productrPriceList: 'sale' })).rejects.toThrow('of the kind sale, not regular');
    await expect(places({ productrPriceList: 'retail,second' })).rejects.toThrow('two price lists in EUR');
    await expect(places({ productrStockSource: 'gone' })).rejects.toThrow('no stock source with the key gone');
  });
});

describe('a special price', () => {
  const special = (more: object = {}) => price(10, { specialPrice: 7.5, ...more });
  const put = (more: object = {}) => ({ path: 'prices', body: { variantId: 'v-a', priceListId: 'id-sale', amount: 750, ...more } });

  it('is set with its end, and only where Productr holds another', async () => {
    const productr = productrWith({
      held: [listed('v-b', 750, { validTo: '2027-01-01T00:00:00.000Z' }), listed('v-c', 750)],
    });
    const until = special({ specialPriceStart: '2026-12-01T00:00:00+01:00', specialPriceEnd: '2027-01-01T01:00:00+01:00' });
    const { done } = await run([[product(variation('a', [until]), variation('b', [until]), variation('c', [special()]))]], productr);
    expect(productr.writes).toEqual([put({ validTo: '2027-01-01T00:00:00.000Z' })]);
    expect(done.salePrices).toBe(1);
    expect(productr.imports[0]![0]).toHaveProperty('price:retail', '10.00');
  });

  it('gets its new end though the amount stays', async () => {
    const productr = productrWith({ held: [listed('v-a', 750, { validTo: '2027-01-01T00:00:00Z' })] });
    await run([[product(variation('a', [special({ specialPriceEnd: '2027-02-01T00:00:00Z' })]))]], productr);
    expect(productr.writes).toEqual([put({ validTo: '2027-02-01T00:00:00.000Z' })]);
  });

  it('is in minor units of its currency', async () => {
    const productr = productrWith();
    const huf = price(2000, { specialPrice: 1990, currency: { isoCode: 'HUF' } });
    await run([[product(variation('a', [huf]))]], productr, { productrSalePriceList: 'saleHuf' });
    expect(productr.writes).toEqual([{ path: 'prices', body: { variantId: 'v-a', priceListId: 'id-saleHuf', amount: 199_000 } }]);
  });

  it('gone from brickfox is removed, but not one a person set, one of a larger quantity or one that has ended', async () => {
    const productr = productrWith({
      held: [
        listed('v-a', 600, { minQuantity: 10 }),
        listed('v-a', 700),
        listed('v-b', 700, { originKind: 'person' }),
        listed('v-c', 700, { validTo: '2026-12-01T00:00:00.000Z' }),
      ],
    });
    const variations = ['a', 'b', 'c'].map((id) => variation(id, [price(10)]));
    await run([[product(...variations)]], productr);
    expect(productr.writes).toEqual([{ removed: { variantId: 'v-a', priceListId: 'id-sale', amount: '700' } }]);
  });

  it('outside its period is none, nor is one whose period cannot be read', async () => {
    const productr = productrWith({ held: [listed('v-a', 700), listed('v-b', 700), listed('v-c', 700)] });
    const { says } = await run(
      [
        [
          product(
            variation('a', [special({ specialPriceEnd: '2026-12-29T09:00:00Z' })]),
            variation('b', [special({ specialPriceStart: '2026-12-30T00:00:00Z' })]),
            variation('c', [special({ specialPriceEnd: 'soon' })])
          ),
        ],
      ],
      productr
    );
    const removed = (variantId: string) => ({ removed: { variantId, priceListId: 'id-sale', amount: '700' } });
    expect(productr.writes).toEqual([removed('v-a'), removed('v-b'), removed('v-c')]);
    expect(says('were left out')).toEqual({ variant: 'c', values: 'period of the special price' });
  });

  it('is written once though its variant comes twice in a run', async () => {
    const productr = productrWith();
    const page = [product(variation('a', [special()]))];
    await run([page, page], productr);
    expect(productr.writes).toEqual([put()]);
    expect(productr.reads.filter((path) => path.startsWith('price-lists/'))).toHaveLength(1);
  });

  it('ends the one before when it cannot be placed', async () => {
    const productr = productrWith({ held: ['a', 'b', 'c'].map((id) => listed(`v-${id}`, 700)) });
    const variations = [
      variation('a', [special({ net: true })]),
      variation('b', [special(), price(12)]),
      variation('c', [], [stock('lager-1', 1)]),
    ];
    await run([[product(...variations)]], productr);
    const removed = (variantId: string) => ({ removed: { variantId, priceListId: 'id-sale', amount: '700' } });
    expect(productr.writes).toEqual([removed('v-a'), removed('v-b'), removed('v-c')]);
  });

  it('is written over a change a person made meanwhile', async () => {
    const productr = productrWith({ conflicts: 1 });
    await run([[product(variation('a', [special()]))]], productr);
    expect(productr.writes).toEqual([put()]);
    expect(productr.reads.filter((path) => path.startsWith('price-lists/'))).toHaveLength(2);
  });

  it('refused by Productr is reported and holds nothing up', async () => {
    const { done, says, reads } = await run([[product(variation('a', [special()]))]], productrWith({ refusesSale: true }));
    expect(says('refused a special price')).toEqual({ variant: 'a', list: 'sale', reason: 'amount' });
    expect(done.refused).toBe(1);
    expect(reads).toHaveLength(2);
  });
});

describe('stock', () => {
  it('that moved during the import is sent again, and acknowledges nothing while it keeps moving', async () => {
    const sold = [product(variation('a', [], [stock('shop', 0)]), variation('b', [], [stock('shop', 0)]))];
    let moves = 1;
    const refuses = (row: Row) => (row.external_id === 'a' && (moves -= 1) >= 0 ? { problem: 'changed', column: 'stock:shop' } : undefined);
    const productr = productrWith({ refuses });
    const { done } = await run([sold], productr, {});
    expect(productr.imports).toHaveLength(2);
    expect(productr.imports[1]).toEqual(productr.imports[0]);
    expect(done).toMatchObject({ refused: 0, valuesLeftOut: 0 });

    moves = Infinity;
    await expect(run([sold], productr, {})).rejects.toThrow('changed the same record');
  });

  it('Productr failed on is sent again, and left out alone when it keeps failing', async () => {
    const sold = [product(variation('a', [], [stock('shop', 0)]), variation('b', [], [stock('shop', 0)]))];
    let failures = 1;
    const refuses = (row: Row) => (row.external_id === 'a' && (failures -= 1) >= 0 ? { problem: 'error', column: null } : undefined);
    const productr = productrWith({ refuses });
    expect((await run([sold], productr, {})).done).toMatchObject({ refused: 0 });
    expect(productr.imports).toHaveLength(2);
    failures = Infinity;
    expect((await run([sold], productr, {})).done).toMatchObject({ refused: 1 });
  });

  it('keeps warehouses apart whose keys only resemble each other', async () => {
    const productr = productrWith({ sources: ['L1-1', 'L11', 'main-a', 'MAIN_A', 'brickfox-7'] });
    const stocks = [stock('L1-1', 5), stock('l1_1', 90), stock('L11', 9), stock('Main A', 80), stock('7', 3)];
    const { says } = await run([[product(variation('a', [], stocks))]], productr, {});
    expect(productr.imports[0]).toEqual([
      { variant_id: 'v-a', external_id: 'a', 'stock:L1-1': '5', 'stock:L11': '9', 'stock:brickfox-7': '3' },
    ]);
    expect(says('no stock source with the key')).toEqual({ count: 2, names: 'l1_1, Main A' });
  });

  it('goes to the source with the key of its warehouse, and a warehouse without one is named', async () => {
    const productr = productrWith();
    const stocks = [stock('LAGER_1', 12), stock('shop', 0), stock('outlet', 3), stock('倉庫', 4)];
    const { says } = await run([[product(variation('a', [], stocks))]], productr, {});
    expect(productr.imports[0]).toEqual([{ variant_id: 'v-a', external_id: 'a', 'stock:lager-1': '12', 'stock:shop': '0' }]);
    expect(says('no stock source with the key')).toEqual({ count: 2, names: 'outlet, 倉庫' });
  });

  it('is added up in the one source of the settings', async () => {
    const productr = productrWith();
    const stocks = [stock('lager-1', 12), stock('outlet', 3), stock('empty')];
    const { done } = await run([[product(variation('a', [], stocks))]], productr, { productrStockSource: 'default' });
    expect(productr.imports[0]).toEqual([{ variant_id: 'v-a', external_id: 'a', 'stock:default': '15' }]);
    expect(done.valuesLeftOut).toBe(1);
  });

  it('that never runs out is told of', async () => {
    const endless = stock('shop', 0, { neverOutOfStock: true });
    const { says } = await run([[product(variation('a', [], [endless]))]], productrWith(), {});
    expect(says('never lets run out')).toEqual({ count: 1 });
  });
});

describe('a run', () => {
  const EVERY = '/api/saleschannel/price-stock/sync?acknowledge=1&limit=100';
  const page = [product(variation('a', [price(5)]))];

  it('reads the changes alone once all were read, and everything when asked to', async () => {
    const productr = productrWith();
    expect((await run([page], productr)).reads).toEqual([EVERY, `${EVERY}&cursor=1`]);
    expect(productr.names).toEqual([]);
    expect((await run([page], productr, LISTED, true)).reads[0]).toBe(`${EVERY}&fullExport=true`);
    expect(productr.names).toEqual([TREE_NAME.pricesMissing, TREE_NAME.pricesReading, TREE_NAME.done]);
  });

  it('reads everything while variants are new, and names the tree after how far it is', async () => {
    const productr = productrWith({ tree: TREE_NAME.pricesMissing });
    const { reads } = await run([page, page], productr);
    expect(reads).toEqual([`${EVERY}&fullExport=true`, `${EVERY}&cursor=1`, `${EVERY}&cursor=2`]);
    expect(productr.names).toEqual([TREE_NAME.pricesReading, TREE_NAME.done]);
  });

  it('that breaks off is gone on with, or begun again before its first page was acknowledged', async () => {
    for (const [givesUpAt, names] of [
      [1, []],
      [2, [TREE_NAME.pricesReading]],
    ] as const) {
      const productr = productrWith({ tree: TREE_NAME.pricesMissing, givesUpAt });
      await expect(run([page, page], productr)).rejects.toThrow('gave up an import');
      expect(productr.names).toEqual(names);
    }
    const productr = productrWith({ tree: TREE_NAME.pricesReading });
    expect((await run([page], productr)).reads[0]).toBe(EVERY);
    expect(productr.names).toEqual([TREE_NAME.done]);
  });

  it('of a channel without prices is through at once', async () => {
    const productr = productrWith({ tree: TREE_NAME.pricesMissing });
    await run([], productr);
    expect(productr.names).toEqual([TREE_NAME.pricesReading, TREE_NAME.done]);
  });

  it('goes to its end before another begins for variants that became new meanwhile', async () => {
    const again = productrWith({ tree: TREE_NAME.pricesAgain });
    expect((await run([page], again)).reads[0]).toBe(EVERY);
    expect(again.names).toEqual([TREE_NAME.pricesMissing]);

    // Asked for while the first page, which passed the variant over, is imported.
    const onImport = (rename: (to: string) => void) => rename(TREE_NAME.pricesMissing);
    const first = productrWith({ tree: TREE_NAME.pricesMissing, onImport });
    await run([page], first);
    expect(first.names).toEqual([TREE_NAME.pricesAgain, TREE_NAME.pricesMissing]);

    // Asked for in the very moment the read ends.
    const last = productrWith({ tree: TREE_NAME.pricesReading, outrun: 1 });
    await run([page], last);
    expect(last.names).toEqual([TREE_NAME.pricesMissing]);
  });

  it('reads nothing of brickfox before the first products are there, or while there is no place for anything', async () => {
    for (const tree of [null, TREE_NAME.categoriesMissing, TREE_NAME.productsMissing]) {
      expect((await run([page], productrWith({ tree }))).reads).toEqual([]);
    }
    expect((await run([page], productrWith({ sources: ['default'] }), {})).reads).toEqual([]);
  });

  it('reads everything once on Sunday', () => {
    const at = (time: string) => isWeeklyPriceExport(new Date(time));
    expect([at('2027-01-03T04:00:10Z'), at('2027-01-03T04:05:00Z'), at('2027-01-04T04:00:10Z')]).toEqual([true, false, false]);
  });
});
