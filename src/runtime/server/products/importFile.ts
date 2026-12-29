import { setTimeout } from 'node:timers/promises';
import type { ImportRun, ProductrClient } from '../productr/client';
import type { ProductRow } from './productRows';
import { ProductrError } from '../productr/productrError';
import { ProductrRefusal } from '../productr/productrRefusal';

/** A file may have 10 MB, 50,000 rows and 400 columns. The commas of empty cells are not counted, so this stays well below. */
const FILE_BYTES = 5_000_000;
const FILE_ROWS = 5000;
const FILE_COLUMNS = 380;
/** Where Productr takes an apostrophe away, for it writes one there itself to keep a formula from starting. */
const GUARDED = /^'(?='*[\t\r\n=+\-@\uFF1D\uFF0B\uFF0D\uFF20])|(?<=[;\t\r\n])'(?='*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20])/g;
const POLL_MS = 2000;
/** Far longer than such a file takes. The products are not acknowledged then, so the next run brings them again. */
const WAIT_MS = 15 * 60_000;

function cellOf(text = ''): string {
  // One control character or half of an emoji has Productr refuse the whole file.
  const clean = text.replace(/[^\P{Cc}\n\r\t]|\p{Cs}/gu, ' ').replace(GUARDED, "''");
  return /[",\n\r]/.test(clean) ? `"${clean.replaceAll('"', '""')}"` : clean;
}

export function csvOf(rows: readonly ProductRow[]): string {
  const header = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return [header.map(cellOf), ...rows.map((row) => header.map((column) => cellOf(row[column])))].map((line) => line.join(',')).join('\n');
}

/** Products in files Productr takes; one is never split over two. */
export function filesOf<P extends { rows: ProductRow[] }>(products: readonly P[]): P[][] {
  const files: P[][] = [];
  let bytes = 0;
  let count = 0;
  let columns = new Set<string>();
  for (const product of products) {
    const size = Buffer.byteLength(csvOf(product.rows));
    const named = product.rows.flatMap((row) => Object.keys(row));
    const together = new Set([...columns, ...named]);
    const fits = bytes + size <= FILE_BYTES && count + product.rows.length <= FILE_ROWS && together.size <= FILE_COLUMNS;
    const file = files.at(-1);
    if (file && fits) {
      file.push(product);
      [bytes, count, columns] = [bytes + size, count + product.rows.length, together];
    } else {
      files.push([product]);
      [bytes, count, columns] = [size, product.rows.length, new Set(named)];
    }
  }
  return files;
}

/** What a write answers, or undefined while other files keep Productr busy: that says nothing about this one. */
async function unlessBusy<T>(write: () => Promise<T>): Promise<T | undefined> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof ProductrRefusal && /(?:^|: )busy$/.test(error.reason)) return undefined;
    throw error;
  }
}

/** Has Productr import the rows and waits for the end. `ignored` are the columns it has no place for. */
export async function importRows(
  productr: ProductrClient,
  rows: readonly ProductRow[],
  { signal, pollMs = POLL_MS }: { signal?: AbortSignal; pollMs?: number } = {}
): Promise<{ run: ImportRun; ignored: string[] }> {
  let uploaded: Awaited<ReturnType<ProductrClient['uploadImport']>> | undefined;
  let isStarted = false;
  for (let waited = 0; waited <= WAIT_MS; waited += pollMs) {
    uploaded ??= await unlessBusy(() => productr.uploadImport(csvOf(rows)));
    if (uploaded && !isStarted) {
      const { id, columns, total } = uploaded;
      isStarted = (await unlessBusy(() => productr.startImport(id, columns, total))) !== undefined;
    }
    await setTimeout(pollMs, undefined, { signal });
    if (!uploaded || !isStarted) continue;
    const { columns } = uploaded;
    const run = await productr.importRun(uploaded.id);
    if (run.status === 'failed') throw new ProductrError('Productr gave up an import. The next run brings its products again.');
    if (run.status === 'done')
      return { run, ignored: columns.filter(({ target }) => target.kind === 'ignore').map(({ column }) => column) };
  }
  throw new ProductrError('Productr did not finish an import in time. The next run brings its products again.');
}
