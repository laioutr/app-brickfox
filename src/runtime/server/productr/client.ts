/** Productr's public API. */
export const PRODUCTR_URL = 'https://api.laioutr.cloud/pim/v1/api';

const TIMEOUT_MS = 30_000;

export class ProductrError extends Error {
  override name = 'ProductrError';
}

/** What a column of an import may be in this project. */
export interface FileColumns {
  priceLists: { key: string }[];
  sources: { key: string }[];
  locales: string[];
}

export interface ProductrClient {
  fileColumns(): Promise<FileColumns>;
}

const unreadable = () => new ProductrError('Productr gave an answer that cannot be read.');

export function createProductrClient(
  token: string,
  { signal, fetcher = fetch }: { signal?: AbortSignal; fetcher?: typeof fetch } = {}
): ProductrClient {
  async function get(path: string): Promise<Record<string, unknown>> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    let response: Response;
    let text: string;
    try {
      response = await fetcher(`${PRODUCTR_URL}/${path}`, {
        headers: { accept: 'application/json', authorization: `Bearer ${token}` },
        redirect: 'manual',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      text = await response.text();
    } catch {
      signal?.throwIfAborted();
      throw new ProductrError('Productr did not answer. Try again later.');
    }
    if (response.status === 401) throw new ProductrError('Productr refused the token: it is wrong, revoked or expired. Issue a new one.');
    if (response.status === 403) throw new ProductrError('The Productr token lacks a scope this app needs.');
    if (response.status !== 200) throw new ProductrError(`Productr gave an unexpected answer (${response.status}).`);
    try {
      return Object(JSON.parse(text)) as Record<string, unknown>;
    } catch {
      throw unreadable();
    }
  }

  return {
    async fileColumns() {
      const { priceLists, sources, locales } = await get('file-columns');
      if (![priceLists, sources, locales].every(Array.isArray)) throw unreadable();
      return { priceLists, sources, locales } as FileColumns;
    },
  };
}
