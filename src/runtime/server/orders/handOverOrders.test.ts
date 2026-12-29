import { describe, expect, it } from 'vitest';
import { handOverOrders, type MapOrder } from './handOverOrders';
import { startOfOrders } from './startOfOrders';
import type { Order, OrderLine } from '../checkoutr/client';
import { json, logger } from '../../../../test/fakes';
import { createBrickfoxClient } from '../brickfox/client';
import { createCheckoutrClient } from '../checkoutr/client';
import { createProductrClient } from '../productr/client';

const eur = (amount: number) => ({ amount, currency: 'EUR' });
const taxed = (amount: number, rateBasisPoints = 1900) => ({ rateBasisPoints, amount: eur(amount), regime: 'regular' });

const line = (id: string, over: Partial<OrderLine> = {}): OrderLine => ({
  lineId: `l-${id}`,
  productId: 'p1',
  variantId: `v-${id}`,
  sku: `SKU-${id}`,
  title: `Shoe ${id}`,
  quantity: 1,
  lineValue: eur(1000),
  taxes: [taxed(160)],
  fulfilled: 0,
  cancelled: 0,
  ...over,
});
const address = {
  country: 'DE',
  firstName: 'Ada',
  lastName: 'Example',
  address1: 'Street 1',
  address2: 'Yard',
  postalCode: '10115',
  city: 'Berlin',
};
const order = (number: string, over: Partial<Order> = {}): Order => ({
  orderId: `o-${number}`,
  number,
  placedAt: '2027-02-01T10:00:00Z',
  currency: 'EUR',
  market: { localeChain: ['de-DE', 'en'] },
  pricesIncludeTax: true,
  totals: { total: eur(1490) },
  lines: [line('a')],
  shipping: { groups: [{ method: { id: 'dhl', name: 'DHL Paket' }, cost: eur(490), taxes: [taxed(78)] }] },
  paymentMethod: { app: '@acme/pay', method: 'card' },
  email: 'ada@example.test',
  shippingAddress: address,
  billingAddress: { ...address, company: 'Example GmbH' },
  reports: [],
  ...over,
});

type Answer = { status?: number; body?: object };
const TAKEN: Answer = { body: { imported: 1, duplicates: 0, failed: 0, notCreated: 0, fileRejected: false } };

interface World {
  /** Pages of orders Checkoutr hands over. */
  pages: Order[][];
  /** What brickfox answers, order by order; the last one for all that follow. */
  answers?: Answer[];
  /** What an order has become once it is held. */
  become?: Record<string, Partial<Order>>;
  handledByHand?: string[];
  heldBack?: string[];
  ackRefused?: boolean;
  isCut?: boolean;
  mapOrder?: MapOrder;
}

