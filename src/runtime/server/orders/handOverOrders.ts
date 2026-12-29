import { articleFinder } from './articles';
import { type BrickfoxOrder, brickfoxOrderOf } from './brickfoxOrder';
import { Unsendable } from './unsendable';
import type { BrickfoxClient } from '../brickfox/client';
import type { CheckoutrClient, Order } from '../checkoutr/client';
import type { ProductrClient } from '../productr/client';
import type { TaskLogger } from '@laioutr-core/core-types/tasks';
import { BrickfoxTimeout } from '../brickfox/brickfoxTimeout';
import { CheckoutrError } from '../checkoutr/checkoutrError';
import { CheckoutrRefusal } from '../checkoutr/checkoutrRefusal';
import { nameSome } from '../nameSome';
import { ProductrUnreadable } from '../productr/productrUnreadable';

/** What an order placed before the start is acknowledged with, so that Checkoutr does not hand it over at every run. */
const BEFORE_START = 'before brickfox';
/** The same for one a person entered in brickfox, and for one that was shipped without it. */
const BY_HAND = 'handled by hand';
const SHIPPED_ELSEWHERE = 'shipped without brickfox';
/** Orders brickfox leaves unanswered in a row before one from the end of the page decides whether it is unavailable. */
const UNANSWERED = 3;
/** Numbers of `handledByHand` one run names in its log. */
const NUMBERS_NAMED = 50;

/** A project's own change of an order before it goes to brickfox. */
export type MapOrder = (context: { order: Order; brickfoxOrder: BrickfoxOrder }) => void | Promise<void>;

interface HandOverOptions {
  from: Date;
  /** Numbers of orders a person took care of: acknowledged, never sent. */
  handledByHand?: readonly string[];
  mapOrder?: MapOrder;
}

/** Why this one order cannot go; undefined for what keeps every other one back too. */
function reasonOf(error: unknown): string | undefined {
  if (error instanceof CheckoutrRefusal) return error.reason;
  if (error instanceof Unsendable) return error.message;
  // A field it always had is missing. Not the message: it may name the buyer.
  if (error instanceof TypeError || error instanceof ProductrUnreadable) return `it or a product of it cannot be read: ${error.name}`;
  return undefined;
}

const isShipped = ({ lines }: Order) => lines.every(({ quantity, cancelled, fulfilled }) => fulfilled + cancelled >= quantity);

/**
 * Hands Checkoutr's paid orders over to brickfox, one at a time. An order is held in Checkoutr first, so that nothing is
 * shipped for money given back, and acknowledged only once brickfox has it: after a lost answer the next run sends it
 * again, and brickfox counts it as a duplicate.
 */
export async function handOverOrders(
  { brickfox, checkoutr, productr }: { brickfox: BrickfoxClient; checkoutr: CheckoutrClient; productr: ProductrClient },
  log: TaskLogger,
  { from, handledByHand = [], mapOrder }: HandOverOptions
) {
  const done = { handedOver: 0, knownBefore: 0, faulty: 0, notSent: 0, beforeStart: 0, shippedElsewhere: 0, handledByHand: 0 };
  const report = nameSome(log);
  const articlesOf = articleFinder(productr);
  const notFound = new Set(handledByHand);
  let unanswered = 0;

  async function acknowledge({ orderId, number }: Order, reference: string) {
    try {
      await checkoutr.acknowledge(orderId, reference);
    } catch (error) {
      if (!(error instanceof CheckoutrRefusal)) throw error;
      report('Checkoutr did not take the acknowledgement of an order', { order: number, reason: error.reason });
    }
  }

  async function mapped(order: Order): Promise<BrickfoxOrder> {
    const brickfoxOrder = brickfoxOrderOf(order, await articlesOf(order));
    try {
      await mapOrder?.({ order, brickfoxOrder });
    } catch (error) {
      // Not its message: it may name the buyer.
      throw new Unsendable(`the project's own mapping failed: ${error instanceof Error ? error.name : 'unknown'}`);
    }
    return brickfoxOrder;
  }

  async function handOver(waiting: Order) {
    const { orderId, number } = waiting;
    if (waiting.email === undefined && !waiting.personErased) {
      throw new CheckoutrError("The Checkoutr token may not read the buyer's data: it lacks the scope orders.pii:read.");
    }
    // Before it is held, the project's mapping too: a held order can no longer be cancelled by the buyer.
    await mapped(waiting);
    if (!(await checkoutr.hold(orderId))) throw new Unsendable('it was cancelled or given back meanwhile');
    // Units may have been cancelled or shipped since the page was read, and brickfox takes no correction.
    const order = await checkoutr.order(orderId);
    if (!order) throw new Unsendable('Checkoutr no longer hands it out');
    if (isShipped(order)) {
      done.shippedElsewhere += 1;
      return acknowledge(order, SHIPPED_ELSEWHERE);
    }
    const outcome = await brickfox.sendOrder(await mapped(order));
    unanswered = 0;
    switch (outcome) {
      case 'notCreated':
        throw new Unsendable('brickfox did not make it. Ask brickfox support why');
      case 'faulty':
        done.faulty += 1;
        report('brickfox made an order as faulty. Ask brickfox support to clear it: sending it again changes nothing', { order: number });
        break;
      case 'duplicate':
        done.knownBefore += 1;
        // Sent before and its answer lost, or another order under the same number: brickfox does not say which.
        report('brickfox had an order with this number already. Look at it there: it may be another one, or faulty', { order: number });
        break;
      default:
        done.handedOver += 1;
    }
    return acknowledge(order, number);
  }

  for await (const orders of checkoutr.waitingOrders()) {
    const queue = [...orders];
    for (let order = queue.shift(); order; order = unanswered === UNANSWERED ? queue.pop() : queue.shift()) {
      try {
        if (handledByHand.includes(order.number)) {
          done.handledByHand += 1;
          notFound.delete(order.number);
          await acknowledge(order, BY_HAND);
          continue;
        }
        if (Date.parse(order.placedAt) < from.getTime()) {
          done.beforeStart += 1;
          await acknowledge(order, BEFORE_START);
          continue;
        }
        if (isShipped(order)) {
          done.shippedElsewhere += 1;
          await acknowledge(order, SHIPPED_ELSEWHERE);
          continue;
        }
        await handOver(order);
      } catch (error) {
        if (error instanceof BrickfoxTimeout && (unanswered += 1) <= UNANSWERED) {
          done.notSent += 1;
          report('brickfox did not answer for an order. The next run sends it again', { order: order.number });
          continue;
        }
        const reason = reasonOf(error);
        if (reason === undefined) throw error;
        done.notSent += 1;
        report('An order was not sent to brickfox. It is tried again at every run', {
          order: order.number,
          reason,
        });
      }
    }
  }
  if (notFound.size > 0) {
    log.warn('Orders handled by hand were not found among those Checkoutr hands over: check their numbers', {
      orders: [...notFound].slice(0, NUMBERS_NAMED).join(', '),
    });
  }
  if (unanswered >= UNANSWERED) throw new BrickfoxTimeout('brickfox did not answer for the last orders. Try again later.');
  return done;
}
