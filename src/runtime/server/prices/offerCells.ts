import { amountCell, minorUnitsOf } from './currencyDigits';
import type { PriceList } from '../productr/client';
import type { BrickfoxPrice, VariantOffer } from './brickfoxOffer';
import type { Places } from './places';

/** A sale price in force, in minor units; without an end it applies until brickfox takes it back. */
export interface Sale {
  amount: number;
  validTo: string | null;
}

export interface OfferCells {
  /** `price:<list>` and `stock:<source>` of the variant's row. */
  cells: Record<string, string>;
  /** What each sale list is to hold of the variant: undefined for no sale price. */
  sales: { list: PriceList; sale: Sale | undefined }[];
  /** Why something was left out, for the log. */
  unfit: string[];
}

/** What a run had no place for, told once at its end. */
export interface Unplaced {
  currencies: Set<string>;
  locations: Set<string>;
  /** Variants brickfox sells without counting them. */
  neverOutOfStock: number;
}

type Read<T> = { value: T } | { problem: string };

/** Nothing is sold for nothing: a 0 is a price nobody filled in. */
function amountIn({ currency }: PriceList, amount: number): number | undefined {
  const minorUnits = minorUnitsOf(amount, currency);
  return minorUnits > 0 && Number.isSafeInteger(minorUnits) ? minorUnits : undefined;
}

function saleOf(price: BrickfoxPrice, list: PriceList, now: Date): Read<Sale | undefined> {
  const { special, specialStart, specialEnd } = price;
  if (special === undefined) return { value: undefined };
  const amount = amountIn(list, special);
  if (amount === undefined) return { problem: 'special price' };
  const start = specialStart === undefined ? undefined : Date.parse(specialStart);
  const end = specialEnd === undefined ? undefined : Date.parse(specialEnd);
  // Taken without its period it would be charged for too long.
  if (Number.isNaN(start) || Number.isNaN(end)) return { problem: 'period of the special price' };
  if ((start !== undefined && start > now.getTime()) || (end !== undefined && end <= now.getTime())) return { value: undefined };
  return { value: { amount, validTo: end === undefined ? null : new Date(end).toISOString() } };
}

/** What a variant's prices and stock are in Productr. */
export function cellsOf({ prices, stocks }: VariantOffer, places: Places, unplaced: Unplaced, now: Date): OfferCells {
  const cells: OfferCells['cells'] = {};
  const sales: OfferCells['sales'] = [];
  const unfit: string[] = [];

  /** The list for a price; none where the list's prices are with tax and this one is without, or the other way round. */
  function listIn(lists: Places['regular'], { currency, net }: BrickfoxPrice): PriceList | undefined {
    const list = lists.get(currency);
    if (!list || net === undefined || list.taxIncluded === null || list.taxIncluded !== net) return list;
    unfit.push(`${net ? 'net' : 'gross'} price for the list ${list.key}`);
    return undefined;
  }

  for (const price of prices) {
    const { currency, amount, recommended } = price;
    if (prices.filter((one) => one.currency === currency).length > 1) {
      unfit.push(`several prices in ${currency || 'an unknown currency'}`);
      continue;
    }
    if (![places.regular, places.sale, places.recommended].some((lists) => lists.has(currency))) unplaced.currencies.add(currency || '?');

    for (const [lists, value, name] of [
      [places.regular, amount, 'price'],
      [places.recommended, recommended, 'recommended price'],
    ] as const) {
      const list = value === undefined ? undefined : listIn(lists, price);
      if (!list) continue;
      const minorUnits = amountIn(list, value!);
      if (minorUnits === undefined) unfit.push(name);
      else cells[`price:${list.key}`] = amountCell(minorUnits, currency);
    }

    const saleList = listIn(places.sale, price);
    if (!saleList) continue;
    const sale = saleOf(price, saleList, now);
    if ('problem' in sale) unfit.push(sale.problem);
    else sales.push({ list: saleList, sale: sale.value });
  }

  const quantities = new Map<string, number>();
  for (const { location, quantity } of stocks) {
    const source = places.sourceOf(location);
    if (source === undefined) unplaced.locations.add(location || '?');
    else if (quantity === undefined || !Number.isSafeInteger(quantity)) unfit.push('quantity');
    else quantities.set(source, (quantities.get(source) ?? 0) + quantity);
  }
  for (const [source, quantity] of quantities) cells[`stock:${source}`] = String(quantity);
  if (stocks.some(({ neverOutOfStock }) => neverOutOfStock)) unplaced.neverOutOfStock += 1;

  return { cells, sales, unfit: [...new Set(unfit)] };
}