async function run({
  pages,
  answers = [TAKEN],
  become = {},
  handledByHand,
  heldBack = [],
  ackRefused = false,
  isCut = false,
  mapOrder,
}: World) {
  const sent: any[] = [];
  /** Every write of both sides, in order. */
  const steps: string[] = [];
  let productReads = 0;
  const brickfox = (async (url: string | URL | Request, init: RequestInit = {}) => {
    if (String(url).endsWith('login_check')) return json(200, { token: 'jwt' });
    const { elements } = JSON.parse(String(init.body)) as { elements: any[] };
    sent.push(...elements);
    steps.push(`send ${elements[0].orderNumber}`);
    const { status = 200, body = {} } = (answers.length > 1 ? answers.shift() : answers[0])!;
    return json(status, body);
  }) as typeof fetch;
  const checkoutr = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(String(url));
    const [, id, action] = pathname.split('/process/')[1]!.split('/');
    if (id === undefined) {
      const page = Number(searchParams.get('cursor') ?? 0);
      return json(200, { orders: pages[page] ?? [], next: page + 1 < pages.length ? String(page + 1) : null });
    }
    if (!action) return json(200, { order: { ...pages.flat().find(({ orderId }) => orderId === id), ...become[id] } });
    const reference = action === 'ack' ? ` ${(JSON.parse(String(init.body)) as { reference: string }).reference}` : '';
    steps.push(`${action} ${id}${reference}`);
    if (action === 'handover' && heldBack.includes(id)) return json(409, { error: 'order state' });
    if (action === 'ack' && ackRefused) return json(409, { error: 'acknowledged with another reference' });
    return json(200, { held: true });
  }) as typeof fetch;
  const productr = (async (url: string | URL | Request) => {
    productReads += 1;
    const id = new URL(String(url)).pathname.split('/products/')[1]!;
    if (id === 'odd') return json(200, { identifiers: {} });
    if (id === 'down') return json(503, {});
    if (id !== 'p1') return json(404, {});
    const linked = (variant: string) => ({
      id: `v-${variant}`,
      externalIds: [
        { connector: 'erp', recordType: 'variant', externalId: 'other' },
        { connector: 'brickfox', recordType: 'variant', externalId: `BF-${variant}` },
      ],
    });
    return json(200, {
      identifiers: { modelCode: 'brickfox-77-product' },
      variants: { items: [linked('a'), linked('b'), { id: 'v-own', externalIds: [] }], more: isCut },
    });
  }) as typeof fetch;
  const log = logger();
  const clients = {
    brickfox: createBrickfoxClient({ email: 'a@example.test', password: 'x' }, { fetcher: brickfox }),
    checkoutr: createCheckoutrClient('cka_x', { fetcher: checkoutr }),
    productr: createProductrClient('prt_x', { fetcher: productr }),
  };
  const reasons = () => log.lines.map(({ fields }) => fields?.reason).filter(Boolean);
  const result = handOverOrders(clients, log, { from: new Date('2027-01-01T00:00:00Z'), handledByHand, mapOrder });
  const done = await result.catch((error: unknown) => error as Error);
  return { done, sent, steps, log, reasons, productReads: () => productReads };
}
const positions = (sent: any) => sent.positions.elements.map((one: any) => [one.orderedQuantity, one.productPriceGross, one.taxRate]);

