import { describe, expect, it } from 'vitest';
import { readFamily } from './familyModel';
import { csvOf, filesOf } from './importFile';
import { isGtin } from './productRows';
import { isWeeklyProductExport, type MapProduct, syncProducts } from './syncProducts';
import { createBrickfoxClient } from '../brickfox/client';
import { categoryKeyOf } from '../categories/categoryKey';
import { TREE_NAME } from '../categories/treeName';
import { createProductrClient } from '../productr/client';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
type Row = Record<string, string>;

/** A file of an import read back by its header. */
function rowsIn(csv: string): Row[] {
  const lines: string[][] = [[]];
  for (const [, quoted, plain, end] of csv.matchAll(/(?:"((?:[^"]|"")*)"|([^,\n]*))(,|\n|$)/g)) {
    lines.at(-1)!.push(quoted?.replaceAll('""', '"') ?? plain ?? '');
    if (end === '\n') lines.push([]);
    if (end === '') break;
  }
  const [header, ...rows] = lines;
  return rows.map((cells) =>
    Object.fromEntries(header!.map((column, at) => [column, cells[at]!] as const).filter(([, cell]) => cell !== ''))
  );
}

const inGerman = (texts: object) => ({ elements: [{ ...texts, language: { shortIsoCode: 'DE' } }] });
const variation = (id: string, more: object = {}) => ({ externalId: id, itemNumber: `SKU-${id}`, status: true, ...more });
const product = (id: string, more: object = {}) => ({
  externalId: id,
  status: true,
  descriptions: inGerman({ name: `Produkt ${id}` }),
  variations: { elements: [variation(`${id}-1`)] },
  ...more,
});
const colour = (value: string) => ({ options: { elements: [{ name: 'Color', value }] } });

function brickfoxWith(...pages: object[][]) {
  const reads: string[] = [];
  const fetcher = (async (url: string | URL | Request) => {
    const { pathname, search, searchParams } = new URL(String(url));
    if (pathname === '/api/login_check') return json(200, { token: 'jwt' });
    reads.push(`${pathname}${search}`);
    const page = Number(searchParams.get('cursor') ?? 0);
    return json(200, { elements: pages[page] ?? [], nextCursor: String(page + 1), hasMore: page + 1 < pages.length });
  }) as typeof fetch;
  return { reads, client: createBrickfoxClient({ email: 'connector@example.test', password: 'x' }, { fetcher }) };
}

const attribute = (key: string, type = 'text', more: object = {}) => ({
  key,
  type,
  perLanguage: false,
  multiple: false,
  unit: null,
  ...more,
});
const ATTRIBUTES = [
  attribute('name', 'text', { perLanguage: true }),
  attribute('description', 'richText', { perLanguage: true }),
  attribute('brand'),
  attribute('weight', 'numberWithUnit', { unit: 'kg' }),
  attribute('washable', 'boolean'),
  attribute('material', 'select', { multiple: true }),
  attribute('color', 'select'),
  attribute('sku'),
];

