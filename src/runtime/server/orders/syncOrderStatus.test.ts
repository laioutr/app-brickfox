import { describe, expect, it } from 'vitest';
import { syncOrderStatus } from './syncOrderStatus';
import { json, logger } from '../../../../test/fakes';
import { createBrickfoxClient } from '../brickfox/client';
import { createCheckoutrClient } from '../checkoutr/client';

const lineIn = (lineId: string, quantity = 2, over: object = {}) => ({ lineId, quantity, fulfilled: 0, cancelled: 0, ...over });
const orderIn = (over: object = {}) => ({
  orderId: 'o-1',
  number: '1001',
  lines: [lineIn('l-a'), lineIn('l-b')],
  reports: [],
  returns: [],
  acknowledgement: { reference: '1001' },
  ...over,
});
const position = (at: string, over: object = {}) => ({ externalOrderPositionId: `o-1:${at}`, orderedQuantity: 2, ...over });
const parcel = (tracking: string, over: object = {}) => ({ carrier: 'DHL', shippingTrackingId: tracking, ...over });
const shipped = (units: number, ...elements: object[]) => ({ status: 'shipped', shippedQuantity: units, shipments: { elements } });
const status = (positions: object[], over: object = {}) => ({
  externalOrderId: '1001',
  status: 'in_progress',
  positionStatus: { elements: positions },
  ...over,
});

interface World {
  pages: object[][];
  order?: object | null;
  skipUnknown?: boolean;
  /** What Checkoutr answers a write with. */
  refuses?: { status: number; error: string; only?: string };
  reportFails?: boolean;
}

async function run({ pages, order = orderIn(), refuses, reportFails = false, skipUnknown }: World) {
  const reads: string[] = [];
  const reported: any[] = [];
  const writes: { action: string; body: any; key: string | null }[] = [];
  const brickfox = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const { pathname, search, searchParams } = new URL(String(url));
    if (pathname.endsWith('login_check')) return json(200, { token: 'jwt' });
    if (init.method === 'POST') {
      reported.push(...(JSON.parse(String(init.body)) as { elements: object[] }).elements);
      return json(reportFails ? 500 : 202, {});
    }
    reads.push(search);
    const page = Number(searchParams.get('cursor') ?? 0);
    return json(200, { elements: pages[page] ?? [], nextCursor: String(page + 1), hasMore: page + 1 < pages.length });
  }) as typeof fetch;
  const checkoutr = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const action = String(url).split('/orders/')[1]!.split('/')[1];
    const isFirst = String(url).includes('/orders/o-1');
    if (!action)
      return order === null ? json(404, { error: 'not found' }) : json(200, { order: isFirst ? order : { ...order, number: '1002' } });
    if (refuses && (refuses.only ?? action) === action) return json(refuses.status, { error: refuses.error });
    writes.push({ action, body: JSON.parse(String(init.body)), key: new Headers(init.headers).get('idempotency-key') });
    return json(200, {});
  }) as typeof fetch;
  const log = logger();
  const done = await syncOrderStatus(
    createBrickfoxClient({ email: 'a@example.test', password: 'x' }, { fetcher: brickfox }),
    createCheckoutrClient('cka_x', { fetcher: checkoutr }),
    log,
    { skipUnknown }
  ).catch((error: unknown) => error as Error);
  const bodies = () => writes.map(({ action, body }) => ({ [action]: body }));
  return { done, reads, reported, writes, bodies, log };
}

