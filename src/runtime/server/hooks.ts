import type { MapProduct } from './products/syncProducts';

export type { MapProduct } from './products/syncProducts';
export type { ProductRow } from './products/productRows';

declare module 'nitropack' {
  interface NitroRuntimeHooks {
    /** One product of brickfox before its rows go to Productr: change `rows` in place. */
    'brickfox:product': MapProduct;
  }
}
