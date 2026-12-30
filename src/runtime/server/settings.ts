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

/** What every task signs in with, as the form calls it. */
const ACCESS = { brickfoxEmail: 'brickfox email', brickfoxPassword: 'brickfox password', productrToken: 'Productr token' } as const;
const ACCESS_NAMES = Object.keys(ACCESS) as (keyof typeof ACCESS)[];

const givenIn = (runtimeConfig: Record<string, unknown>) => (runtimeConfig[BRICKFOX_APP] ?? {}) as Partial<BrickfoxSettings>;

/** The app's settings as this deployment holds them, or a failure that names what is missing of the access. */
export function settingsOf(runtimeConfig: Record<string, unknown>): BrickfoxSettings {
  const given = givenIn(runtimeConfig);
  const missing = ACCESS_NAMES.filter((name) => !given[name]);
  if (missing.length > 0) {
    throw new Error(
      `Not set: ${missing.map((name) => ACCESS[name]).join(', ')}. Fill it in under Configuration and deploy the environment.`
    );
  }
  return given as BrickfoxSettings;
}

/**
 * The same for a task on a schedule: an app nobody has set up yet is no failure, and trying again would not set it up.
 * A part of the access missing is one: a shop in use would stop handing over its orders unnoticed.
 */
export function settingsIfSet(runtimeConfig: Record<string, unknown>, log: { warn(message: string): void }): BrickfoxSettings | undefined {
  const given = givenIn(runtimeConfig);
  if (ACCESS_NAMES.some((name) => given[name])) return settingsOf(runtimeConfig);
  log.warn('Nothing was done: the app is not set up. Fill in its settings under Configuration and deploy the environment.');
  return undefined;
}
