import type { ProductReport } from '../brickfox/client';
import type { importProducts, PreparedProduct } from './importProducts';

type Severity = Exclude<ProductReport['type'], 'info'>;
type Action = ProductReport['action'];

/** What brickfox calls the confirmation of a deletion. */
const DELETED = '99999994 - delete success';
/** One report without an id, or with a longer one, makes brickfox refuse all others with it. */
const ID_CHARS = 255;
const CODE_CHARS = 255;
const MESSAGE_CHARS = 1000;
const RANK: Record<Severity, number> = { error: 2, consequentialError: 1, warning: 0 };

interface Problem {
  type: Severity;
  code: string;
  message: string;
}

/**
 * What brickfox is told of the products of one page, one report per product or variant: the worst that happened to it.
 * brickfox groups errors by their code, so a code never changes and never holds a value.
 */
export function productReports() {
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
  const leftOut = (product: string, value: string) =>
    problem('productExport', product, 'warning', 'values-left-out', `Left out: ${value}.`);

  return {
    problem,
    /** A value the product was taken over without. */
    leftOut,
    /** What became of the products that were sent to Productr. */
    imported(prepared: readonly PreparedProduct[], { refusals, unsure }: Awaited<ReturnType<typeof importProducts>>) {
      for (const { product, variant, problem: why, column } of refusals) {
        const what = column ? ` (${column})` : '';
        if (variant === undefined) leftOut(product, `${column} (${why})`);
        else problem('variationExport', variant, 'error', `productr-${why}`, `Productr refused it: ${why}${what}.`);
      }
      for (const product of prepared) {
        if (unsure.has(product)) continue;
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
        .filter(({ id }) => id.trim() !== '' && id.length <= ID_CHARS)
        .map(({ action, id, isTaken, isDeleted, problems }) => {
          const [worst] = problems.toSorted((one, other) => RANK[other.type] - RANK[one.type]);
          // brickfox keeps this as the id it knows the record by from then on, and every link in Productr is made with that one.
          const own = isTaken ? { salesChannelEntityId: id } : {};
          const base = { action, externalEntityId: id, ...own };
          if (worst) {
            const message = [...new Set(problems.map((problem) => problem.message))].join(' ').slice(0, MESSAGE_CHARS);
            return { ...base, type: worst.type, code: worst.code, message };
          }
          if (isDeleted) return { ...base, type: 'info', code: DELETED, message: 'Not on sale in Productr' };
          return { ...base, type: 'info', message: 'Taken over into Productr' };
        });
    },
  };
}

export type ProductReports = ReturnType<typeof productReports>;
