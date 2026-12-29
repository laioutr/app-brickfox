import { describe, expect, it } from 'vitest';
import { readFamily } from './familyModel';
import { csvOf, filesOf } from './importFile';
import { isGtin } from './productRows';
import { isWeeklyProductExport, type MapProduct, syncProducts } from './syncProducts';
import { json, logger, pagesOfBrickfox, type Row, rowsIn } from '../../../../test/fakes';
import { BrickfoxTimeout } from '../brickfox/brickfoxTimeout';
import { createBrickfoxClient } from '../brickfox/client';
import { categoryKeyOf } from '../categories/categoryKey';
import { TREE_NAME } from '../categories/treeName';
import { createProductrClient } from '../productr/client';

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
  const { reads, fetcher } = pagesOfBrickfox(...pages);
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
const FAMILIES: Record<string, { key: string; attributes: object[]; attributesMore?: boolean; variants: object[] }> = {
  f1: { key: 'default', attributes: ATTRIBUTES, variants: [{ key: 'byColor', levels: [{ axes: ['color'], attributes: ['weight'] }] }] },
  f3: { key: 'large', attributes: [], attributesMore: true, variants: [] },
  f2: { key: 'shoes', attributes: [attribute('name', 'text', { perLanguage: true })], variants: [] },
};
const measured = (measurement: number, name: string) => ({ measurement, unit: { descriptions: inGerman({ name }) } });

interface Held {
  id: string;
  code: string | null;
  enabled?: boolean;
  family?: string;
  variants: { id: string; sku: string | null; gtin?: string; externalId?: string }[];
}
/** Productr as far as the sync asks it: what it holds, and the imports it was sent. */
function productrWith({
  held = [],
  tree = TREE_NAME.done,
  busy = 0,
  full = 0,
  refuses = () => undefined,
  unreadable = () => false,
  unreadableAs = 'tooManyColumns',
  status = 'done',
  ignored = [],
}: {
  held?: Held[];
  tree?: string | null;
  busy?: number;
  /** Uploads answered as busy. */
  full?: number;
  /** Productr's refusal of one row. */
  refuses?: (row: Row) => { problem: string; column: string | null } | undefined;
  /** A file it does not read at all. */
  unreadable?: (rows: Row[]) => boolean;
  unreadableAs?: string;
  status?: string;
  ignored?: string[];
} = {}) {
  const imports: Row[][] = [];
  const writes: { path: string; body: unknown }[] = [];
  const starts: { mapping: unknown; expected: number }[] = [];
  const addresses: string[] = [];
  let busyLeft = busy;
  let fullLeft = full;
  const variants = held.flatMap((one) => one.variants);
  const fetcher = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(String(url));
    addresses.push(String(url));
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
        if (id !== undefined) return json(200, FAMILIES[id]);
        // The second family is on a second page.
        return searchParams.has('after') ?
            json(200, {
              families: [
                { id: 'f2', key: 'shoes' },
                { id: 'f3', key: 'large' },
              ],
            })
          : json(200, { families: [{ id: 'f1', key: 'default' }], next: 'n' });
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
        if (id !== 'search') {
          const one = held.find((product) => product.id === id)!;
          const all = one.variants.map((variant) => ({ gtin: null, revision: 5, ...variant }));
          if (action === 'variants') return json(200, { variants: all.filter(({ sku }) => sku?.includes(searchParams.get('search')!)) });
          return json(200, {
            product: { family: { id: one.family ?? 'f1' } },
            variants: { items: all.slice(0, 20), more: all.length > 20 },
          });
        }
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
        if (fullLeft > 0) {
          fullLeft -= 1;
          return json(400, { error: 'refused', problems: [{ path: '', problem: 'busy' }] });
        }
        if (unreadable(rows)) return json(400, { error: 'refused', problems: [{ path: '', problem: unreadableAs }] });
        imports.push(rows);
        const header = String(init.body).split('\n')[0]!.split(',');
        const suggested = header.map((column) => ({ column, target: { kind: ignored.includes(column) ? 'ignore' : 'x' } }));
        return json(201, { id: `run-${imports.length}`, total: rows.length, file: { header, suggested } });
      }
      default: {
        const rows = imports.at(-1)!;
        const failures = rows.flatMap((row, at) => {
          const refusal = refuses(row);
          return refusal ? [{ row: at + 2, ...refusal }] : [];
        });
        return json(200, {
          status,
          created: rows.length - failures.length,
          changed: 0,
          failed: failures.length,
          failures: failures.slice(0, 20),
        });
      }
    }
  }) as typeof fetch;
  return { imports, writes, starts, addresses, client: createProductrClient('prt_x', { fetcher }) };
}