interface Held {
  id: string;
  code: string | null;
  enabled?: boolean;
  variants: { id: string; sku: string | null; gtin?: string; externalId?: string }[];
}
/** Productr as far as the sync asks it: what it holds, and the imports it was sent. */
function productrWith({
  held = [],
  tree = TREE_NAME.done,
  busy = 0,
  failures = [],
  status = 'done',
  ignored = [],
}: {
  held?: Held[];
  tree?: string | null;
  busy?: number;
  failures?: object[];
  status?: string;
  ignored?: string[];
} = {}) {
  const imports: Row[][] = [];
  const writes: { path: string; body: unknown }[] = [];
  const starts: { mapping: unknown; expected: number }[] = [];
  let busyLeft = busy;
  const variants = held.flatMap((one) => one.variants);
  const fetcher = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(String(url));
    const path = pathname.split('/v1/api/')[1]!;
    const [list, id, action] = path.split('/');
    const body = () => JSON.parse(String(init.body)) as Record<string, unknown>;
    if (init.method === 'PUT') {
      writes.push({ path, body: body() });
      return json(200, { id, revision: 2 });
    }
    switch (list) {
      case 'categories':
        if (searchParams.has('treeId'))
          return json(200, {
            categories: [
              { id: 'c1', key: categoryKeyOf('7') },
              { id: 'c2', key: categoryKeyOf('8') },
            ],
          });
        return json(200, { trees: tree === null ? [] : [{ id: 'tree', key: 'brickfox', label: { en: tree }, revision: 1 }] });
      case 'file-columns':
        return json(200, { priceLists: [], sources: [], locales: ['de', 'en'] });
      case 'families':
        if (id === undefined)
          return searchParams.has('after') ?
              json(200, { families: [{ id: 'f1', key: 'default' }] })
            : json(200, { families: [], next: 'n' });
        return json(200, { attributes: ATTRIBUTES, variants: [{ key: 'byColor', levels: [{ axes: ['color'], attributes: ['weight'] }] }] });
      case 'external-ids': {
        const ids = body().ids as string[];
        return json(200, {
          found: variants
            .filter(({ externalId }) => externalId && ids.includes(externalId))
            .map((one) => ({ externalId: one.externalId, recordId: one.id })),
          missing: [],
        });
      }
      case 'stock':
        return json(200, {
          items: searchParams
            .get('skus')!
            .split(',')
            .map((sku) => ({ sku, known: variants.some((one) => one.sku === sku) })),
        });
      case 'products': {
        if (id !== 'search')
          return json(200, {
            variants: { items: held.find((one) => one.id === id)!.variants.map((one) => ({ gtin: null, revision: 5, ...one })) },
          });
        const { search, after } = body() as { search: string; after?: string };
        const found = held.filter((one) => one.code?.includes(search) || one.variants.some(({ sku }) => sku?.includes(search)));
        // One a page, so that a code found on a later page is read on to.
        const at = Number(after ?? 0);
        const products = found.slice(at, at + 1).map((one) => ({ id: one.id, modelCode: one.code, enabled: one.enabled ?? true }));
        return json(200, { products, ...(at + 1 < found.length && { next: String(at + 1) }) });
      }
      case 'imports': {
        if (action === 'start') {
          if (busyLeft > 0) {
            busyLeft -= 1;
            return json(400, { error: 'refused', field: 'runId: busy' });
          }
          starts.push(body() as { mapping: unknown; expected: number });
          return json(200, { id });
        }
        const rows = rowsIn(String(init.body));
        imports.push(rows);
        const header = String(init.body).split('\n')[0]!.split(',');
        const suggested = header.map((column) => ({ column, target: { kind: ignored.includes(column) ? 'ignore' : 'x' } }));
        return json(201, { id: `run-${imports.length}`, total: rows.length, file: { header, suggested } });
      }
      default:
        return json(200, {
          status,
          created: imports.at(-1)!.length - failures.length,
          changed: 0,
          unchanged: 0,
          failed: failures.length,
          failures,
        });
    }
  }) as typeof fetch;
  return { imports, writes, starts, client: createProductrClient('prt_x', { fetcher }) };
}

function logger() {
  const lines: { message: string; fields?: Record<string, unknown> }[] = [];
  const add = (message: string, fields?: Record<string, unknown>) => {
    lines.push({ message, fields });
  };
  return { lines, info: add, warn: add, error: add, debug: add };
}

type Options = { fullExport?: boolean; mapProduct?: MapProduct; familyVariant?: string };
async function run(
  brickfox: ReturnType<typeof brickfoxWith>,
  productr: ReturnType<typeof productrWith>,
  { fullExport = false, mapProduct, familyVariant }: Options = {}
) {
  const log = logger();
  const family = await readFamily(productr.client, 'default', familyVariant);
  const done = await syncProducts(brickfox.client, productr.client, log as never, { family, fullExport, mapProduct, pollMs: 0 });
  return { done, log: log.lines, says: (text: string) => log.lines.find(({ message }) => message.includes(text))?.fields };
}