describe('an order', () => {
  it('goes to brickfox with its articles, amounts and addresses, held before and acknowledged after', async () => {
    const { done, sent, steps, productReads } = await run({ pages: [[order('1001')], [order('1002')]] });
    expect(steps).toEqual(['handover o-1001', 'send 1001', 'ack o-1001 1001', 'handover o-1002', 'send 1002', 'ack o-1002 1002']);
    expect(done).toMatchObject({ handedOver: 2, notSent: 0 });
    expect(productReads()).toBe(1);
    expect(sent[0]).toEqual({
      orderNumber: '1001',
      externalId: '1001',
      orderDate: '2027-02-01T10:00:00Z',
      currency: { code: 'EUR' },
      language: { shortIsoCode: 'de' },
      paymentMethod: 'card',
      shippingMethod: { code: 'dhl', descriptions: { elements: [{ name: 'DHL Paket' }] } },
      customer: {
        email: 'ada@example.test',
        firstName: 'Ada',
        lastName: 'Example',
        guest: true,
        addresses: {
          elements: [
            {
              type: 'billing',
              firstName: 'Ada',
              lastName: 'Example',
              company: 'Example GmbH',
              street: 'Street 1',
              addition: 'Yard',
              zipCode: '10115',
              city: 'Berlin',
              country: { isoCode: 'DE' },
            },
            {
              type: 'shipping',
              firstName: 'Ada',
              lastName: 'Example',
              street: 'Street 1',
              addition: 'Yard',
              zipCode: '10115',
              city: 'Berlin',
              country: { isoCode: 'DE' },
            },
          ],
        },
      },
      positions: {
        elements: [
          {
            externalId: 'o-1001:1',
            orderPositionNumber: '1',
            externalProductId: '77',
            externalProductVariationId: 'BF-a',
            productName: 'Shoe a',
            orderedQuantity: 1,
            productPriceGross: 10,
            totalAmountGross: 10,
            taxRate: 19,
          },
        ],
      },
      totalProductPriceGross: 10,
      totalShippingCostGross: 4.9,
      totalAmountGross: 14.9,
    });
  });

  it('keeps its sum to the cent where a discount does not divide among the units', async () => {
    const three = line('a', { quantity: 3, lineValue: eur(1200), valueAfterDiscounts: eur(1000) });
    const { sent } = await run({ pages: [[order('1', { lines: [three] })]] });
    expect(positions(sent[0])).toEqual([
      [1, 3.34, 19],
      [2, 3.33, 19],
    ]);
    expect(sent[0].positions.elements.map((one: any) => one.externalId)).toEqual(['o-1:1', 'o-1:1:2']);
  });

  it('of a net market carries the prices with tax, and one under reverse charge what the buyer paid', async () => {
    const net = order('1', {
      pricesIncludeTax: false,
      lines: [line('a', { taxes: [taxed(190)] })],
      shipping: null,
      totals: { total: eur(1190) },
    });
    const free = { rateBasisPoints: 1900, amount: eur(0), regime: 'reverseCharge', relieved: eur(160) };
    const reverse = order('2', { lines: [line('a', { taxes: [free] })], shipping: null, totals: { total: eur(840) } });
    const { sent } = await run({ pages: [[net, reverse]] });
    expect(sent.map(positions)).toEqual([[[1, 11.9, 19]], [[1, 8.4, 0]]]);
  });

  it('carries what its shipping was charged after a discount', async () => {
    const shipping = { groups: [{ method: { id: 'dhl', name: 'DHL' }, cost: eur(490), charged: eur(0), taxes: [taxed(0)] }] };
    const { sent } = await run({ pages: [[order('1', { shipping, totals: { total: eur(1000) } })]] });
    expect(sent[0]).toMatchObject({ totalShippingCostGross: 0, totalAmountGross: 10 });
  });

  it('leaves out units cancelled before', async () => {
    const lines = [line('a', { quantity: 2, cancelled: 1 }), line('b', { cancelled: 1 })];
    const { sent } = await run({ pages: [[order('1', { lines, totals: { total: eur(2490) } })]] });
    expect(positions(sent[0])).toEqual([[1, 5, 19]]);
    expect(sent[0].totalAmountGross).toBe(9.9);
  });

  it('can be changed by the project, whose failure sends nothing and names no buyer', async () => {
    const mapOrder: MapOrder = ({ order: { number }, brickfoxOrder }) => {
      if (number === '2') throw new TypeError('ada@example.test');
      brickfoxOrder.paymentMethod = 'creditcard';
    };
    const { sent, log, reasons, steps } = await run({ pages: [[order('1'), order('2')]], mapOrder });
    // Never held, so its buyer can still cancel it.
    expect(steps).toEqual(['handover o-1', 'send 1', 'ack o-1 1']);
    expect(sent.map(({ paymentMethod }) => paymentMethod)).toEqual(['creditcard']);
    expect(reasons()).toEqual(["the project's own mapping failed: TypeError"]);
    expect(JSON.stringify(log.lines)).not.toContain('ada@');
  });

  it.each([
    ['is not from brickfox', { lines: [line('own')] }],
    ['does not hold the product', { lines: [line('a', { productId: 'gid://shop/1' })] }],
    ['a line does not say its tax', { lines: [line('a', { taxes: undefined })] }],
    ['several tax rates', { lines: [line('a', { taxes: [taxed(1), taxed(1, 700)] })] }],
    ['do not add up', { totals: { total: eur(1489) } }],
    ['its shipping does not say', { shipping: { groups: [{ method: { id: 'x', name: 'X' } }] } }],
    ['was erased', { email: undefined, personErased: { at: null } }],
    ['shipped already', { lines: [line('a', { quantity: 2, fulfilled: 1 })] }],
  ])('that would be booked wrongly is held back: %s', async (reason, over) => {
    const { done, steps, reasons } = await run({ pages: [[order('1', over), order('2')]] });
    expect(reasons()).toEqual([expect.stringContaining(reason)]);
    expect(steps).toEqual(['handover o-2', 'send 2', 'ack o-2 2']);
    expect(done).toMatchObject({ handedOver: 1, notSent: 1 });
  });

  it('goes as it is once held, not as it was when the page was read', async () => {
    const two = order('1', { lines: [line('a', { quantity: 2 })], totals: { total: eur(1490) } });
    const cancelled = await run({ pages: [[two]], become: { 'o-1': { lines: [line('a', { quantity: 2, cancelled: 1 })] } } });
    expect(positions(cancelled.sent[0])).toEqual([[1, 5, 19]]);

    const erased = await run({ pages: [[two]], become: { 'o-1': { email: undefined, personErased: {} } } });
    expect(erased.sent).toEqual([]);

    const shipped = await run({ pages: [[two]], become: { 'o-1': { lines: [line('a', { quantity: 2, fulfilled: 2 })] } } });
    expect(shipped.steps).toEqual(['handover o-1', 'ack o-1 shipped without brickfox']);
  });

  it('keeps the cent Checkoutr kept when units were cancelled', async () => {
    const { sent } = await run({ pages: [[order('1', { lines: [line('a', { quantity: 3, cancelled: 2 })] })]] });
    expect(positions(sent[0])).toEqual([[1, 3.34, 19]]);
  });

  it('says when Productr hands out no id because the product has many variants', async () => {
    const { reasons } = await run({ pages: [[order('1', { lines: [line('z')] })]], isCut: true });
    expect(reasons()).toEqual([expect.stringContaining('past the first 20 variants')]);
  });
});

