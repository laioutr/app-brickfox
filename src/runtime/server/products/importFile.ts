import { setTimeout } from 'node:timers/promises';
import type { ImportColumn, ImportRun, ProductrClient } from '../productr/client';
import type { ProductRow } from './productRows';
import { ProductrError } from '../productr/productrError';
import { ProductrRefusal } from '../productr/productrRefusal';

/** Well below the 10 MB and 50,000 rows a file may have. */
const FILE_CHARS = 4_000_000;
const FILE_ROWS = 20_000;
const POLL_MS = 2000;
/** Far longer than such a file takes. The products are not acknowledged then, so the next run brings them again. */
const WAIT_MS = 15 * 60_000;

function cellOf(text = ''): string {
  // One control character or half of an emoji has Productr refuse the whole file.
  const clean = text.replace(/[^\P{Cc}\n\r\t]|\p{Cs}/gu, ' ');
  return /[",\n\r]/.test(clean) ? `"${clean.replaceAll('"', '""')}"` : clean;
}

export function csvOf(rows: readonly ProductRow[]): string {
  const header = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return [header.map(cellOf), ...rows.map((row) => header.map((column) => cellOf(row[column])))].map((line) => line.join(',')).join('\n');
}

const charsOf = (rows: readonly ProductRow[]) =>
  rows.reduce((sum, row) => sum + Object.values(row).reduce((all, cell) => all + cell.length + 3, 0), 0);

/** The products' rows in files Productr takes; a product is never split over two. */
export function filesOf(products: readonly ProductRow[][]): ProductRow[][] {
  const files: ProductRow[][] = [];
  let chars = 0;
  for (const rows of products) {
    const size = charsOf(rows);
    const file = files.at(-1);
    if (!file || chars + size > FILE_CHARS || file.length + rows.length > FILE_ROWS) {
      files.push([...rows]);
      chars = size;
    } else {
      file.push(...rows);
      chars += size;
    }
  }
  return files;
}

/** Starts an uploaded import; false while others keep Productr busy. */
async function started(productr: ProductrClient, id: string, columns: ImportColumn[], total: number): Promise<boolean> {
  try {
    await productr.startImport(id, columns, total);
    return true;
  } catch (error) {
    if (error instanceof ProductrRefusal && /: busy$/.test(error.reason)) return false;
    throw error;
  }
}

/** Has Productr import the rows and waits for the end. `ignored` are the columns it has no place for. */
export async function importRows(
  productr: ProductrClient,
  rows: readonly ProductRow[],
  { signal, pollMs = POLL_MS }: { signal?: AbortSignal; pollMs?: number } = {}
): Promise<{ run: ImportRun; ignored: string[] }> {
  const { id, total, columns } = await productr.uploadImport(csvOf(rows));
  let isStarted = false;
  for (let waited = 0; waited <= WAIT_MS; waited += pollMs) {
    isStarted ||= await started(productr, id, columns, total);
    await setTimeout(pollMs, undefined, { signal });
    if (!isStarted) continue;
    const run = await productr.importRun(id);
    if (run.status === 'failed') throw new ProductrError('Productr gave up an import. The next run brings its products again.');
    if (run.status === 'done')
      return { run, ignored: columns.filter(({ target }) => target.kind === 'ignore').map(({ column }) => column) };
  }
  throw new ProductrError('Productr did not finish an import in time. The next run brings its products again.');
}
