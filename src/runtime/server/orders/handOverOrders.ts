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

/** What an order placed before the start is acknowledged with, so that Checkoutr does not hand it over at every run. */
const BEFORE_START = 'before brickfox';
/** The same for one that was shipped without brickfox: the way to be done with an order this app cannot send. */
const SHIPPED_ELSEWHERE = 'shipped without brickfox';
/** Orders brickfox leaves unanswered in a row before the run takes it for unavailable. */
const UNANSWERED = 3;

/** A project's own change of an order before it goes to brickfox. */
export type MapOrder = (context: { order: Order; brickfoxOrder: BrickfoxOrder }) => void | Promise<void>;

/**
 * Hands Checkoutr's paid orders over to brickfox, one at a time. An order is held in Checkoutr first, so that nothing is
 * shipped for money given back, and acknowledged only once brickfox has it: after a lost answer the next run sends it
 * again, and brickfox counts it as a duplicate.
 */
export async function handOverOrders(
  { brickfox, checkoutr, productr }: { brickfox: BrickfoxClient; checkoutr: CheckoutrClient; productr: ProductrClient },
  log: TaskLogger,
  { from, mapOrder }: { from: Date; mapOrder?: MapOrder }
) {
  const done = { handedOver: 0, knownBefore: 0, faulty: 0, notSent: 0, beforeStart: 0, shippedElsewhere: 0 };
  const report = nameSome(log);
  const articlesOf = articleFinder(productr);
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

  async function handOver(order: Order) {
    const { number } = order;
    if (order.email === undefined && !order.personErased) {
      throw new CheckoutrError("The Checkoutr token may not read the buyer's data: it lacks the scope orders.pii:read.");
    }
    const brickfoxOrder = await mapped(order);
    if (!(await checkoutr.hold(order.orderId))) throw new Unsendable('it was cancelled or given back meanwhile');
    const outcome = await brickfox.sendOrder(brickfoxOrder);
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
        report('brickfox had an order with this number already', { order: number });
        break;
      default:
        done.handedOver += 1;
    }
    await acknowledge(order, number);
  }

  for await (const orders of checkoutr.waitingOrders()) {
    for (const order of orders) {
      if (Date.parse(order.placedAt) < from.getTime()) {
        done.beforeStart += 1;
        await acknowledge(order, BEFORE_START);
        continue;
      }
      if (order.lines.every(({ quantity, cancelled, fulfilled }) => fulfilled + cancelled >= quantity)) {
        done.shippedElsewhere += 1;
        await acknowledge(order, SHIPPED_ELSEWHERE);
        continue;
      }
      try {
        await handOver(order);
      } catch (error) {
        if (error instanceof BrickfoxTimeout && (unanswered += 1) < UNANSWERED) {
          done.notSent += 1;
          report('brickfox did not answer for an order. The next run sends it again', { order: order.number });
          continue;
        }
        if (!(error instanceof Unsendable || error instanceof CheckoutrRefusal)) throw error;
        done.notSent += 1;
        report('An order was not sent to brickfox. It is tried again at every run', {
          order: order.number,
          reason: error instanceof CheckoutrRefusal ? error.reason : error.message,
        });
      }
    }
  }
  return done;
}
