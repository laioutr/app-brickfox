import type { CategoryTree, ProductrClient } from '../productr/client';
import { ROOT_KEY } from '../categories/categoryKey';
import { TREE_NAME, treeLabel } from '../categories/treeName';
import { ProductrConflict } from '../productr/productrConflict';

/** The products' and the prices' tasks may rename the tree at the same moment; more often in a row is no chance. */
const TRIES = 5;

/** The tree of the categories, whose name tells how far the first import is. */
export const importTree = async (productr: ProductrClient) => (await productr.categoryTrees()).find(({ key }) => key === ROOT_KEY);

/** Renames the tree by the name it has now; `nameAfter` answers undefined to leave it. */
export async function renameTree(productr: ProductrClient, nameAfter: (tree: CategoryTree) => string | undefined): Promise<void> {
  for (let tried = 1; ; tried += 1) {
    const tree = await importTree(productr);
    const name = tree && nameAfter(tree);
    if (!name) return;
    try {
      await productr.updateCategory(tree.id, { label: treeLabel(name), revision: tree.revision });
      return;
    } catch (error) {
      if (!(error instanceof ProductrConflict) || tried === TRIES) throw error;
    }
  }
}

/**
 * Has the prices' task read everything: brickfox hands a price out once, perhaps before its variant is in Productr. A read
 * that is going on is finished first, or a large catalogue would never be read to its end. It is written though the name
 * may stand already, since the new revision tells a read that has just begun.
 */
export const askForPrices = (productr: ProductrClient) =>
  renameTree(productr, ({ label }) => {
    switch (label.en) {
      case TREE_NAME.done:
      case TREE_NAME.pricesMissing:
        return TREE_NAME.pricesMissing;
      case TREE_NAME.pricesReading:
      case TREE_NAME.pricesAgain:
        return TREE_NAME.pricesAgain;
      default:
        return undefined;
    }
  });