describe('what brickfox shipped', () => {
  it('is reported with its carrier and tracking, and the page acknowledged by the next read', async () => {
    const page = [status([position('1', shipped(2, parcel('T1'))), position('2', { shippedQuantity: 0 })])];
    const { done, reads, bodies, reported, writes } = await run({ pages: [page] });
    expect(reads).toEqual(['?limit=100', '?limit=100&cursor=1']);
    expect(bodies()).toEqual([{ fulfilments: { lines: [{ lineId: 'l-a', quantity: 2 }], carrier: 'DHL', tracking: ['T1'] } }]);
    expect(writes[0]!.key).toMatch(/^[\w:-]{8,100}$/);
    expect(done).toMatchObject({ orders: 1, fulfilments: 1 });
    expect(reported).toEqual([
      { type: 'info', action: 'orderStatusExport', externalEntityId: '1001', message: 'Taken over into Checkoutr' },
    ]);
  });

  it('is only what Checkoutr does not hold yet', async () => {
    const order = orderIn({
      lines: [lineIn('l-a', 3, { fulfilled: 1 }), lineIn('l-b', 2, { fulfilled: 2 })],
      reports: [{ kind: 'fulfilment', tracking: ['T1'] }],
    });
    const parcels = [parcel('T1', { shippedQuantity: 1 }), parcel('T2', { shippedQuantity: 2 })];
    const page = [status([position('1', shipped(3, ...parcels)), position('2', shipped(2, parcel('T1')))])];
    const { bodies } = await run({ pages: [page], order });
    expect(bodies()).toEqual([{ fulfilments: { lines: [{ lineId: 'l-a', quantity: 2 }], carrier: 'DHL', tracking: ['T2'] } }]);
  });

  it('goes parcel by parcel where brickfox says what is in each', async () => {
    const page = [
      status([
        position('1', shipped(2, parcel('T1', { shippedQuantity: 1 }), parcel('T2', { carrier: 'UPS', shippedQuantity: 1 }))),
        position('2', shipped(2, parcel('T2', { carrier: 'UPS', shippedQuantity: 1 }))),
      ]),
    ];
    const { bodies, writes } = await run({ pages: [page] });
    expect(bodies()).toEqual([
      { fulfilments: { lines: [{ lineId: 'l-a', quantity: 1 }], carrier: 'DHL', tracking: ['T1'] } },
      {
        fulfilments: {
          lines: [
            { lineId: 'l-a', quantity: 1 },
            { lineId: 'l-b', quantity: 1 },
          ],
          carrier: 'UPS',
          tracking: ['T2'],
        },
      },
      // brickfox shipped it without naming a parcel.
      { fulfilments: { lines: [{ lineId: 'l-b', quantity: 1 }] } },
    ]);
    expect(new Set(writes.map(({ key }) => key)).size).toBe(3);
  });

  it('is one report with every number where parcels stand on every line, and no carrier where there are two', async () => {
    const parcels = [parcel('T1'), parcel('T2', { carrier: 'UPS' })];
    const page = [status([position('1', shipped(2, ...parcels)), position('2', shipped(2, ...parcels))])];
    const { bodies } = await run({ pages: [page] });
    const lines = ['l-a', 'l-b'].map((lineId) => ({ lineId, quantity: 2 }));
    expect(bodies()).toEqual([{ fulfilments: { lines, tracking: ['T1', 'T2'] } }]);
  });

  it('of a line sent as two positions is added up', async () => {
    const page = [status([position('1', { shippedQuantity: 1 }), position('1:2', { shippedQuantity: 1 })])];
    expect((await run({ pages: [page] })).bodies()).toEqual([{ fulfilments: { lines: [{ lineId: 'l-a', quantity: 2 }] } }]);
  });

  it('follows the status where brickfox names no quantity', async () => {
    const page = [status([position('1', { status: 'shipped' }), position('2')])];
    expect((await run({ pages: [page] })).bodies()).toEqual([{ fulfilments: { lines: [{ lineId: 'l-a', quantity: 2 }] } }]);
    const whole = [status([position('1')], { status: 'shipped' })];
    expect((await run({ pages: [whole] })).bodies()).toHaveLength(1);
  });

  it('beyond what Checkoutr has left is told, and the rest reported', async () => {
    const order = orderIn({ lines: [lineIn('l-a', 2, { cancelled: 1 })] });
    const { bodies, reported } = await run({ pages: [[status([position('1', shipped(2))])]], order });
    expect(bodies()).toEqual([{ fulfilments: { lines: [{ lineId: 'l-a', quantity: 1 }] } }]);
    expect(reported[0]).toMatchObject({ type: 'warning', message: expect.stringContaining('more of a line') });
  });

  it('is never more than Checkoutr has left, parcel by parcel either', async () => {
    const order = orderIn({ lines: [lineIn('l-a', 3, { cancelled: 1 })] });
    const parcels = [parcel('T1', { shippedQuantity: 1 }), parcel('T2', { shippedQuantity: 2 })];
    const { bodies } = await run({ pages: [[status([position('1', shipped(3, ...parcels))])]], order });
    expect(bodies().map((body) => body.fulfilments.lines[0].quantity)).toEqual([1, 1]);
  });

  it('with a number that came later is told of', async () => {
    const order = orderIn({ lines: [lineIn('l-a', 2, { fulfilled: 2 })] });
    const { bodies, log } = await run({ pages: [[status([position('1', shipped(2, parcel('T9')))])]], order });
    expect(bodies()).toEqual([]);
    expect(log.lines[0]!.message).toContain('tracking number did not reach');
  });
});