describe('a product new to Productr', () => {
  it('is made in the family of the settings with the values its attributes have a key for', async () => {
    const productr = productrWith();
    const record = product('1', {
      groups: { elements: [{ externalId: '8' }, { externalId: '7', main: true }, { externalId: 'unknown' }] },
      descriptions: inGerman({ name: 'Hemd &amp; Hose', description: '<p>Gut, "sehr" gut</p>' }),
      manufacturer: { name: 'Acme' },
      attributes: {
        elements: [
          { code: 'washable', values: { elements: [{ value: 'Ja' }] } },
          { code: 'Material', values: { elements: [{ value: 'Wolle' }, { value: 'Seide' }] } },
          { code: 'laserfarbe', values: { elements: [{ value: 'rot' }] } },
        ],
      },
      variations: { elements: [variation('1-1', { ean: '4006381333931', weight: { value: '1,5', unit: { code: 'g' } } })] },
    });
    const { done, says } = await run(brickfoxWith([record]), productr);

    expect(productr.imports).toEqual([
      [
        {
          external_id: '1-1',
          sku: 'SKU-1-1',
          gtin: '4006381333931',
          product_code: 'brickfox-1',
          family: 'default',
          enabled: 'true',
          categories: `${categoryKeyOf('7')}|${categoryKeyOf('8')}`,
          'name.de': 'Hemd & Hose',
          'description.de': '<p>Gut, "sehr" gut</p>',
          brand: 'Acme',
          weight: '1.5 g',
          washable: 'true',
          material: 'Wolle|Seide',
        },
      ],
    ]);
    expect(productr.starts[0]!.expected).toBe(1);
    expect(done).toMatchObject({ created: 1, unknownCategories: 1, valuesLeftOut: 0 });
    expect(says('no attribute with the key')).toEqual({ count: 1, keys: 'laserfarbe' });
  });

  it('leaves out a value that does not fit its attribute, and a wrong EAN, and keeps the rest', async () => {
    const productr = productrWith();
    const record = product('1', { variations: { elements: [variation('1-1', { ean: '4006381333930', weight: { value: 'heavy' } })] } });
    const { done, says } = await run(brickfoxWith([record]), productr);
    expect(productr.imports[0]![0]).toMatchObject({ sku: 'SKU-1-1', 'name.de': 'Produkt 1' });
    expect(productr.imports[0]![0]).not.toHaveProperty('gtin');
    expect(says('do not fit')).toEqual({ product: '1', attributes: 'ean, weight' });
    expect(done.valuesLeftOut).toBe(2);
  });

  it('takes the family variant for several variants, with the values each differs in on its own row', async () => {
    const productr = productrWith();
    const variations = [
      variation('a', { ...colour('rot'), weight: { value: 1, unit: 'kg' } }),
      variation('b', { ...colour('blau'), weight: { value: 2, unit: 'kg' } }),
      variation('c', { ...colour('grau'), status: false }),
    ];
    await run(brickfoxWith([product('1', { variations: { elements: variations } })]), productr, { familyVariant: 'byColor' });
    const [first, second, ...more] = productr.imports[0]!;
    expect(more).toEqual([]);
    expect(first).toMatchObject({ family_variant: 'byColor', color: 'rot', weight: '1 kg', 'name.de': 'Produkt 1' });
    expect(second).toMatchObject({ family_variant: 'byColor', color: 'blau', weight: '2 kg' });
    expect(second).not.toHaveProperty('name.de');
  });

  it('is a plain product when it has one variant without the axes', async () => {
    const productr = productrWith();
    await run(brickfoxWith([product('1')]), productr, { familyVariant: 'byColor' });
    expect(productr.imports[0]![0]).not.toHaveProperty('family_variant');
  });

  it('gets a value of its variants only where they agree', async () => {
    const productr = productrWith();
    const both = (color: string) => ({
      ...colour(color),
      manufacturerItemNumber: 'x',
      attributes: { elements: [{ code: 'washable', values: { elements: [{ value: true }] } }] },
    });
    await run(
      brickfoxWith([product('1', { variations: { elements: [variation('a', both('rot')), variation('b', both('blau'))] } })]),
      productr
    );
    expect(productr.imports[0]![0]).toHaveProperty('washable', 'true');
    expect(productr.imports[0]![0]).not.toHaveProperty('color');
  });
});

