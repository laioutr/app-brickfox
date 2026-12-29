import type { Fulfilment, LineQuantity } from '../checkoutr/client';
import type { Shipment } from './lineStatus';

/** What Checkoutr takes of a carrier and of tracking numbers. */
const CARRIER_CHARS = 64;
const TRACKING_CHARS = 128;
const TRACKING_MAX = 10;

/** Units newly shipped of a line, and the shipments brickfox names on it. */
export interface ShippedLine {
  lineId: string;
  units: number;
  shipments: Shipment[];
}

const fulfilmentOf = (lines: LineQuantity[], shipments: readonly Shipment[]): Fulfilment => {
  const carriers = new Set(shipments.map(({ carrier }) => carrier).filter(Boolean));
  const tracking = [...new Set(shipments.map((shipment) => shipment.tracking))].filter(
    (number) => number && number.length <= TRACKING_CHARS
  );
  const [carrier] = carriers;
  return {
    lines,
    // Two carriers cannot be told apart in one report, and a number under the wrong one leads nowhere.
    ...(carrier && carriers.size === 1 && { carrier: carrier.slice(0, CARRIER_CHARS) }),
    ...(tracking.length > 0 && { tracking: tracking.slice(0, TRACKING_MAX) }),
  };
};

/**
 * The reports of what was newly shipped: one a parcel where brickfox tells which lines are in it, else one for all.
 * `known` holds the tracking numbers reported before.
 */
export function fulfilmentsOf(lines: readonly ShippedLine[], known: ReadonlySet<string>): Fulfilment[] {
  const left = new Map(lines.map(({ lineId, units }) => [lineId, units]));
  const parcels = new Map<string, { shipment: Shipment; lines: Map<string, number> }>();
  let areAssigned = true;
  for (const { lineId, shipments } of lines) {
    for (const shipment of shipments) {
      if (known.has(shipment.tracking)) continue;
      const key = JSON.stringify([shipment.carrier, shipment.tracking]);
      const parcel = parcels.get(key) ?? { shipment, lines: new Map<string, number>() };
      parcels.set(key, parcel);
      if (shipment.units === undefined) areAssigned = false;
      else parcel.lines.set(lineId, (parcel.lines.get(lineId) ?? 0) + shipment.units);
    }
  }

  const reports: Fulfilment[] = [];
  if (areAssigned && parcels.size > 1) {
    // Those with a number first: one without may have been reported before.
    const inOrder = [...parcels.values()].sort((a, b) => Number(!a.shipment.tracking) - Number(!b.shipment.tracking));
    for (const { shipment, lines: units } of inOrder) {
      const inParcel: LineQuantity[] = [];
      for (const [lineId, count] of units) {
        const quantity = Math.min(count, left.get(lineId) ?? 0);
        if (quantity <= 0) continue;
        left.set(lineId, left.get(lineId)! - quantity);
        inParcel.push({ lineId, quantity });
      }
      if (inParcel.length > 0) reports.push(fulfilmentOf(inParcel, [shipment]));
    }
  }
  const rest = [...left].filter(([, quantity]) => quantity > 0).map(([lineId, quantity]) => ({ lineId, quantity }));
  if (rest.length > 0) reports.push(fulfilmentOf(rest, reports.length > 0 ? [] : [...parcels.values()].map(({ shipment }) => shipment)));
  return reports;
}
