/** The app's package name: its key in the runtime config and the owner of its tasks. */
export const BRICKFOX_APP = '@laioutr/app-brickfox';

/** The settings of `laioutr.manifest.json`, as the deployment hands them over. */
export interface BrickfoxSettings {
  brickfoxEmail: string;
  brickfoxPassword: string;
  /** A Productr API token issued for the connected system `brickfox`. */
  productrToken: string;
  /** The key of the Productr family new products are made in. */
  productrFamily: string;
  /** The key of its family variant, for products with several variants. */
  productrFamilyVariant: string;
  /** The keys of the price lists for brickfox's prices, one per currency, with commas between them. */
  productrPriceList: string;
  /** The same for its special prices. */
  productrSalePriceList: string;
  /** The same for its recommended retail prices. */
  productrRecommendedPriceList: string;
  /** The key of the one source every warehouse goes to; empty to have each go to the source of the same key. */
  productrStockSource: string;
  /** A token of Checkoutr's API for process systems; without one no orders are exchanged. */
  checkoutrToken: string;
  /** The day from which orders go to brickfox; without one none do. */
  checkoutrOrdersFrom: string;
}

type SettingName = keyof BrickfoxSettings;
/** What every task signs in with. */
const ACCESS: readonly SettingName[] = ['brickfoxEmail', 'brickfoxPassword', 'productrToken'];

const LABELS: Record<SettingName, string> = {
  brickfoxEmail: 'brickfox email',
  brickfoxPassword: 'brickfox password',
  productrToken: 'Productr token',
  productrFamily: 'Productr family',
  productrFamilyVariant: 'Productr family variant',
  productrPriceList: 'Price list',
  productrSalePriceList: 'Sale price list',
  productrRecommendedPriceList: 'Recommended price list',
  productrStockSource: 'Stock source',
  checkoutrToken: 'Checkoutr token',
  checkoutrOrdersFrom: 'Orders from',
};

/** The app's settings as this deployment holds them. Those the task needs beside the access and does not find are named. */
export function settingsOf(runtimeConfig: Record<string, unknown>, ...needed: SettingName[]): BrickfoxSettings {
  const given = (runtimeConfig[BRICKFOX_APP] ?? {}) as Partial<BrickfoxSettings>;
  const missing = [...ACCESS, ...needed].filter((name) => !given[name]);
  if (missing.length > 0) {
    throw new Error(
      `Not set: ${missing.map((name) => LABELS[name]).join(', ')}. Fill it in under Configuration and deploy the environment.`
    );
  }
  return given as BrickfoxSettings;
}