describe('a product Productr holds', () => {
  const linked = (sku = 'SKU-1-1'): Held => ({ id: 'p1', code: 'brickfox-1', variants: [{ id: 'v1', sku, externalId: '1-1' }] });

  it('goes by the link alone, so a family or code changed there stays', async () => {
    const productr = productrWith({ held: [linked()] });
    await run(brickfoxWith([product('1', { status: false })]), productr);
    expect(productr.imports).toEqual([[{ external_id: '1-1', enabled: 'false', 'name.de': 'Produkt 1' }]]);
    expect(productr.writes).toEqual([]);
  });

  it('is taken over by its SKU when it was there before', async () => {
    const productr = productrWith({ held: [{ id: 'p9', code: 'own', variants: [{ id: 'v9', sku: 'SKU-1-1' }] }] });
    await run(brickfoxWith([product('1')]), productr);
    expect(productr.imports).toEqual([[{ external_id: '1-1', sku: 'SKU-1-1', enabled: 'true', 'name.de': 'Produkt 1' }]]);
  });

  it('gets a new variant added to it, after the row that carries its own values', async () => {
    const productr = productrWith({ held: [linked()] });
    await run(brickfoxWith([product('1', { variations: { elements: [variation('1-2'), variation('1-1')] } })]), productr);
    expect(productr.imports[0]).toEqual([
      { external_id: '1-1', enabled: 'true', 'name.de': 'Produkt 1' },
      { external_id: '1-2', sku: 'SKU-1-2', product_id: 'p1', enabled: 'true' },
    ]);
  });

  it('gets a changed SKU and EAN corrected', async () => {
    const productr = productrWith({ held: [linked('OLD')] });
    await run(brickfoxWith([product('1', { variations: { elements: [variation('1-1', { ean: '4006381333931' })] } })]), productr);
    expect(productr.writes).toEqual([{ path: 'variants/v1', body: { sku: 'SKU-1-1', gtin: '4006381333931', revision: 5 } }]);
  });

  it('gets no second product for a new variant when it cannot be found', async () => {
    const productr = productrWith({ held: [{ ...linked('OLD'), code: 'renamed' }] });
    const { says } = await run(brickfoxWith([product('1', { variations: { elements: [variation('1-1'), variation('1-2')] } })]), productr);
    expect(productr.imports[0]!.map((row) => row.external_id)).toEqual(['1-1']);
    expect(says('new variant was left out')).toEqual({ product: '1' });
  });
});

describe('what is gone from brickfox', () => {
  it('switches a deleted product off, found by its whole code', async () => {
    const held = [
      { id: 'p12', code: 'brickfox-12', variants: [] },
      { id: 'p1', code: 'brickfox-1', variants: [] },
    ];
    const productr = productrWith({ held });
    const { done } = await run(brickfoxWith([{ externalId: '1', deleted: true }]), productr);
    expect(productr.writes).toEqual([{ path: 'products/p1/enabled', body: { enabled: false } }]);
    expect(done.switchedOff).toBe(1);
  });

  it('reports a deleted product the app did not make, and a deleted variant', async () => {
    const productr = productrWith({
      held: [
        {
          id: 'p9',
          code: 'own',
          variants: [
            { id: 'v1', sku: 'SKU-1-1', externalId: '1-1' },
            { id: 'v2', sku: 'x', externalId: '1-2' },
          ],
        },
      ],
    });
    const gone = product('1', { variations: { elements: [variation('1-1'), variation('1-2', { deleted: true })] } });
    const { done, says } = await run(brickfoxWith([gone, { externalId: '5', deleted: true }]), productr);
    expect(says('not made by this app')).toEqual({ product: '5' });
    expect(says('variant deleted')).toEqual({ variant: '1-2' });
    expect(done.deletedVariants).toBe(1);
    expect(productr.imports[0]).toHaveLength(1);
  });
});

describe("the project's own mapping", () => {
  it('changes the rows before they are sent', async () => {
    const productr = productrWith();
    await run(brickfoxWith([product('1')]), productr, {
      mapProduct: ({ rows }) => {
        rows[0]!.family = 'shoes';
      },
    });
    expect(productr.imports[0]![0]!.family).toBe('shoes');
  });

  it('costs only the product it fails for, which is not switched off', async () => {
    const productr = productrWith({ held: [{ id: 'p1', code: 'brickfox-1', variants: [] }] });
    const mapProduct: MapProduct = ({ product: record }) => {
      if ((record as { externalId: string }).externalId === '1') throw new Error('no family');
    };
    const { says } = await run(brickfoxWith([product('1'), product('2')]), productr, { mapProduct });
    expect(productr.imports[0]!.map((row) => row.external_id)).toEqual(['2-1']);
    expect(says('own mapping failed')).toEqual({ product: '1', reason: 'no family' });
    expect(productr.writes).toEqual([]);
  });
});

