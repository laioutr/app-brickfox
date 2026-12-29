import type { ProductReport } from '../brickfox/client';
import type { importProducts, PreparedProduct } from './importProducts';

type Severity = Exclude<ProductReport['type'], 'info'>;
type Action = ProductReport['action'];

/** What brickfox calls the confirmation of a deletion. */
const DELETED = '99999994 - delete success';
/** One report without an id, or with a longer one, makes brickfox refuse all others with it. */
const ID_CHARS = 255;
const TAKEN = 'Taken over into Productr';
/** Productr may hold another SKU or EAN of a variant it knows, and does not tell. */
const TAKEN_VARIANT = `${TAKEN}. A changed SKU or EAN may have to be corrected there`;
const CODE_CHARS = 255;
const MESSAGE_CHARS = 1000;
const LEFT_OUT = 'values-left-out';
const RANK: Record<Severity, number> = { error: 2, consequentialError: 1, warning: 0 };

interface Problem {
  type: Severity;
  code: string;
  message: string;
}

/**
 * What brickfox is told of the products of one page, one report per product or variant: the worst that happened to it.
 * brickfox groups errors by their code, so a code never changes and never holds a value. `variants` are the ids it sent: a
 * project's mapping may write others into the rows.
 */
export function productReports(variants: Iterable<string>) {
  const known = new Set(variants);
  const reports = new Map<string, { action: Action; id: string; isTaken?: boolean; isDeleted?: boolean; problems: Problem[] }>();

  function of(action: Action, id: string) {
    const key = `${action} ${id}`;
    const report = reports.get(key) ?? { action, id, problems: [] };
    reports.set(key, report);
    return report;
  }

  function problem(action: Action, id: string, type: Severity, code: string, message: string) {
    of(action, id).problems.push({ type, code: code.slice(0, CODE_CHARS), message });
  }
  const leftOut = (action: Action, id: string, value: string) => problem(action, id, 'warning', LEFT_OUT, `Left out: ${value}.`);

  return {
    problem,
    /** A value the product or variant was taken over without. */
    leftOut,
    /** What became of the products that were sent to Productr. */
    imported(prepared: readonly PreparedProduct[], { refusals, unsure }: Awaited<ReturnType<typeof importProducts>>) {
      for (const { product, variant, isLeftOut, problem: why, column } of refusals) {
        const what = column ? ` (${column})` : '';
        const [action, id] = variant === undefined ? (['productExport', product] as const) : (['variationExport', variant] as const);
        if (isLeftOut) leftOut(action, id, `${column} (${why})`);
        else problem(action, id, 'error', `productr-${why}`, `Productr refused it: ${why}${what}.`);
      }
      for (const product of prepared) {
        if (unsure.has(product)) {
          // It would say that the rest was taken.
          for (const { action, id } of [
            { action: 'productExport' as const, id: product.externalId },
            ...product.rows.map((row) => ({ action: 'variationExport' as const, id: row.external_id ?? '' })),
          ]) {
            const report = of(action, id);
            report.problems = report.problems.filter(({ code }) => code !== LEFT_OUT);
          }
          continue;
        }
        for (const { external_id: variant } of product.rows) if (variant) of('variationExport', variant).isTaken = true;
        if (product.rows.length > 0) of('productExport', product.externalId).isTaken = true;
        else {
          const message = 'Productr refused every variant that was sent of it.';
          problem('productExport', product.externalId, 'consequentialError', 'variants-refused', message);
        }
      }
    },
    /** Of a product only: brickfox takes the word on a variant as one on the product of the same id. */
    deleted(id: string) {
      of('productExport', id).isDeleted = true;
    },
    all(): ProductReport[] {
      return [...reports.values()]
        .filter(({ action, id }) => (action === 'productExport' ? id.trim() !== '' && id.length <= ID_CHARS : known.has(id)))
        .filter(({ isTaken, isDeleted, problems }) => isTaken || isDeleted || problems.length > 0)
        .map(({ action, id, isTaken, isDeleted, problems }) => {
          const sorted = problems.toSorted((one, other) => RANK[other.type] - RANK[one.type]);
          const [worst] = sorted;
          // brickfox keeps this as the id it knows the record by from then on, and every link in Productr is made with that one.
          const own = isTaken ? { salesChannelEntityId: id } : {};
          const base = { action, externalEntityId: id, ...own };
          if (worst) {
            const message = [...new Set(sorted.map((problem) => problem.message))].join(' ').slice(0, MESSAGE_CHARS);
            // Half of an emoji, cut or sent, makes brickfox refuse the whole call.
            return { ...base, type: worst.type, code: worst.code, message: message.replace(/\p{Cs}/gu, '') };
          }
          if (isDeleted) return { ...base, type: 'info', code: DELETED, message: 'Not on sale in Productr' };
          return { ...base, type: 'info', message: action === 'productExport' ? TAKEN : TAKEN_VARIANT };
        });
    },
  };
}

export type ProductReports = ReturnType<typeof productReports>;
