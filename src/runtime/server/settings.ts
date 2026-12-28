/** The app's package name: its key in the runtime config and the owner of its tasks. */
export const BRICKFOX_APP = '@laioutr/app-brickfox';

/** The settings of `laioutr.manifest.json`, as the deployment hands them over. */
export interface BrickfoxSettings {
  brickfoxEmail: string;
  brickfoxPassword: string;
  /** A Productr API token issued for the connected system `brickfox`. */
  productrToken: string;
}

const LABELS: Record<keyof BrickfoxSettings, string> = {
  brickfoxEmail: 'brickfox email',
  brickfoxPassword: 'brickfox password',
  productrToken: 'Productr token',
};

/** The app's settings as this deployment holds them; every one is needed, and those missing are named. */
export function settingsOf(runtimeConfig: Record<string, unknown>): BrickfoxSettings {
  const given = (runtimeConfig[BRICKFOX_APP] ?? {}) as Partial<BrickfoxSettings>;
  const names = Object.keys(LABELS) as (keyof BrickfoxSettings)[];
  const missing = names.filter((name) => !given[name]);
  if (missing.length > 0) {
    throw new Error(
      `Not set: ${missing.map((name) => LABELS[name]).join(', ')}. Fill it in under Configuration and deploy the environment.`
    );
  }
  return given as BrickfoxSettings;
}