describe('a run', () => {
  const EVERY = '/api/saleschannel/products/sync?acknowledge=1&limit=100';

  it('waits for the categories and reads nothing of brickfox before', async () => {
    for (const tree of [null, TREE_NAME.categoriesMissing]) {
      const brickfox = brickfoxWith([product('1')]);
      await run(brickfox, productrWith({ tree }));
      expect(brickfox.reads).toEqual([]);
    }
  });

  it('asks for everything the first time, and marks it once a page is acknowledged', async () => {
    const brickfox = brickfoxWith([product('1')], [product('2')]);
    const productr = productrWith({ tree: TREE_NAME.productsMissing });
    await run(brickfox, productr);
    expect(brickfox.reads).toEqual([`${EVERY}&fullExport=true`, `${EVERY}&cursor=1`, `${EVERY}&cursor=2`]);
    expect(productr.writes).toEqual([{ path: 'categories/tree', body: { label: { en: 'brickfox', de: 'brickfox' }, revision: 1 } }]);
  });

  it('acknowledges no page whose import Productr gave up, and leaves the first import open', async () => {
    const brickfox = brickfoxWith([product('1')]);
    const productr = productrWith({ tree: TREE_NAME.productsMissing, status: 'failed' });
    await expect(run(brickfox, productr)).rejects.toThrow('gave up an import');
    expect(brickfox.reads).toHaveLength(1);
    expect(productr.writes).toEqual([]);
  });

  it('waits while Productr is busy with other imports', async () => {
    const productr = productrWith({ busy: 2 });
    const { done } = await run(brickfoxWith([product('1')]), productr);
    expect(productr.starts).toHaveLength(1);
    expect(done.created).toBe(1);
  });

  it('names the variant of a refused row and the columns Productr does not know', async () => {
    const productr = productrWith({ failures: [{ row: 3, problem: 'identifiersDisagree', column: 'sku' }], ignored: ['brand'] });
    const { done, says } = await run(brickfoxWith([product('1', { manufacturer: { name: 'Acme' } }), product('2')]), productr);
    expect(says('refused a variant')).toEqual({ variant: '2-1', problem: 'identifiersDisagree', column: 'sku' });
    expect(says('no place for')).toEqual({ columns: 'brand' });
    expect(done.refused).toBe(1);
  });

  it('says which family or family variant is missing in Productr', async () => {
    await expect(readFamily(productrWith().client, 'shoes')).rejects.toThrow('no family with the key shoes');
    await expect(readFamily(productrWith().client, 'default', 'bySize')).rejects.toThrow('no family variant with the key bySize');
  });

  it('reads everything once on Sunday', () => {
    expect(isWeeklyProductExport(new Date('2026-12-27T03:03:00Z'))).toBe(true);
    expect(isWeeklyProductExport(new Date('2026-12-27T03:18:00Z'))).toBe(false);
    expect(isWeeklyProductExport(new Date('2026-12-28T03:03:00Z'))).toBe(false);
  });
});

describe('the file', () => {
  it('quotes what needs it and drops what would have the whole file refused', () => {
    expect(csvOf([{ a: 'x,"y"\nz', b: `1\u0000\uD83D` }, { c: '=1' }])).toBe('a,b,c\n"x,""y""\nz",1  ,\n,,=1');
  });

  it('is split between products, never inside one', () => {
    const big = Array.from({ length: 12_000 }, () => ({ a: '1' }));
    expect(filesOf([big, big, [{ a: '2' }]]).map((rows) => rows.length)).toEqual([12_000, 12_001]);
  });

  it('knows a right check digit', () => {
    expect(['4006381333931', '96385074', '036000291452'].map(isGtin)).toEqual([true, true, true]);
    expect(['4006381333932', '123', ''].map(isGtin)).toEqual([false, false, false]);
  });
});
