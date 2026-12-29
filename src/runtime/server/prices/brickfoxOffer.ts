import { elementsOf, idOf, objectOf } from '../brickfox/values';
import { isVariantId } from '../products/brickfoxProduct';

/** A price of one variant in one currency; what brickfox left out or wrote unreadably is undefined. */
export interface BrickfoxPrice {
  currency: string;
  amount?: number;
  /** Whether it is without tax. */
  net?: boolean;
  recommended?: number;
  /** Sent only while it applies. */
  special?: number;
  specialStart?: string;
  specialEnd?: string;
}

/** What one warehouse holds of a variant. */
export interface BrickfoxStock {
  location: string;
  quantity?: number;
  neverOutOfStock: boolean;
}

export interface VariantOffer {
  externalId: string;
  prices: BrickfoxPrice[];
  stocks: BrickfoxStock[];
}

const CURRENCY = /^[A-Z]{3}$/;

function numberOf(value: unknown): number | undefined {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}
const textOf = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);

/** `code` may be a name of brickfox's own, such as `default`. */
function currencyOf(value: unknown): string {
  const { isoCode, code } = objectOf(value);
  return [isoCode, code].map((one) => idOf(one).trim().toUpperCase()).find((one) => CURRENCY.test(one)) ?? '';
}

/** The variants of one record of `price-stock/sync`, those without an id Productr takes left out. */
export function offersOf(record: unknown): { externalId: string; variants: VariantOffer[]; unnamed: number } {
  const { externalId, variations } = objectOf(record);
  const elements = elementsOf(variations);
  const variants = elements
    .map((variation) => ({
      externalId: idOf(variation.externalId),
      prices: elementsOf(variation.prices).map((price) => ({
        currency: currencyOf(price.currency),
        amount: numberOf(price.price),
        net: [price.net, objectOf(price.currency).net].find((net) => typeof net === 'boolean'),
        recommended: numberOf(price.recommendedRetailPrice),
        special: numberOf(price.specialPrice),
        specialStart: textOf(price.specialPriceStart),
        specialEnd: textOf(price.specialPriceEnd),
      })),
      stocks: elementsOf(variation.stocks).map((stock) => {
        const { externalId: id } = objectOf(stock.stockLocation);
        return { location: idOf(id).trim(), quantity: numberOf(stock.quantity), neverOutOfStock: stock.neverOutOfStock === true };
      }),
    }))
    .filter((variant) => isVariantId(variant.externalId));
  return { externalId: idOf(externalId), variants, unnamed: elements.length - variants.length };
}