type Options = { fullExport?: boolean; isRetry?: boolean; mapProduct?: MapProduct; familyVariant?: string };
async function run(
  brickfox: ReturnType<typeof brickfoxWith>,
  productr: ReturnType<typeof productrWith>,
  { fullExport = false, isRetry, mapProduct, familyVariant }: Options = {}
) {
  const log = logger();
  const family = await readFamily(productr.client, 'default', familyVariant);
  const done = await syncProducts(brickfox.client, productr.client, log as never, { family, fullExport, isRetry, mapProduct, pollMs: 0 });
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
      variations: { elements: [variation('1-1', { ean: '4006381333931', weight: measured(1.5, 'Gramm') })] },
    });
    const { done, says } = await run(brickfoxWith([record]), productr);

    expect(productr.imports).toEqual([
      [
        {
          external_id: '1-1',
          sku: 'SKU-1-1',
          gtin: '4006381333931',
          product_code: 'brickfox-1-product',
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
    const record = product('1', { variations: { elements: [variation('1-1', { ean: '4006381333930', weight: measured(1, 'Stück') })] } });
    const { done, says } = await run(brickfoxWith([record]), productr);
    expect(productr.imports[0]![0]).toMatchObject({ sku: 'SKU-1-1', 'name.de': 'Produkt 1' });
    expect(productr.imports[0]![0]).not.toHaveProperty('gtin');
    expect(says('do not fit')).toEqual({ product: '1', attributes: 'weight, ean' });
    expect(done.valuesLeftOut).toBe(2);
  });

  it('takes the family variant for several variants, with the values each differs in on its own row', async () => {
    const productr = productrWith();
    const variations = [
      variation('a', { ...colour('rot'), weight: measured(1, 'Kilogramm') }),
      variation('b', { ...colour('blau'), weight: measured(2, 'kg') }),
      variation('c', { ...colour('grau'), status: false }),
    ];
    await run(brickfoxWith([product('1', { variations: { elements: variations } })]), productr, { familyVariant: 'byColor' });
    const [first, second, ...more] = productr.imports[0]!;
    expect(more).toEqual([]);
    expect(first).toMatchObject({ family_variant: 'byColor', color: 'rot', weight: '1 kg', 'name.de': 'Produkt 1' });
    expect(second).toMatchObject({ family_variant: 'byColor', color: 'blau', weight: '2 kg' });
    // On every row, so that one refused does not leave the product without a name.
    expect(second).toHaveProperty(['name.de'], 'Produkt 1');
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
  const linked = (sku = 'SKU-1-1'): Held => ({ id: 'p1', code: 'brickfox-1-product', variants: [{ id: 'v1', sku, externalId: '1-1' }] });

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
      { external_id: '1-2', sku: 'SKU-1-2', product_id: 'p1', enabled: 'true', 'name.de': 'Produkt 1' },
    ]);
  });

  it('gets a changed SKU and EAN corrected', async () => {
    const productr = productrWith({ held: [linked('OLD')] });
    await run(brickfoxWith([product('1', { variations: { elements: [variation('1-1', { ean: '4006381333931' })] } })]), productr);
    expect(productr.writes).toEqual([{ path: 'variants/v1', body: { sku: 'SKU-1-1', gtin: '4006381333931', revision: 5 } }]);
  });

  it('gets a new variant into its own product though another holds the SKU brickfox gave it', async () => {
    const held = [
      { id: 'p2', code: 'other', variants: [{ id: 'v2', sku: 'SKU-1-1' }] },
      { id: 'p1', code: 'taken over', variants: [{ id: 'v1', sku: 'OLD', externalId: '1-1' }] },
    ];
    const productr = productrWith({ held });
    await run(brickfoxWith([product('1', { variations: { elements: [variation('1-1'), variation('1-2')] } })]), productr);
    expect(productr.imports[0]!.map((row) => row.product_id)).toEqual([undefined]);
  });

  it('is found by another of its variants when the first does not tell', async () => {
    const held = [
      { id: 'p2', code: 'other', variants: [{ id: 'v2', sku: 'SKU-1-1' }] },
      {
        id: 'p1',
        code: 'own',
        variants: [
          { id: 'v1', sku: 'OLD', externalId: '1-1' },
          { id: 'v3', sku: 'SKU-1-3', externalId: '1-3' },
        ],
      },
    ];
    const productr = productrWith({ held });
    const elements = [variation('1-1'), variation('1-3'), variation('1-2')];
    await run(brickfoxWith([product('1', { variations: { elements } })]), productr);
    expect(productr.imports[0]!.find((row) => row.external_id === '1-2')).toMatchObject({ product_id: 'p1' });
  });

  it('gets no second product for a new variant when it cannot be found', async () => {
    const productr = productrWith({ held: [{ ...linked('OLD'), code: 'renamed' }] });
    const { says } = await run(brickfoxWith([product('1', { variations: { elements: [variation('1-1'), variation('1-2')] } })]), productr);
    expect(productr.imports[0]!.map((row) => row.external_id)).toEqual(['1-1']);
    expect(says('new variant was left out')).toEqual({ product: '1' });
  });
});

