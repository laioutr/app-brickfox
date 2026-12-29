import { createHash } from 'node:crypto';
import { fulfilmentsOf, type ShippedLine } from './fulfilments';
import { numberOf, type OrderStatus, orderStatusOf } from './lineStatus';
import type { BrickfoxClient, StatusReport } from '../brickfox/client';
import type { CheckoutrClient, LineQuantity, Order } from '../checkoutr/client';
import type { TaskLogger } from '@laioutr-core/core-types/tasks';
import { changesOf } from '../brickfox/changes';
import { reportsTo } from '../brickfox/reportsTo';
import { CheckoutrError } from '../checkoutr/checkoutrError';
import { CheckoutrRefusal } from '../checkoutr/checkoutrRefusal';
import { nameSome } from '../nameSome';

const ORDERS_PER_PAGE = 100;
const UNKNOWN = 'Checkoutr does not know the order';
const OTHER_NUMBER = 'The positions belong to an order of another number, so nothing was taken over: it may be a copy of that order';
const NONE_KNOWN =
  'Checkoutr knows none of the orders brickfox gave a status of. Check that its token is of this environment and reaches every market. If these orders are gone for good, run this task once with skipUnknown.';

/** The same report again has the same key, so a lost answer makes no second one. */
const keyOf = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/** Units of a line recorded as received back. */
const receivedOf = ({ returns = [] }: Order, lineId: string) =>
  returns
    .filter(({ state, withdrawnAt }) => state === 'received' && !withdrawnAt)
    .flatMap(({ lines }) => lines)
    .reduce((sum, line) => (line.lineId === lineId ? sum + line.quantity : sum), 0);

/**
 * Takes what brickfox shipped and got back over into Checkoutr. What Checkoutr holds of an order already is read first and
 * only the rest is reported, so a page that comes again changes nothing. brickfox keeps the place in its list itself.
 * A cancellation is only told of: written to Checkoutr it would give the buyer's money back at once.
 */
export async function syncOrderStatus(
  brickfox: BrickfoxClient,
  checkoutr: CheckoutrClient,
  log: TaskLogger,
  { skipUnknown = false }: { skipUnknown?: boolean } = {}
) {
  const done = { orders: 0, fulfilments: 0, returns: 0, cancelledInBrickfox: 0, refused: 0, unknown: 0, notOurs: 0, otherNumber: 0 };
  const report = nameSome(log);
  const toBrickfox = reportsTo(brickfox.reportStatus, log);

  /** What the person at brickfox should know of the order; empty when all went well. */
  async function take({ orderId, number, lines }: OrderStatus, order: Order): Promise<string[]> {
    const problems: string[] = [];
    const tell = (message: string, fields: Record<string, string> = {}) => {
      problems.push(message);
      report(message, { order: number, ...fields });
    };
    /** False when Checkoutr refuses it for what is in this one order; anything else ends the run, and the page comes again. */
    const isTaken = async (write: Promise<unknown>) => {
      try {
        await write;
        return true;
      } catch (error) {
        if (!(error instanceof CheckoutrRefusal)) throw error;
        done.refused += 1;
        tell(`Checkoutr refused a part of the status: ${error.reason}`);
        return false;
      }
    };
    // brickfox has the order, so an acknowledgement that was lost is made up for.
    if (!order.acknowledgement) await isTaken(checkoutr.acknowledge(orderId, order.number));

    const shipped: ShippedLine[] = [];
    const returned: LineQuantity[] = [];
    let cancelled = 0;
    for (const [at, status] of lines) {
      const line = order.lines[at];
      if (!line) {
        tell('brickfox names a line the order does not have');
        continue;
      }
      if (status.isVague) tell('brickfox gave a status without its quantities, so it was not taken over');
      const newlyShipped = status.shipped - line.fulfilled;
      const shippable = line.quantity - line.cancelled - line.fulfilled;
      if (newlyShipped > shippable) tell('brickfox shipped more of a line than Checkoutr has left: it may have been cancelled there');
      const units = Math.min(newlyShipped, shippable);
      if (units > 0) shipped.push({ lineId: line.lineId, units, shipments: status.shipments });
      const received = receivedOf(order, line.lineId);
      const back = Math.min(status.returned, line.quantity - line.cancelled) - received;
      if (back > 0) returned.push({ lineId: line.lineId, quantity: back });
      cancelled += Math.max(0, status.cancelled - line.cancelled);
    }

    const known = new Set(order.reports.flatMap(({ tracking }) => tracking));
    const before = order.lines.map(({ fulfilled }) => fulfilled);
    for (const [at, fulfilment] of fulfilmentsOf(shipped, known).entries()) {
      // Two parcels may look the same, so the place is part of the key.
      if (await isTaken(checkoutr.fulfil(orderId, fulfilment, keyOf(orderId, before, at, fulfilment)))) done.fulfilments += 1;
      for (const tracking of fulfilment.tracking ?? []) known.add(tracking);
    }
    if ([...lines.values()].some(({ shipments }) => shipments.some(({ tracking }) => tracking && !known.has(tracking)))) {
      tell('A tracking number did not reach Checkoutr: it came after its lines were shipped, is too long or one of too many');
    }
    if (returned.length > 0) {
      // With the withdrawn ones, or a return that is recorded anew would be taken for the withdrawn one.
      const key = keyOf(orderId, order.returns, returned);
      if (await isTaken(checkoutr.recordReturn(orderId, returned, key))) done.returns += 1;
    }
    if (cancelled > 0) {
      done.cancelledInBrickfox += 1;
      tell('brickfox cancelled units of an order. Nothing was given back: refund them in Checkoutr', { units: String(cancelled) });
    }
    return problems;
  }

  async function takePage(records: unknown[]) {
    const reports: StatusReport[] = [];
    let read = 0;
    let unknown = 0;
    for (const record of records) {
      const status = orderStatusOf(record);
      if (!status) {
        done.notOurs += 1;
        report('brickfox gave a status of an order without a position this app sent', { order: numberOf(record) });
        continue;
      }
      done.orders += 1;
      read += 1;
      const order = await checkoutr.order(status.orderId);
      let problems: string[];
      if (!order) {
        unknown += 1;
        report(UNKNOWN, { order: status.number });
        problems = [UNKNOWN];
      } else if (order.number === status.number) {
        problems = await take(status, order);
      } else {
        // An order copied in brickfox keeps the positions' ids, and its parcel is not for the buyer of the first one.
        done.otherNumber += 1;
        report(OTHER_NUMBER, { order: status.number, positionsOf: order.number });
        problems = [OTHER_NUMBER];
      }
      if (status.number === '') continue;
      reports.push({
        externalEntityId: status.number,
        ...(problems.length > 0 ?
          { type: 'warning', message: problems.join('. ') }
        : { type: 'info', message: 'Taken over into Checkoutr' }),
      });
    }
    done.unknown += unknown;
    // One may be gone; all of them speak for a wrong token, and brickfox tells a shipment only once.
    if (unknown > 0 && unknown === read && !skipUnknown) throw new CheckoutrError(NONE_KNOWN);
    await toBrickfox.tell(reports);
  }

  try {
    for await (const records of changesOf(brickfox, 'orderstatus', { fullExport: false, limit: ORDERS_PER_PAGE, isAsked: false })) {
      await takePage(records);
    }
  } finally {
    await toBrickfox.finish();
  }
  return done;
}