describe('a hand-over', () => {
  it('sends nothing that was cancelled meanwhile', async () => {
    const { steps, reasons } = await run({ pages: [[order('1')]], heldBack: ['o-1'] });
    expect(steps).toEqual(['handover o-1']);
    expect(reasons()).toEqual(['it was cancelled or given back meanwhile']);
  });

  it('is done with orders from before the start and with those shipped without brickfox', async () => {
    const old = order('1', { placedAt: '2026-12-31T23:59:59Z' });
    const shipped = order('2', { lines: [line('a', { quantity: 2, fulfilled: 1, cancelled: 1 })] });
    const { done, steps } = await run({ pages: [[old, shipped]] });
    expect(steps).toEqual(['ack o-1 before brickfox', 'ack o-2 shipped without brickfox']);
    expect(done).toMatchObject({ beforeStart: 1, shippedElsewhere: 1, handedOver: 0 });
  });

  it('is done with orders a person took care of', async () => {
    const { done, steps } = await run({ pages: [[order('1'), order('2', { lines: [line('own')] })]], handledByHand: ['2'] });
    expect(steps).toEqual(['handover o-1', 'send 1', 'ack o-1 1', 'ack o-2 handled by hand']);
    expect(done).toMatchObject({ handledByHand: 1, notSent: 0 });
    const { log } = await run({ pages: [[order('1')]], handledByHand: ['1', '#1'] });
    expect(log.lines.map(({ fields }) => fields)).toEqual([{ orders: '#1' }]);
  });

  it('acknowledges what brickfox has, even as faulty, and nothing else', async () => {
    const answers = [
      { body: { imported: 0, duplicates: 1 } },
      { body: { imported: 0, failed: 1 } },
      { body: { imported: 0, notCreated: 1 } },
      { status: 422, body: { fileRejected: true } },
      { status: 413 },
      TAKEN,
    ];
    const { done, steps } = await run({ pages: [['1', '2', '3', '4', '5', '6'].map((number) => order(number))], answers });
    expect(steps.filter((step) => step.startsWith('ack'))).toEqual(['ack o-1 1', 'ack o-2 2', 'ack o-6 6']);
    expect(done).toMatchObject({ handedOver: 1, knownBefore: 1, faulty: 1, notSent: 3 });
  });

  it('goes on after an order brickfox fails on, and ends when it fails on one after the other', async () => {
    const orders = ['1', '2', '3', '4', '5', '6'].map((number) => order(number));
    const failing = { status: 500 };
    const once = await run({ pages: [orders], answers: [failing, failing, TAKEN, failing, TAKEN] });
    expect(once.done).toMatchObject({ handedOver: 3, notSent: 3 });

    // Three it always fails on do not keep the others back: the last one shows that brickfox is there.
    const head = await run({ pages: [orders], answers: [failing, failing, failing, TAKEN] });
    expect(head.steps.filter((step) => step.startsWith('ack'))).toEqual(['ack o-6 6', 'ack o-4 4', 'ack o-5 5']);
    expect((await run({ pages: [orders.slice(0, 3)], answers: [failing] })).done).toBeInstanceOf(Error);

    const down = await run({ pages: [orders], answers: [failing] });
    expect(down.done).toBeInstanceOf(Error);
    expect(down.steps.filter((step) => step.startsWith('send'))).toHaveLength(4);
    expect(down.steps.some((step) => step.startsWith('ack'))).toBe(false);
  });

  it.each([
    ['cannot take orders right now', { status: 409, body: { reason: 'not_possible' } }],
    ['Extras of the channel', { status: 409, body: { reason: 'blocked_by_extras' } }],
    ['no sales channel', { status: 422, body: { success: false } }],
    ['did not say', { body: {} }],
  ])('ends where no order can go through: %s', async (words, answer) => {
    const { done, steps } = await run({ pages: [[order('1'), order('2')]], answers: [answer] });
    expect((done as Error).message).toContain(words);
    expect(steps).toEqual(['handover o-1', 'send 1']);
  });

  it('goes on after an order that lacks a field or whose product cannot be read, and names no buyer', async () => {
    const broken = [
      order('1', { billingAddress: undefined }),
      order('2', { market: undefined }),
      order('3', { lines: undefined }),
      order('4', { lines: [line('a', { productId: 'odd' })] }),
    ];
    const { done, steps, reasons } = await run({ pages: [[...broken, order('5')]] });
    expect(done).toMatchObject({ handedOver: 1, notSent: 4 });
    expect(steps).toEqual(['handover o-5', 'send 5', 'ack o-5 5']);
    expect(reasons()).toEqual([
      ...Array.from({ length: 3 }, () => 'it or a product of it cannot be read: TypeError'),
      'it or a product of it cannot be read: ProductrUnreadable',
    ]);
    const down = await run({ pages: [[order('1', { lines: [line('a', { productId: 'down' })] }), order('2')]] });
    expect(down.done).toBeInstanceOf(Error);
    expect(down.steps).toEqual([]);
  });

  it('ends when the token may not read the buyer', async () => {
    const { done, steps } = await run({ pages: [[order('1', { email: undefined })]] });
    expect((done as Error).message).toContain('orders.pii:read');
    expect(steps).toEqual([]);
  });

  it('goes on when an acknowledgement is refused', async () => {
    const old = order('0', { placedAt: '2026-12-01T00:00:00Z' });
    const { done, reasons } = await run({ pages: [[old, order('1'), order('2')]], ackRefused: true });
    expect(done).toMatchObject({ handedOver: 2, notSent: 0 });
    expect(reasons()).toHaveLength(3);
  });
});

describe('startOfOrders', () => {
  it('reads a day or an hour of it, and nothing that is no date', () => {
    expect(startOfOrders(' 2027-01-15 ').toISOString()).toBe('2027-01-15T00:00:00.000Z');
    expect(startOfOrders('2027-01-15T08:00+01:00').toISOString()).toBe('2027-01-15T07:00:00.000Z');
    for (const none of ['15.01.2027', '2027', '2027-13-01', '2027-02-30', '2027-02-30T08:00Z', 'soon'])
      expect(() => startOfOrders(none)).toThrow('is no date');
  });
});