describe('what Productr refuses', () => {
  const linked = (id: string, more: Partial<Held> = {}): Held => ({
    id: `p${id}`,
    code: `brickfox-${id}-product`,
    variants: [{ id: `v${id}`, sku: `SKU-${id}-1`, externalId: `${id}-1` }],
    ...more,
  });

  it('costs one value and not the variant, nor its switching off', async () => {
    const refuses = (row: Row) => (row.brand ? { problem: 'pattern', column: 'brand' } : undefined);
    const productr = productrWith({ held: [linked('1')], refuses });
    const { done, says } = await run(brickfoxWith([product('1', { status: false, manufacturer: { name: 'Acme' } })]), productr);
    expect(productr.imports.at(-1)).toEqual([{ external_id: '1-1', enabled: 'false', 'name.de': 'Produkt 1' }]);
    expect(says('did not take a value')).toEqual({ product: '1', column: 'brand', problem: 'pattern' });
    expect(done).toMatchObject({ refused: 0, valuesLeftOut: 1 });
  });

  it('sends an axis changed in brickfox once and then without it', async () => {
    const refuses = (row: Row) => (row.color ? { problem: 'axisChanged', column: 'color' } : undefined);
    const productr = productrWith({ held: [linked('1')], refuses });
    await run(brickfoxWith([product('1', { variations: { elements: [variation('1-1', colour('neu'))] } })]), productr, {
      familyVariant: 'byColor',
    });
    expect(productr.imports.at(-1)).toEqual([{ external_id: '1-1', enabled: 'true', 'name.de': 'Produkt 1' }]);
  });

  it('leaves a product of another family every value its family has', async () => {
    // Productr names one attribute at a time.
    const refuses = (row: Row) => {
      const column = ['brand', 'weight'].find((name) => row[name]);
      return column ? { problem: 'unknownAttribute', column } : undefined;
    };
    const record = product('1', {
      manufacturer: { name: 'Acme' },
      variations: { elements: [variation('1-1', { weight: measured(1, 'kg') })] },
    });
    const held = productrWith({ held: [linked('1', { family: 'f2' })], refuses });
    await run(brickfoxWith([record]), held);
    expect(held.imports).toHaveLength(2);
    expect(held.imports[1]).toEqual([{ external_id: '1-1', enabled: 'true', 'name.de': 'Produkt 1' }]);

    const made = productrWith({ refuses });
    const mapProduct: MapProduct = ({ rows }) => {
      rows[0]!.family = 'shoes';
    };
    await run(brickfoxWith([record]), made, { mapProduct });
    expect(made.imports).toHaveLength(2);
    expect(made.imports[1]![0]).toMatchObject({ family: 'shoes', 'name.de': 'Produkt 1' });
  });

  it('is found out for all of a page though Productr names 20 of them', async () => {
    const refuses = (row: Row) => (row.brand ? { problem: 'pattern', column: 'brand' } : undefined);
    const productr = productrWith({ refuses });
    const page = Array.from({ length: 45 }, (_, at) => product(String(at), { manufacturer: { name: 'Acme' } }));
    const { done } = await run(brickfoxWith(page), productr);
    expect(done).toMatchObject({ refused: 0, valuesLeftOut: 45 });
    expect(productr.imports.at(-1)!.every((row) => !row.brand)).toBe(true);
  });

  it('is reported once and sent no more when nothing can be left out', async () => {
    const refuses = (row: Row) => (row.external_id === '1-1' ? { problem: 'axisMissing', column: null } : undefined);
    const productr = productrWith({ refuses });
    const { done } = await run(brickfoxWith([product('1'), product('2')]), productr);
    expect(productr.imports).toHaveLength(1);
    expect(done).toMatchObject({ created: 1, refused: 1 });
  });

  it('leaves a refused variant behind when another of the product is mended', async () => {
    const refuses = (row: Row) => {
      if (row.external_id === '1-1') return { problem: 'axisMissing', column: null };
      return row.brand ? { problem: 'pattern', column: 'brand' } : undefined;
    };
    const productr = productrWith({ refuses });
    const elements = [variation('1-1'), variation('1-2')];
    const { done } = await run(brickfoxWith([product('1', { manufacturer: { name: 'Acme' }, variations: { elements } })]), productr);
    expect(productr.imports[1]!.map((row) => row.external_id)).toEqual(['1-2']);
    expect(done.refused).toBe(1);
  });

  it('is left out one by one for a family Productr does not hand out whole', async () => {
    const refuses = (row: Row) => {
      const column = ['brand', 'weight'].find((name) => row[name]);
      return column ? { problem: 'unknownAttribute', column } : undefined;
    };
    const productr = productrWith({ held: [linked('1', { family: 'f3' })], refuses });
    const elements = [variation('1-1', { weight: measured(1, 'kg') })];
    await run(brickfoxWith([product('1', { manufacturer: { name: 'Acme' }, variations: { elements } })]), productr);
    expect(productr.imports.at(-1)).toEqual([{ external_id: '1-1', enabled: 'true', 'name.de': 'Produkt 1' }]);
  });

  it('costs a new variant only its EAN when another variant has it', async () => {
    const refuses = (row: Row) => (row.gtin ? { problem: 'identifiersDisagree', column: 'sku' } : undefined);
    const productr = productrWith({ refuses });
    const elements = [variation('1-1', { ean: '4006381333931' })];
    const { done } = await run(brickfoxWith([product('1', { variations: { elements } })]), productr);
    expect(productr.imports.at(-1)![0]).toMatchObject({ sku: 'SKU-1-1', product_code: 'brickfox-1-product' });
    expect(done).toMatchObject({ refused: 0, valuesLeftOut: 1 });
  });

  it('takes a page of another family in few rounds, with the price a mapping wrote', async () => {
    const held = Array.from({ length: 90 }, (_, at) => linked(`${at}`, { family: 'f2' }));
    const productr = productrWith({ held, refuses: (row) => (row.brand ? { problem: 'unknownAttribute', column: 'brand' } : undefined) });
    const mapProduct: MapProduct = ({ rows }) => {
      Object.assign(rows[0]!, { 'price:retail': '19.99', 'slug.de': 'x' });
    };
    const page = held.map((_, at) => product(String(at), { manufacturer: { name: 'Acme' } }));
    const { done } = await run(brickfoxWith(page), productr, { mapProduct });
    expect(productr.imports).toHaveLength(2);
    expect(productr.imports[1]).toHaveLength(90);
    expect(productr.imports[1]![0]).toMatchObject({ 'price:retail': '19.99', 'slug.de': 'x' });
    expect(done.refused).toBe(0);
  });

  it('costs an axis only the variant it was changed for', async () => {
    let isFirst = true;
    const refuses = (row: Row) => {
      if (row.external_id === '1-1' && row.color) return { problem: 'axisChanged', column: 'color' };
      if (row.external_id !== '1-2' || !isFirst) return undefined;
      isFirst = false;
      return { problem: 'max', column: 'weight' };
    };
    const productr = productrWith({ held: [linked('1')], refuses });
    const elements = [variation('1-1', colour('rot')), variation('1-2', { ...colour('rot'), weight: measured(9, 'kg') })];
    await run(brickfoxWith([product('1', { variations: { elements } })]), productr, { familyVariant: 'byColor' });
    expect(productr.imports.at(-1)!.map(({ color, weight }) => [color, weight])).toEqual([
      [undefined, undefined],
      ['rot', undefined],
    ]);
  });

  it('ends the run without acknowledging when it is not about the file', async () => {
    const productr = productrWith({ unreadable: () => true, unreadableAs: 'missing' });
    const brickfox = brickfoxWith([product('1'), product('2')]);
    await expect(run(brickfox, productr)).rejects.toThrow('missing');
    expect(brickfox.reads).toHaveLength(1);
  });

  it('is one product when a file is not read at all', async () => {
    const productr = productrWith({ unreadable: (rows) => rows.some((row) => row.external_id === '2-1') });
    const brickfox = brickfoxWith([product('1'), product('2'), product('3')]);
    const { done, says } = await run(brickfox, productr);
    expect(productr.imports.flat().map((row) => row.external_id)).toEqual(['1-1', '3-1']);
    expect(says('did not read the rows')).toEqual({ product: '2', reason: 'tooManyColumns' });
    expect(done.refused).toBe(1);
    expect(brickfox.reads).toHaveLength(2);
  });
});

