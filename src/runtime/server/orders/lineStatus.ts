import { lineOfPosition } from './positionId';
import { elementsOf, idOf, objectOf } from '../brickfox/values';

export interface Shipment {
  carrier: string;
  tracking: string;
  /** The units of the line in it; undefined where brickfox does not tell the shipment's lines apart. */
  units: number | undefined;
}

/** How far a line is in brickfox, all in all. */
export interface LineStatus {
  shipped: number;
  returned: number;
  cancelled: number;
  shipments: Shipment[];
  /** brickfox says that something moved, but not how much. */
  isVague: boolean;
}

const SHIPPED = 'shipped';
const RETURNED = 'returned';
const CANCELLED = ['cancelled', 'cancelledbymarketplace'];
/** Say that something moved, but not how much of it: that is in this quantity alone. */
const MOVED: Record<string, 'shipped' | 'returned' | 'cancelled'> = {
  partlyshipped: 'shipped',
  fulfilled: 'shipped',
  partlyreturned: 'returned',
  partlycancelled: 'cancelled',
};
const isOfAll = (status: string) => status === SHIPPED || status === RETURNED || CANCELLED.includes(status);

const countOf = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0);

const namedOf = (position: Record<string, unknown>) => ({
  shipped: countOf(position.shippedQuantity),
  returned: countOf(position.returnedQuantity),
  cancelled: countOf(position.cancelledQuantity),
});

/** The quantities of a position; for one that is missing, its status speaks. */
function quantitiesOf(position: Record<string, unknown>, orderStatus: string) {
  const status = idOf(position.status) || orderStatus;
  const all = countOf(position.orderedQuantity);
  const named = namedOf(position);
  const moved = MOVED[status];
  const returned = named.returned || (status === RETURNED ? all - named.cancelled : 0);
  const shipped = named.shipped || (status === SHIPPED ? all - named.cancelled : 0);
  return {
    // What came back was shipped before.
    shipped: Math.max(shipped, returned),
    returned,
    cancelled: named.cancelled || (CANCELLED.includes(status) ? all - named.shipped : 0),
    isVague:
      moved ?
        named[moved] === 0 && !(moved === 'shipped' && returned > 0)
      : isOfAll(status) && all === 0 && named.shipped + named.returned + named.cancelled === 0,
  };
}

const shipmentOf = (shipment: Record<string, unknown>): Shipment => ({
  carrier: idOf(shipment.carrier).trim(),
  tracking: idOf(shipment.shippingTrackingId).trim(),
  units: countOf(shipment.shippedQuantity) || undefined,
});

export function numberOf(record: unknown): string {
  const { orderNumber, externalOrderId } = objectOf(record);
  return idOf(orderNumber) || idOf(externalOrderId);
}

/** One of brickfox's status changes: the order in Checkoutr and its lines by their place in it. */
export function orderStatusOf(record: unknown) {
  const element = objectOf(record);
  const positions = elementsOf(element.positionStatus);
  const ofOrder = idOf(element.status);
  const moved = MOVED[ofOrder];
  // "Partly" of an order is explained by the position that moved; the others have nothing to say.
  const status = moved && positions.some((position) => namedOf(position)[moved] > 0) ? '' : ofOrder;
  const number = numberOf(record);
  let orderId: string | undefined;
  const lines = new Map<number, LineStatus>();
  for (const position of positions) {
    const found = lineOfPosition(position.externalOrderPositionId);
    if (!found || (orderId !== undefined && found.orderId !== orderId)) continue;
    orderId = found.orderId;
    const line = lines.get(found.line) ?? { shipped: 0, returned: 0, cancelled: 0, shipments: [], isVague: false };
    const { shipped, returned, cancelled, isVague } = quantitiesOf(position, status);
    lines.set(found.line, {
      shipped: line.shipped + shipped,
      returned: line.returned + returned,
      cancelled: line.cancelled + cancelled,
      shipments: [...line.shipments, ...elementsOf(position.shipments).map(shipmentOf)],
      isVague: line.isVague || isVague,
    });
  }
  return orderId === undefined ? undefined : { orderId, number, lines };
}

export type OrderStatus = NonNullable<ReturnType<typeof orderStatusOf>>;
