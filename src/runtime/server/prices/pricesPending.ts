import type { CategoryTree, ProductrClient } from '../productr/client';
import { ROOT_KEY } from '../categories/categoryKey';
import { TREE_NAME, treeLabel } from '../categories/treeName';

/** The tree of the categories, whose name tells how far the first import is. */
export const importTree = async (productr: ProductrClient) => (await productr.categoryTrees()).find(({ key }) => key === ROOT_KEY);

export const nameTree = (productr: ProductrClient, { id, revision }: CategoryTree, name: string) =>
  productr.updateCategory(id, { label: treeLabel(name), revision });

/**
 * Has the next run of the prices read all of them. brickfox hands a price out once, perhaps before its variant is in
 * Productr. It is written though the name may stand already, since the new revision keeps a run that read before from
 * taking the name away.
 */
export async function askForPrices(productr: ProductrClient) {
  const tree = await importTree(productr);
  if (tree && [TREE_NAME.pricesMissing, TREE_NAME.done].some((name) => name === tree.label.en)) {
    await nameTree(productr, tree, TREE_NAME.pricesMissing);
  }
}