describe('codes Productr could not be asked for', () => {
  it('leave out the variant or the SKU, and never stop the page', async () => {
    const productr = productrWith();
    const elements = [variation(' '), variation('x'.repeat(201)), variation('ok', { itemNumber: 'S'.repeat(201) })];
    const { done, says } = await run(brickfoxWith([product('1', { variations: { elements } }), { status: true }]), productr);
    expect(says('do not fit')).toEqual({ product: '1', attributes: 'sku' });
    expect(productr.imports).toHaveLength(1);
    expect(productr.imports[0]!.map(({ external_id: id, sku }) => [id, sku])).toEqual([['ok', undefined]]);
    expect(done.withoutId).toBe(3);
  });

  it('are asked for in addresses that stay short', async () => {
    const productr = productrWith();
    const elements = Array.from({ length: 40 }, (_, at) => variation(String(at), { itemNumber: `${at}${'ü'.repeat(150)}` }));
    await run(brickfoxWith([product('1', { variations: { elements } })]), productr);
    expect(Math.max(...productr.addresses.map((address) => address.length))).toBeLessThan(5000);
  });
});

describe('what is gone from brickfox', () => {
  it('switches a deleted product off, found by its whole code', async () => {
    const held = [
      { id: 'p12', code: 'x-brickfox-1-product', variants: [] },
      { id: 'p1', code: 'brickfox-1-product', variants: [] },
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
    expect(says('not found by its code')).toEqual({ product: '5' });
    expect(says('variant deleted')).toEqual({ variant: '1-2' });
    expect(done.deletedVariants).toBe(1);
    expect(productr.imports[0]).toHaveLength(1);
  });
});

describe("the project's own mapping", () => {
  it('leaves out a product it wrote something else than text for', async () => {
    const productr = productrWith();
    const mapProduct: MapProduct = ({ rows }) => {
      if (rows[0]!.external_id === '1-1') Object.assign(rows[0]!, { brand: null });
    };
    const { says } = await run(brickfoxWith([product('1'), product('2')]), productr, { mapProduct });
    expect(productr.imports[0]!.map((row) => row.external_id)).toEqual(['2-1']);
    expect(says('own mapping failed')).toEqual({ product: '1', reason: 'it wrote a cell that is no text' });
  });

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
    const productr = productrWith({ held: [{ id: 'p1', code: 'brickfox-1-product', variants: [] }] });
    const mapProduct: MapProduct = ({ product: record }) => {
      if ((record as { externalId: string }).externalId === '1') throw new Error('no family');
    };
    const { says } = await run(brickfoxWith([product('1'), product('2')]), productr, { mapProduct });
    expect(productr.imports[0]!.map((row) => row.external_id)).toEqual(['2-1']);
    expect(says('own mapping failed')).toEqual({ product: '1', reason: 'no family' });
    expect(productr.writes.filter(({ path }) => path.startsWith('products/'))).toEqual([]);
  });
});

