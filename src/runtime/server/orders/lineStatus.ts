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
}

const SHIPPED = 'shipped';
const RETURNED = 'returned';
const CANCELLED = ['cancelled', 'cancelledbymarketplace'];

const countOf = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0);

/** The quantities of a position; without any, its status speaks for all of it. */
function quantitiesOf(position: Record<string, unknown>, orderStatus: string) {
  const [shipped, returned, cancelled] = [position.shippedQuantity, position.returnedQuantity, position.cancelledQuantity].map(countOf) as [
    number,
    number,
    number,
  ];
  // What came back was shipped before.
  if (shipped + returned + cancelled > 0) return { shipped: Math.max(shipped, returned), returned, cancelled };
  const status = idOf(position.status) || orderStatus;
  const all = countOf(position.orderedQuantity);
  return {
    shipped: status === SHIPPED || status === RETURNED ? all : 0,
    returned: status === RETURNED ? all : 0,
    cancelled: CANCELLED.includes(status) ? all : 0,
  };
}

const shipmentOf = (shipment: Record<string, unknown>): Shipment => ({
  carrier: idOf(shipment.carrier).trim(),
  tracking: idOf(shipment.shippingTrackingId).trim(),
  units: countOf(shipment.shippedQuantity) || undefined,
});

/** One of brickfox's status changes: the order in Checkoutr and its lines by their place in it. */
export function orderStatusOf(record: unknown) {
  const element = objectOf(record);
  const status = idOf(element.status);
  const number = idOf(element.orderNumber) || idOf(element.externalOrderId);
  let orderId: string | undefined;
  const lines = new Map<number, LineStatus>();
  for (const position of elementsOf(element.positionStatus)) {
    const found = lineOfPosition(position.externalOrderPositionId);
    if (!found || (orderId !== undefined && found.orderId !== orderId)) continue;
    orderId = found.orderId;
    const line = lines.get(found.line) ?? { shipped: 0, returned: 0, cancelled: 0, shipments: [] };
    const { shipped, returned, cancelled } = quantitiesOf(position, status);
    lines.set(found.line, {
      shipped: line.shipped + shipped,
      returned: line.returned + returned,
      cancelled: line.cancelled + cancelled,
      shipments: [...line.shipments, ...elementsOf(position.shipments).map(shipmentOf)],
    });
  }
  return orderId === undefined ? undefined : { orderId, number, lines };
}
