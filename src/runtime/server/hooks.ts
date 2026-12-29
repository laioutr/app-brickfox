import type { MapOrder } from './orders/handOverOrders';
import type { MapProduct } from './products/syncProducts';

export type { Order } from './checkoutr/client';
export type { BrickfoxOrder } from './orders/brickfoxOrder';
export type { MapOrder } from './orders/handOverOrders';
export type { MapProduct } from './products/syncProducts';
export type { ProductRow } from './products/productRows';

declare module 'nitropack' {
  interface NitroRuntimeHooks {
    /** One product of brickfox before its rows go to Productr: change `rows` in place. */
    'brickfox:product': MapProduct;
    /** One order before it goes to brickfox: change `brickfoxOrder` in place. */
    'brickfox:order': MapOrder;
  }
}
