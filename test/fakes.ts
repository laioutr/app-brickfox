/** What the tests of the tasks share: brickfox's paging and what is read back of a file and a log. */
export const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

export type Row = Record<string, string>;

/** A file of an import read back by its header. */
export function rowsIn(csv: string): Row[] {
  const lines: string[][] = [[]];
  for (const [, quoted, plain, end] of csv.matchAll(/(?:"((?:[^"]|"")*)"|([^,\n]*))(,|\n|$)/g)) {
    lines.at(-1)!.push(quoted?.replaceAll('""', '"') ?? plain ?? '');
    if (end === '\n') lines.push([]);
    if (end === '') break;
  }
  const [header, ...rows] = lines;
  return rows.map((cells) =>
    Object.fromEntries(header!.map((column, at) => [column, cells[at]!] as const).filter(([, cell]) => cell !== ''))
  );
}

/** brickfox handing out these pages of one list; `reads` are the addresses it was asked for, `reports` what it was told. */
export function pagesOfBrickfox(...pages: object[][]) {
  const reads: string[] = [];
  const reports: { read: number; elements: Row[] }[] = [];
  const fetcher = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const { pathname, search, searchParams } = new URL(String(url));
    if (pathname === '/api/login_check') return json(200, { token: 'jwt' });
    if (pathname.endsWith('/report')) {
      reports.push({ read: reads.length, elements: (JSON.parse(String(init.body)) as { elements: Row[] }).elements });
      return json(202, { success: true });
    }
    reads.push(`${pathname}${search}`);
    const page = Number(searchParams.get('cursor') ?? 0);
    return json(200, { elements: pages[page] ?? [], nextCursor: String(page + 1), hasMore: page + 1 < pages.length });
  }) as typeof fetch;
  return { reads, reports, fetcher };
}

export function logger() {
  const lines: { message: string; fields?: Record<string, unknown> }[] = [];
  const add = (message: string, fields?: Record<string, unknown>) => {
    lines.push({ message, fields });
  };
  return { lines, info: add, warn: add, error: add, debug: add };
}
