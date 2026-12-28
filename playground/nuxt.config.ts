import { fileURLToPath } from 'node:url';
import srcModule from '../src/module';

export default defineNuxtConfig({
  modules: [
    // @ts-expect-error ModuleOptions type doesn't match
    srcModule,
    '@laioutr-core/frontend-core',
  ],
  alias: {
    '@laioutr/app-brickfox': fileURLToPath(new URL('../src', import.meta.url)),
  },
  // From the environment, so no access is ever written into this file.
  '@laioutr/app-brickfox': {
    brickfoxEmail: process.env.BRICKFOX_EMAIL,
    brickfoxPassword: process.env.BRICKFOX_PASSWORD,
    productrToken: process.env.PRODUCTR_TOKEN,
  },
  telemetry: false,
  future: { compatibilityVersion: 4 },
  compatibilityDate: '2024-11-11',
});