describe('a report', () => {
  const keysOf = async (order: object, over: object) =>
    (await run({ pages: [[status([position('1', over)])]], order })).writes.map(({ key }) => key);

  it('has a key of its own whenever something was reported or withdrawn before it', async () => {
    const [first] = await keysOf(orderIn(), { shippedQuantity: 1 });
    const [again] = await keysOf(orderIn(), { shippedQuantity: 1 });
    const [second] = await keysOf(orderIn({ lines: [lineIn('l-a', 2, { fulfilled: 1 })] }), { shippedQuantity: 2 });
    expect(again).toBe(first);
    expect(second).not.toBe(first);

    const all = [lineIn('l-a', 2, { fulfilled: 2 })];
    const record = { state: 'received', withdrawnAt: null as string | null, lines: [{ lineId: 'l-a', quantity: 1 }] };
    const keys = [
      ...(await keysOf(orderIn({ lines: all }), { returnedQuantity: 1 })),
      ...(await keysOf(orderIn({ lines: all, returns: [record] }), { returnedQuantity: 2 })),
      ...(await keysOf(orderIn({ lines: all, returns: [{ ...record, withdrawnAt: 'x' }] }), { returnedQuantity: 1 })),
    ];
    expect(new Set(keys).size).toBe(3);
  });

  it('of two parcels that look the same is made twice', async () => {
    const parcels = [parcel('', { carrier: '', shippedQuantity: 1 }), parcel('9'.repeat(129), { carrier: '', shippedQuantity: 1 })];
    const { writes, log } = await run({ pages: [[status([position('1', shipped(2, ...parcels))])]] });
    expect(writes.map(({ body }) => body)).toEqual([1, 1].map((quantity) => ({ lines: [{ lineId: 'l-a', quantity }] })));
    expect(new Set(writes.map(({ key }) => key)).size).toBe(2);
    expect(log.lines).toEqual([expect.objectContaining({ message: expect.stringContaining('is too long') })]);
  });

  it('names at most ten numbers, and the rest is told of', async () => {
    const parcels = Array.from({ length: 11 }, (_, at) => parcel(`T${at}`));
    const { bodies, log } = await run({ pages: [[status([position('1', shipped(2, ...parcels))])]] });
    expect(bodies()[0]!.fulfilments.tracking).toHaveLength(10);
    expect(log.lines).toHaveLength(1);
  });

  it('gives the units left to the parcel with a number', async () => {
    const parcels = [parcel('', { shippedQuantity: 1 }), parcel('T2', { shippedQuantity: 1 })];
    const order = orderIn({ lines: [lineIn('l-a', 2, { fulfilled: 1 })] });
    const { bodies } = await run({ pages: [[status([position('1', shipped(2, ...parcels))])]], order });
    expect(bodies()).toEqual([{ fulfilments: { lines: [{ lineId: 'l-a', quantity: 1 }], carrier: 'DHL', tracking: ['T2'] } }]);
  });

  it('that is refused does not keep the return back', async () => {
    const refuses = { status: 409, error: 'order state', only: 'fulfilments' };
    const { bodies, done, reported } = await run({ pages: [[status([position('1', { returnedQuantity: 2 })])]], refuses });
    expect(bodies()).toEqual([{ returns: { lines: [{ lineId: 'l-a', quantity: 2 }], state: 'received' } }]);
    expect(done).toMatchObject({ refused: 1, returns: 1, fulfilments: 0 });
    expect(reported[0]).toMatchObject({ type: 'warning' });
  });
});

