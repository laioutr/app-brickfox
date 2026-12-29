import { createResolver, defineNuxtModule, installModule } from '@nuxt/kit';
import { registerLaioutrApp } from '@laioutr-core/kit';
import type { BrickfoxSettings } from './runtime/server/settings';
import type { NuxtModule } from '@nuxt/schema';
import { name, version } from '../package.json';

export type ModuleOptions = Partial<BrickfoxSettings>;

const module: NuxtModule<ModuleOptions> = defineNuxtModule<ModuleOptions>({
  meta: { name, version, configKey: name },
  defaults: {},
  async setup(options, nuxt) {
    const { resolve } = createResolver(import.meta.url);
    nuxt.options.build.transpile.push(resolve('./runtime'));

    // Private runtime config only: neither access may reach a browser.
    nuxt.options.runtimeConfig[name] = {
      brickfoxEmail: options.brickfoxEmail ?? '',
      brickfoxPassword: options.brickfoxPassword ?? '',
      productrToken: options.productrToken ?? '',
      productrFamily: options.productrFamily ?? '',
      productrFamilyVariant: options.productrFamilyVariant ?? '',
      productrPriceList: options.productrPriceList ?? '',
      productrSalePriceList: options.productrSalePriceList ?? '',
      productrRecommendedPriceList: options.productrRecommendedPriceList ?? '',
      productrStockSource: options.productrStockSource ?? '',
      checkoutrToken: options.checkoutrToken ?? '',
      checkoutrOrdersFrom: options.checkoutrOrdersFrom ?? '',
    } satisfies BrickfoxSettings;

    await registerLaioutrApp({ name, version, taskDirs: [resolve('./runtime/server/tasks')] });

    // Only for this package's own types: a project brings frontend-core itself.
    if (nuxt.options._prepare) await installModule('@laioutr-core/frontend-core');
  },
});

export default module;

// The hooks `brickfox:product` and `brickfox:order` a project maps its records with, typed for its server plugins.
export type { BrickfoxOrder, MapOrder, MapProduct, Order, ProductRow } from './runtime/server/hooks';
