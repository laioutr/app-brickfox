import { createHash } from 'node:crypto';
import { fulfilmentsOf, type ShippedLine } from './fulfilments';
import { orderStatusOf } from './lineStatus';
import type { BrickfoxClient, StatusReport } from '../brickfox/client';
import type { CheckoutrClient, LineQuantity, Order } from '../checkoutr/client';
import type { TaskLogger } from '@laioutr-core/core-types/tasks';
import { BrickfoxError } from '../brickfox/brickfoxError';
import { changesOf } from '../brickfox/changes';
import { CheckoutrRefusal } from '../checkoutr/checkoutrRefusal';
import { nameSome } from '../nameSome';

const ORDERS_PER_PAGE = 100;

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
export async function syncOrderStatus(brickfox: BrickfoxClient, checkoutr: CheckoutrClient, log: TaskLogger) {
  const done = { orders: 0, fulfilments: 0, returns: 0, cancelledInBrickfox: 0, refused: 0, notOurs: 0 };
  const report = nameSome(log);

  /** What the person at brickfox should know of the order; empty when all went well. */
  async function take({ orderId, number, lines }: NonNullable<ReturnType<typeof orderStatusOf>>): Promise<string[]> {
    const problems: string[] = [];
    const tell = (message: string, fields: Record<string, string> = {}) => {
      problems.push(message);
      report(message, { order: number, ...fields });
    };
    const order = await checkoutr.order(orderId);
    if (!order) {
      done.refused += 1;
      tell('Checkoutr does not know the order');
      return problems;
    }

    const shipped: ShippedLine[] = [];
    const returned: LineQuantity[] = [];
    let cancelled = 0;
    for (const [at, status] of lines) {
      const line = order.lines[at];
      if (!line) continue;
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
    if (
      shipped.length === 0 &&
      [...lines.values()].some(({ shipments }) => shipments.some(({ tracking }) => tracking && !known.has(tracking)))
    ) {
      tell('A tracking number came after its lines were reported as shipped, and Checkoutr takes none on its own');
    }
    const before = order.lines.map(({ fulfilled }) => fulfilled);
    for (const fulfilment of fulfilmentsOf(shipped, known)) {
      await checkoutr.fulfil(orderId, fulfilment, keyOf(orderId, before, fulfilment));
      done.fulfilments += 1;
    }
    if (returned.length > 0) {
      const receivedBefore = order.lines.map(({ lineId }) => receivedOf(order, lineId));
      await checkoutr.recordReturn(orderId, returned, keyOf(orderId, receivedBefore, returned));
      done.returns += 1;
    }
    if (cancelled > 0) {
      done.cancelledInBrickfox += 1;
      tell('brickfox cancelled units of an order. Nothing was given back: cancel them in Checkoutr', { units: String(cancelled) });
    }
    return problems;
  }

  async function takePage(records: unknown[]) {
    const reports: StatusReport[] = [];
    for (const record of records) {
      const status = orderStatusOf(record);
      if (!status) {
        done.notOurs += 1;
        continue;
      }
      done.orders += 1;
      let problems: string[];
      try {
        problems = await take(status);
      } catch (error) {
        // Refused for what is in this one order; anything else ends the run, and the page comes again.
        if (!(error instanceof CheckoutrRefusal)) throw error;
        done.refused += 1;
        report('Checkoutr refused the status of an order', { order: status.number, reason: error.reason });
        problems = [`Checkoutr refused the status: ${error.reason}`];
      }
      if (status.number === '') continue;
      reports.push({
        externalEntityId: status.number,
        ...(problems.length > 0 ?
          { type: 'warning', message: problems.join('. ') }
        : { type: 'info', message: 'Taken over into Checkoutr' }),
      });
    }
    if (reports.length === 0) return;
    try {
      await brickfox.reportStatus(reports);
    } catch (error) {
      if (!(error instanceof BrickfoxError)) throw error;
      // A courtesy to the reader of brickfox's log; the status itself was taken.
      report('brickfox did not take the word on the status of orders', { orders: String(reports.length), reason: error.message });
    }
  }

  for await (const records of changesOf(brickfox, 'orderstatus', { fullExport: false, limit: ORDERS_PER_PAGE, isAsked: false })) {
    await takePage(records);
  }
  return done;
}
