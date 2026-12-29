import { Unsendable } from './unsendable';
import type { Money, OrderTax } from '../checkoutr/client';

const TAXED = ['regular', 'oss'];

/** What the buyer paid, tax included, in minor units. */
export function grossOf(value: Money, taxes: readonly OrderTax[], pricesIncludeTax: boolean): number {
  const sum = (amountOf: (tax: OrderTax) => number) => taxes.reduce((total, tax) => total + amountOf(tax), 0);
  return pricesIncludeTax ? value.amount - sum(({ relieved }) => relieved?.amount ?? 0) : value.amount + sum(({ amount }) => amount.amount);
}

/** The one rate in percent; brickfox's positions have no room for two. */
export function rateOf(taxes: readonly OrderTax[]): number {
  const rates = new Set(taxes.map(({ regime, rateBasisPoints }) => (TAXED.includes(regime) ? rateBasisPoints : 0)));
  if (rates.size > 1) throw new Unsendable('a line has several tax rates');
  return ([...rates][0] ?? 0) / 100;
}

/** Equal prices of `units` that add up to the amount, to the cent: 10.00 for 3 is 1 × 3.34 and 2 × 3.33. */
export function unitPrices(amount: number, units: number): { quantity: number; price: number }[] {
  const price = Math.floor(amount / units);
  const dearer = amount - price * units;
  return [
    { quantity: dearer, price: price + 1 },
    { quantity: units - dearer, price },
  ].filter(({ quantity }) => quantity > 0);
}
