import type { ListedPrice, PriceList, ProductrClient } from '../productr/client';
import type { Sale } from './offerCells';
import { ProductrConflict } from '../productr/productrConflict';

const momentOf = (moment: string | null) => (moment === null ? null : Date.parse(moment));

/**
 * Keeps the sale lists as brickfox has its special prices. An import cannot: it takes neither a price's end nor its
 * removal. A list is read once a run, so that only what differs is written.
 */
export function salePrices(productr: ProductrClient) {
  const lists = new Map<string, Promise<Map<string, ListedPrice[]>>>();

  async function read(list: PriceList) {
    const held = new Map<string, ListedPrice[]>();
    for (const price of await productr.pricesOf(list.id)) {
      // A price from a larger quantity is none of brickfox's special prices.
      if (price.minQuantity === 1) held.set(price.variantId, [...(held.get(price.variantId) ?? []), price]);
    }
    return held;
  }

  async function write(list: PriceList, variantId: string, sale: Sale | undefined): Promise<boolean> {
    const reading = lists.get(list.id) ?? read(list);
    lists.set(list.id, reading);
    const held = await reading;
    const current = held.get(variantId) ?? [];
    const standing = current.find(({ validFrom }) => validFrom === null);
    if (sale) {
      const { amount, validTo } = sale;
      if (standing?.price.amount === amount && momentOf(standing.validTo) === momentOf(validTo)) return false;
      await productr.setPrice({ variantId, priceListId: list.id, amount, validTo });
      const set = { variantId, price: { amount }, minQuantity: 1, validFrom: null, validTo, originKind: 'connector' };
      held.set(variantId, [...current.filter((one) => one !== standing), set]);
      return true;
    }
    // One a person set stays, and one that has ended does no harm.
    if (standing?.originKind !== 'connector' || (momentOf(standing.validTo) ?? Infinity) <= Date.now()) return false;
    await productr.removePrice({ variantId, priceListId: list.id, amount: standing.price.amount });
    held.set(
      variantId,
      current.filter((one) => one !== standing)
    );
    return true;
  }

  return {
    /** Answers whether anything changed. */
    async settle(list: PriceList, variantId: string, sale: Sale | undefined): Promise<boolean> {
      try {
        return await write(list, variantId, sale);
      } catch (error) {
        if (!(error instanceof ProductrConflict)) throw error;
        // A person changed the price since the list was read.
        lists.delete(list.id);
        return write(list, variantId, sale);
      }
    },
  };
}