describe('a run', () => {
  it('asks for a smaller page when brickfox takes too long for one', async () => {
    const { client, reads } = brickfoxWith([product('1')]);
    const asked: (string | undefined)[] = [];
    const slow = {
      ...client,
      get: async (list: string, query: Record<string, string> = {}) => {
        asked.push(query.limit);
        if (query.limit === '100') throw new BrickfoxTimeout('too long');
        return client.get(list, query);
      },
    };
    const productr = productrWith();
    await run({ client: slow, reads }, productr);
    expect(asked).toEqual(['100', '25', '25']);
    expect(productr.imports).toHaveLength(1);
  });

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
    expect(productr.writes).toEqual([
      { path: 'categories/tree', body: { label: { en: TREE_NAME.pricesMissing, de: TREE_NAME.pricesMissing }, revision: 1 } },
    ]);
  });

  it('has the prices read again for a variant new to Productr, and not for one it knows', async () => {
    const label = { en: TREE_NAME.pricesMissing, de: TREE_NAME.pricesMissing };
    const asked = { path: 'categories/tree', body: { label, revision: 1 } };
    for (const tree of [TREE_NAME.done, TREE_NAME.pricesMissing]) {
      const productr = productrWith({ tree });
      await run(brickfoxWith([product('1')]), productr);
      expect(productr.writes).toEqual([asked]);
    }
    const reading = productrWith({ tree: TREE_NAME.pricesReading });
    await run(brickfoxWith([product('1')]), reading);
    expect(reading.writes).toMatchObject([{ body: { label: { en: TREE_NAME.pricesAgain } } }]);

    // The import breaks off after it linked the variant of another product.
    const broken = productrWith({ refuses: (row) => (row.external_id === '2-1' ? { problem: 'changed', column: 'brand' } : undefined) });
    await expect(run(brickfoxWith([product('1'), product('2')]), broken)).rejects.toThrow('changed the same record');
    expect(broken.writes).toEqual([asked]);

    const refused = productrWith({ refuses: () => ({ problem: 'identifiersDisagree', column: 'sku' }) });
    await run(brickfoxWith([product('1')]), refused);
    expect(refused.writes).toEqual([]);

    const held = [{ id: 'p1', code: 'brickfox-1-product', variants: [{ id: 'v1', sku: 'SKU-1-1', externalId: '1-1' }] }];
    const known = productrWith({ held });
    await run(brickfoxWith([product('1')]), known);
    expect(known.writes).toEqual([]);
    // The attempt before may have linked them and broken off.
    await run(brickfoxWith([product('1')]), known, { isRetry: true });
    expect(known.writes).toEqual([asked]);
  });

  it('acknowledges no page whose import Productr gave up, and leaves the first import open', async () => {
    const brickfox = brickfoxWith([product('1')]);
    const productr = productrWith({ tree: TREE_NAME.productsMissing, status: 'failed' });
    await expect(run(brickfox, productr)).rejects.toThrow('gave up an import');
    expect(brickfox.reads).toHaveLength(1);
    expect(productr.writes).toEqual([]);
  });

  it('waits while Productr is busy with other imports', async () => {
    const productr = productrWith({ busy: 2, full: 2 });
    const { done } = await run(brickfoxWith([product('1')]), productr);
    expect(productr.starts).toHaveLength(1);
    expect(done.created).toBe(1);
  });

  it('names the variant of a refused row and the columns Productr does not know', async () => {
    const productr = productrWith({
      refuses: (row) => (row.external_id === '2-1' ? { problem: 'identifiersDisagree', column: 'sku' } : undefined),
      ignored: ['brand'],
    });
    const { done, says } = await run(brickfoxWith([product('1', { manufacturer: { name: 'Acme' } }), product('2')]), productr);
    expect(says('refused a variant')).toEqual({ variant: '2-1', problem: 'identifiersDisagree', column: 'sku' });
    expect(says('no place for')).toEqual({ columns: 'brand' });
    expect(done.refused).toBe(1);
    expect(productr.imports).toHaveLength(1);
  });

  it('says which family or family variant is missing in Productr', async () => {
    await expect(readFamily(productrWith().client, 'hats')).rejects.toThrow('no family with the key hats');
    await expect(readFamily(productrWith().client, 'large')).rejects.toThrow('more attributes than Productr hands out');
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
    expect(csvOf([{ a: 'x,"y"\nz', b: `1\u0000\uD83D` }, { c: "'=1" }])).toBe(`a,b,c\n"x,""y""\nz",1  ,\n,,''=1`);
  });

  it('is split between products, never inside one', () => {
    const of = (rows: number, columns = 1) => ({
      rows: Array.from({ length: rows }, () => Object.fromEntries(Array.from({ length: columns }, (_, at) => [`${rows}-${at}`, '1']))),
    });
    const sizes = (...products: { rows: Row[] }[]) => filesOf(products).map((file) => file.length);
    expect(sizes(of(3000), of(3000), of(1))).toEqual([1, 2]);
    expect(sizes(of(1, 300), of(2, 300))).toEqual([1, 1]);
    expect(sizes({ rows: [{ a: 'ü'.repeat(2_000_000) }] }, { rows: [{ a: 'x'.repeat(2_000_000) }] })).toEqual([1, 1]);
  });

  it('knows a right check digit', () => {
    expect(['4006381333931', '96385074', '036000291452'].map(isGtin)).toEqual([true, true, true]);
    expect(['4006381333932', '123', ''].map(isGtin)).toEqual([false, false, false]);
  });
});
