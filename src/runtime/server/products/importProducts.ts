import { sameKey } from './familyModel';
import { filesOf, importRows } from './importFile';
import type { ProductrClient } from '../productr/client';
import type { ProductRow } from './productRows';
import { ProductrRefusal } from '../productr/productrRefusal';

/** Productr names the first 20 failures of an import, so a page with more is sent again and again until all are known. */
const ROUNDS = 25;
/** What makes a row the variant it is: without it the row would be another one, so it is refused instead. */
const NEEDED = new Set('variant_id sku external_id product_id product_code family family_variant enabled'.split(' '));

export interface PreparedProduct {
  externalId: string;
  rows: ProductRow[];
}

export interface ImportOptions {
  /** The keys (`sameKey`) of the attributes of the family a product is in; undefined where it is not found. */
  attributesOf: (product: PreparedProduct) => Promise<ReadonlySet<string> | undefined>;
  report: (message: string, fields: Record<string, string>) => void;
  signal?: AbortSignal;
  pollMs?: number;
}

/** `attribute:sku` and `name.de` are the attributes sku and name. */
const attributeOf = (column: string) => sameKey(column.replace(/^attribute:/, '').split('.')[0]!);
const isAttribute = (column: string) => !NEEDED.has(column) && column !== 'gtin' && column !== 'categories';

/**
 * Imports products and mends what Productr refuses: it writes a row whole or not at all, so one value it does not take
 * would cost the variant all others, and its switching off. The value is left out and the product sent again.
 */
export async function importProducts(productr: ProductrClient, products: readonly PreparedProduct[], options: ImportOptions) {
  const { attributesOf, report, signal, pollMs } = options;
  const done = { created: 0, changed: 0, refused: 0, valuesLeftOut: 0, ignored: new Set<string>() };

  function refuse(product: PreparedProduct, row: ProductRow, problem: string, column: string | null) {
    product.rows = product.rows.filter((one) => one !== row);
    done.refused += 1;
    report('Productr refused a variant', { variant: row.external_id ?? '', problem, ...(column && { column }) });
  }

  /** Leaves out what the refusal is about; false when nothing can be. */
  async function mend(product: PreparedProduct, row: ProductRow, problem: string, column: string | null): Promise<boolean> {
    if (column === null || NEEDED.has(column)) return false;
    // Mended with another row of the same product already.
    if (row[column] === undefined) return true;
    if (problem === 'unknownAttribute') {
      const known = await attributesOf(product);
      for (const one of product.rows) {
        for (const name of Object.keys(one))
          if (name === column || (known && isAttribute(name) && !known.has(attributeOf(name)))) delete one[name];
      }
      return true;
    }
    const value = row[column];
    for (const one of product.rows) if (one[column] === value) delete one[column];
    done.valuesLeftOut += 1;
    report('Productr did not take a value, and the rest was sent without it', { product: product.externalId, column, problem });
    return true;
  }

  async function send(file: PreparedProduct[]) {
    let left = file;
    for (let round = 1; left.length > 0; round += 1) {
      const lines = left.flatMap((product) => product.rows.map((row) => ({ product, row })));
      const { run, ignored } = await importRows(
        productr,
        lines.map(({ row }) => row),
        { signal, pollMs }
      );
      for (const column of ignored) done.ignored.add(column);
      done.created += run.created;
      done.changed += run.changed;
      if (run.failed === 0) return;
      const failed = new Set<PreparedProduct>();
      const named = new Set<number>();
      let isMended = false;
      for (const { row: number, problem, column } of run.failures) {
        const line = lines[number - 2];
        // Productr may name several problems of one row; the next round tells of one that is left.
        if (!line || named.has(number)) continue;
        named.add(number);
        if (round < ROUNDS && (await mend(line.product, line.row, problem, column))) {
          isMended = true;
          failed.add(line.product);
        } else refuse(line.product, line.row, problem, column);
      }
      const unnamed = run.failed - named.size;
      if (unnamed > 0 && (round >= ROUNDS || named.size === 0)) {
        done.refused += unnamed;
        report('Productr refused more variants than it names', { variants: String(unnamed) });
        return;
      }
      if (!isMended && unnamed === 0) return;
      left = (unnamed > 0 ? left : [...failed]).filter(({ rows }) => rows.length > 0);
    }
  }

  /** A file Productr does not read at all is sent product by product, so that only the one it is about is left out. */
  async function sendApart(file: PreparedProduct[]) {
    try {
      await send(file);
    } catch (error) {
      if (!(error instanceof ProductrRefusal)) throw error;
      const [product] = file;
      if (file.length > 1) for (const one of file) await sendApart([one]);
      else if (product) {
        done.refused += product.rows.length;
        report('Productr did not read the rows of a product', { product: product.externalId, reason: error.reason });
      }
    }
  }

  for (const file of filesOf(products)) await sendApart(file);
  return done;
}
