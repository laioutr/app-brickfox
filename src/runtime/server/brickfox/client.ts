import { BrickfoxError } from './brickfoxError';
import { BrickfoxTimeout } from './brickfoxTimeout';
import type { RefusedAccess } from './refusedAccess';

/** brickfox's connect service. One access belongs to one sales channel there. */
export const BRICKFOX_URL = 'https://connect.bb2.brickfox.io';

/** brickfox answers a slow request itself with a 502 after about 30 seconds and asks callers to wait at least 60. */
const TIMEOUT_MS = 60_000;

export interface BrickfoxAccess {
  email: string;
  password: string;
}

export interface BrickfoxClient {
  /** Reads one of the sales channel's lists, such as `orderstatus`. */
  get(list: string, query?: Record<string, string>): Promise<Record<string, unknown>>;
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

function objectOf(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The channel's order status asks for a carrier mapping or an invoice number first. */
const STATUS_BLOCKED = 'gates_not_supported';

function refusalOf({ status, body }: Answer): BrickfoxError {
  if (status === 404)
    return new BrickfoxError('brickfox does not know the sales channel of this access. Ask brickfox support to check it.');
  if (status === 422)
    return new BrickfoxError('brickfox has set up no sales channel for this access. Ask brickfox support to connect one.');
  if (status === 409 && body.reason === STATUS_BLOCKED) {
    return new BrickfoxError(
      'brickfox holds back the order status until carriers or invoice numbers are mapped. Ask brickfox support to switch that off for this channel.'
    );
  }
  if (status === 502 || status === 504) return new BrickfoxTimeout(`brickfox is not available right now (${status}). Try again later.`);
  if (status === 429 || status >= 500) return new BrickfoxError(`brickfox is not available right now (${status}). Try again later.`);
  return new BrickfoxError(`brickfox gave an unexpected answer (${status}).`);
}

export function createBrickfoxClient(
  access: BrickfoxAccess,
  { signal, fetcher = fetch, refused }: { signal?: AbortSignal; fetcher?: typeof fetch; refused?: RefusedAccess } = {}
): BrickfoxClient {
  let token: string | undefined;

  async function ask(path: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<Answer> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const response = await fetcher(new URL(path, BRICKFOX_URL), {
        ...init,
        // A followed redirect would carry the password or the token to another address.
        redirect: 'manual',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      // Read here, so an answer cut off by the time limit or a stopped run is no empty answer.
      return { status: response.status, body: objectOf(await response.text()) };
    } catch {
      signal?.throwIfAborted();
      if (timeout.aborted) throw new BrickfoxTimeout('brickfox did not answer. Try again later.');
      throw new BrickfoxError('brickfox did not answer. Try again later.');
    }
  }

  async function signIn(): Promise<string> {
    if (refused?.has(access)) {
      throw new BrickfoxError(
        'brickfox refused the email or the password before, so they are not sent again. Correct them and deploy, or run check-connection.'
      );
    }
    const answer = await ask('/api/login_check', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ username: access.email, password: access.password }),
    });
    if (answer.status === 401) {
      refused?.add(access);
      throw new BrickfoxError('brickfox refused the email or the password.');
    }
    if (answer.status !== 200) throw refusalOf(answer);
    if (typeof answer.body.token !== 'string' || answer.body.token === '') throw refusalOf(answer);
    return answer.body.token;
  }

  return {
    async get(list, query = {}) {
      const path = `/api/saleschannel/${list}?${new URLSearchParams(query)}`;
      const read = async () => {
        token ??= await signIn();
        return ask(path, { method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${token}` } });
      };
      let answer = await read();
      if (answer.status === 401) {
        // A token lasts about an hour, so a long run outlives it.
        token = undefined;
        answer = await read();
      }
      if (answer.status !== 200) throw refusalOf(answer);
      return answer.body;
    },
  };
}