describe('a status', () => {
  it('without quantities says for the whole line only what it can', async () => {
    const rest = await run({ pages: [[status([position('1', { status: 'shipped', cancelledQuantity: 1 })])]] });
    expect(rest.bodies()).toEqual([{ fulfilments: { lines: [{ lineId: 'l-a', quantity: 1 }] } }]);
    for (const vague of ['partlyshipped', 'partlyreturned', 'fulfilled']) {
      const { writes, reported } = await run({ pages: [[status([position('1', { status: vague })])]] });
      expect(writes).toEqual([]);
      expect(reported[0]).toMatchObject({ type: 'warning', message: expect.stringContaining('without its quantities') });
    }
  });

  it('that lacks just the quantity it speaks of is told of, and what it names is taken', async () => {
    for (const [over, writes] of [
      [{ status: 'partlyreturned', shippedQuantity: 2 }, 1],
      [{ status: 'partlyshipped', cancelledQuantity: 1 }, 0],
      [{ status: 'shipped', orderedQuantity: undefined }, 0],
    ] as const) {
      const told = await run({ pages: [[status([position('1', over)])]] });
      expect(told.reported[0].message).toContain('without its quantities');
      expect(told.writes).toHaveLength(writes);
    }
    for (const over of [
      { status: 'partlyshipped', returnedQuantity: 1 },
      { status: 'shipped', cancelledQuantity: 2 },
    ]) {
      const { reported } = await run({
        pages: [[status([position('1', over)])]],
        order: orderIn({ lines: [lineIn('l-a', 2, { cancelled: 0 })] }),
      });
      expect(reported[0].message).not.toContain('without its quantities');
    }
  });

  it('"partly" of the order is about the line that moved', async () => {
    const page = [status([position('1', { shippedQuantity: 1 }), position('2')], { status: 'partlyshipped' })];
    expect((await run({ pages: [page] })).reported[0]).toMatchObject({ type: 'info' });
    const none = [status([position('1'), position('2')], { status: 'partlyshipped' })];
    expect((await run({ pages: [none] })).reported[0]).toMatchObject({ type: 'warning' });
  });

  it('of a line the order does not have is told of', async () => {
    const { reported } = await run({ pages: [[status([position('9', shipped(1))])]] });
    expect(reported[0]).toMatchObject({ type: 'warning' });
  });
});

describe('what came back', () => {
  it('is recorded less what was recorded before, and shipped with it where nobody said so', async () => {
    const received = { state: 'received', withdrawnAt: null, lines: [{ lineId: 'l-b', quantity: 1 }] };
    const order = orderIn({
      lines: [lineIn('l-a'), lineIn('l-b', 2, { fulfilled: 2 })],
      returns: [received, { ...received, withdrawnAt: 'x' }, { ...received, state: 'announced' }],
    });
    const page = [status([position('1', { returnedQuantity: 1 }), position('2', { shippedQuantity: 2, returnedQuantity: 2 })])];
    const { bodies, done } = await run({ pages: [page], order });
    expect(bodies()).toEqual([
      { fulfilments: { lines: [{ lineId: 'l-a', quantity: 1 }] } },
      {
        returns: {
          lines: [
            { lineId: 'l-a', quantity: 1 },
            { lineId: 'l-b', quantity: 1 },
          ],
          state: 'received',
        },
      },
    ]);
    expect(done).toMatchObject({ returns: 1 });
  });
});

describe('a cancellation in brickfox', () => {
  it('is told of and writes nothing', async () => {
    const page = [status([position('1', { cancelledQuantity: 2 }), position('2', { status: 'cancelled' })])];
    const { done, writes, log, reported } = await run({ pages: [page] });
    expect(writes).toEqual([]);
    expect(done).toMatchObject({ cancelledInBrickfox: 1 });
    expect(log.lines[0]!.fields).toEqual({ order: '1001', units: '4' });
    expect(reported[0]).toMatchObject({ type: 'warning' });
  });

  it('is not told of once Checkoutr has it', async () => {
    const order = orderIn({ lines: [lineIn('l-a', 2, { cancelled: 2 })] });
    const { log } = await run({ pages: [[status([position('1', { cancelledQuantity: 2 })])]], order });
    expect(log.lines).toEqual([]);
  });
});

