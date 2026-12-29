/**
 * What the tree of brickfox's categories is called while the first import goes on. The app keeps nothing itself, so its
 * name tells a later run how far the import got.
 */
export const TREE_NAME = {
  /** The categories are not all there: every run reads them all again. */
  categoriesMissing: 'brickfox (first import not finished)',
  /** No page of products was taken yet: the next run asks for all of them. */
  productsMissing: 'brickfox (products not imported yet)',
  /** Variants are new since the prices were read last: their next run asks for all of them. */
  pricesMissing: 'brickfox (prices not imported yet)',
  /** The prices are being read from the beginning, over as many runs as it takes. */
  pricesReading: 'brickfox (prices being imported)',
  /** The same, and variants are new since it began: another read follows. */
  pricesAgain: 'brickfox (prices being imported, more to come)',
  done: 'brickfox',
} as const;

export const treeLabel = (name: string) => ({ en: name, de: name });
