import { type BrickfoxArticle, unitsOf } from './brickfoxOrder';
import { Unsendable } from './unsendable';
import type { Order } from '../checkoutr/client';
import type { ProductLinks, ProductrClient } from '../productr/client';
import { productIdOfCode } from '../products/brickfoxProduct';

/** Finds what the articles of orders are called in brickfox. A product is read once a run. */
export function articleFinder(productr: ProductrClient) {
  const products = new Map<string, Promise<ProductLinks | undefined>>();
  const linksOf = (productId: string) => {
    const reading = products.get(productId) ?? productr.linksOf(productId);
    products.set(productId, reading);
    return reading;
  };

  /** The article of each line that is to be shipped, by the line's id. */
  return async (order: Order): Promise<Map<string, BrickfoxArticle>> => {
    const articles = new Map<string, BrickfoxArticle>();
    for (const line of order.lines) {
      if (unitsOf(line) <= 0) continue;
      const name = line.sku ?? line.variantId;
      const links = await linksOf(line.productId);
      if (!links) throw new Unsendable(`Productr does not hold the product of ${name}`);
      const variation = links.variants.get(line.variantId);
      if (variation === undefined) {
        throw new Unsendable(
          links.isCut ? `Productr does not hand out brickfox's id of ${name}, past the first 20 variants` : `${name} is not from brickfox`
        );
      }
      articles.set(line.lineId, { variation, product: productIdOfCode(links.code) });
    }
    return articles;
  };
}
