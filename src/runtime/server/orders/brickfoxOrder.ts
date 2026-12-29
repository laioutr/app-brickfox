import { grossOf, rateOf, unitPrices } from './grossAmounts';
import { positionIdOf } from './positionId';
import { Unsendable } from './unsendable';
import type { Order, OrderAddress, OrderLine } from '../checkoutr/client';
import { amountOf } from '../prices/currencyDigits';

/** What a line's article is called in brickfox. */
export interface BrickfoxArticle {
  variation: string;
  /** Known where the app made the product in Productr. */
  product?: string;
}

export interface BrickfoxAddress {
  type: 'billing' | 'shipping';
  firstName?: string;
  lastName?: string;
  company?: string;
  street?: string;
  addition?: string;
  zipCode?: string;
  city?: string;
  state?: string;
  vatId?: string;
  country: { isoCode: string };
}

export interface BrickfoxPosition {
  externalId: string;
  orderPositionNumber: string;
  externalProductId?: string;
  externalProductVariationId: string;
  productName: string;
  orderedQuantity: number;
  productPriceGross: number;
  totalAmountGross: number;
  taxRate: number;
}

/** The fields of an order brickfox reads. A project's mapping may add more. */
export interface BrickfoxOrder {
  orderNumber: string;
  externalId: string;
  orderDate: string;
  currency: { code: string };
  language?: { shortIsoCode: string };
  paymentMethod?: string;
  shippingMethod?: { code: string; descriptions: { elements: { name: string }[] } };
  customer: { email: string; firstName?: string; lastName?: string; guest: boolean; addresses: { elements: BrickfoxAddress[] } };
  positions: { elements: BrickfoxPosition[] };
  totalProductPriceGross: number;
  totalShippingCostGross: number;
  totalAmountGross: number;
}

/** What is left of a line to ship. */
export const unitsOf = ({ quantity, cancelled }: OrderLine) => quantity - cancelled;

const addressOf = (type: BrickfoxAddress['type'], address: OrderAddress, vatId?: string): BrickfoxAddress => ({
  type,
  firstName: address.firstName,
  lastName: address.lastName,
  company: address.company,
  street: address.address1,
  addition: address.address2,
  zipCode: address.postalCode,
  city: address.city,
  state: address.provinceCode,
  vatId,
  country: { isoCode: address.country },
});

/** An order as brickfox takes it, or an `Unsendable` that says why not. `articles` holds the article of each line by its id. */
export function brickfoxOrderOf(order: Order, articles: ReadonlyMap<string, BrickfoxArticle>): BrickfoxOrder {
  const { orderId, number, currency, pricesIncludeTax } = order;
  if (order.email === undefined) throw new Unsendable("the buyer's data was erased");
  if (order.lines.some(({ fulfilled }) => fulfilled > 0)) throw new Unsendable('a part of it was shipped already');

  let productsGross = 0;
  const positions: BrickfoxPosition[] = [];
  for (const [at, line] of order.lines.entries()) {
    const units = unitsOf(line);
    if (units <= 0) continue;
    const article = articles.get(line.lineId);
    if (!article) throw new Unsendable('an article has no id of brickfox');
    if (!line.taxes) throw new Unsendable('a line does not say its tax');
    const taxRate = rateOf(line.taxes);
    const whole = grossOf(line.valueAfterDiscounts ?? line.lineValue, line.taxes, pricesIncludeTax);
    // The part of the cancelled units is what Checkoutr gave back for them.
    const gross = whole - Math.floor((whole * line.cancelled) / line.quantity);
    productsGross += gross;
    for (const [part, { quantity, price }] of unitPrices(gross, units).entries()) {
      positions.push({
        externalId: positionIdOf(orderId, at, part),
        orderPositionNumber: String(positions.length + 1),
        externalProductId: article.product,
        externalProductVariationId: article.variation,
        productName: line.title,
        orderedQuantity: quantity,
        productPriceGross: amountOf(price, currency),
        totalAmountGross: amountOf(price * quantity, currency),
        taxRate,
      });
    }
  }
  const groups = order.shipping?.groups ?? [];
  const shippingGross = groups.reduce((sum, { cost, charged, taxes }) => {
    const value = charged ?? cost;
    if (!value || !taxes) throw new Unsendable('its shipping does not say what it cost');
    return sum + grossOf(value, taxes, pricesIncludeTax);
  }, 0);
  const total = productsGross + shippingGross;
  // Better held back than booked with another sum than the buyer paid.
  if (order.lines.every(({ cancelled }) => cancelled === 0) && total !== order.totals.total.amount) {
    throw new Unsendable('its lines and shipping do not add up to its total');
  }

  const [method] = groups.map((group) => group.method);
  const language = order.market.localeChain?.[0]?.split(/[-_]/)[0]?.toLowerCase();
  return {
    orderNumber: number,
    externalId: number,
    orderDate: order.placedAt,
    currency: { code: currency },
    ...(language && { language: { shortIsoCode: language } }),
    ...(order.paymentMethod && { paymentMethod: order.paymentMethod.method }),
    ...(method && { shippingMethod: { code: method.id, descriptions: { elements: [{ name: method.name }] } } }),
    customer: {
      email: order.email,
      firstName: order.billingAddress.firstName,
      lastName: order.billingAddress.lastName,
      guest: true,
      addresses: {
        elements: [addressOf('billing', order.billingAddress, order.vatId?.value), addressOf('shipping', order.shippingAddress)],
      },
    },
    positions: { elements: positions },
    totalProductPriceGross: amountOf(productsGross, currency),
    totalShippingCostGross: amountOf(shippingGross, currency),
    totalAmountGross: amountOf(total, currency),
  };
}