describe('a page', () => {
  const second = position('2', { ...shipped(1), externalOrderPositionId: 'o-2:2' });
  const two = [status([position('1', shipped(1))]), status([second], { externalOrderId: 'x', orderNumber: '1002' })];

  it('writes nothing for an order whose positions are of another one, as those of a copy are', async () => {
    const copied = position('1', { ...shipped(2, parcel('T9')), returnedQuantity: 1 });
    for (const number of [{ orderNumber: '2002' }, { externalOrderId: undefined }]) {
      const { done, writes, reported, reads, log } = await run({
        pages: [[status([copied], number)]],
        order: orderIn({ acknowledgement: null }),
      });
      expect(writes).toEqual([]);
      expect(done).toMatchObject({ otherNumber: 1, fulfilments: 0 });
      expect(log.lines[0]!.fields).toMatchObject({ positionsOf: '1001' });
      expect(reported.map(({ type, externalEntityId }) => [type, externalEntityId])).toEqual(
        number.orderNumber ? [['warning', '2002']] : []
      );
      expect(reads).toHaveLength(2);
    }
  });

  it('leaves out orders this app did not send', async () => {
    const foreign = status([{ externalOrderPositionId: 'ORD-7-1', shippedQuantity: 1 }]);
    const { done, writes, reported } = await run({ pages: [[foreign, status([])]] });
    expect(done).toMatchObject({ notOurs: 2, orders: 0 });
    expect([writes, reported]).toEqual([[], []]);
    const mixed = position('1', { externalOrderPositionId: 'o-2:2', shippedQuantity: 1 });
    const { bodies } = await run({ pages: [[status([position('1', shipped(1)), mixed])]] });
    expect(bodies()).toEqual([{ fulfilments: { lines: [{ lineId: 'l-a', quantity: 1 }] } }]);
  });

  it('goes on after an order Checkoutr refuses or does not know', async () => {
    const refused = await run({ pages: [two], refuses: { status: 409, error: 'order state' } });
    expect(refused.done).toMatchObject({ orders: 2, refused: 2 });
    expect(refused.reported.map(({ type, externalEntityId }) => [type, externalEntityId])).toEqual([
      ['warning', '1001'],
      ['warning', '1002'],
    ]);
  });

  it('is kept while Checkoutr knows none of its orders, until a person goes past it', async () => {
    const { done, reads, reported } = await run({ pages: [two], order: null });
    expect((done as Error).message).toContain('knows none of the orders');
    expect([reads.length, reported]).toEqual([1, []]);
    const unnumbered = await run({ pages: [[status([position('1', shipped(1))], { externalOrderId: undefined })]], order: null });
    expect(unnumbered.done).toBeInstanceOf(Error);
    const past = await run({ pages: [two], order: null, skipUnknown: true });
    expect(past.done).toMatchObject({ unknown: 2 });
    expect(past.reads).toHaveLength(2);
    expect(past.reported.map(({ type }) => type)).toEqual(['warning', 'warning']);
  });

  it('acknowledges an order whose acknowledgement was lost', async () => {
    const { bodies } = await run({ pages: [[status([position('1', shipped(1))])]], order: orderIn({ acknowledgement: null }) });
    expect(bodies()).toEqual([{ ack: { reference: '1001' } }, { fulfilments: { lines: [{ lineId: 'l-a', quantity: 1 }] } }]);
  });

  it('is not acknowledged when Checkoutr fails or another write came first', async () => {
    for (const refuses of [
      { status: 500, error: 'down' },
      { status: 409, error: 'order changed' },
    ]) {
      const { done, reads } = await run({ pages: [two], refuses });
      expect(done).toBeInstanceOf(Error);
      expect(reads).toHaveLength(1);
    }
  });

  it('is acknowledged even when brickfox does not take the word on it', async () => {
    const { done, reads, reported, log } = await run({ pages: [two], reportFails: true });
    // Once after the page and once more at the end of the run.
    expect(reported).toHaveLength(4);
    expect(log.lines.at(-1)!.fields).toMatchObject({ reports: 2 });
    expect(done).toMatchObject({ fulfilments: 2 });
    expect(reads).toHaveLength(2);
  });
});
