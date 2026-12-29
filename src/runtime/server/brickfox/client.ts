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

/** What became of an order: made, there already, made as faulty, or not made. */
export type OrderOutcome = 'imported' | 'duplicate' | 'faulty' | 'notCreated';

/** What the channel says of a status it was handed. */
export interface StatusReport {
  type: 'info' | 'warning' | 'error';
  /** The order's number. */
  externalEntityId: string;
  message: string;
}

/** What the channel did with a product or a variant it was handed. */
export interface ProductReport {
  type: 'info' | 'warning' | 'error' | 'consequentialError';
  action: 'productExport' | 'variationExport';
  /** brickfox's id of it. */
  externalEntityId: string;
  /** The channel's id of it, which brickfox stores as the id it knows it by. */
  salesChannelEntityId?: string;
  code?: string;
  message: string;
}

export interface BrickfoxClient {
  /** Reads one of the sales channel's lists, such as `orderstatus`. */
  get(list: string, query?: Record<string, string>): Promise<Record<string, unknown>>;
  /** Hands over one order. The same number again is a duplicate, so it is safe after a lost answer. */
  sendOrder(order: object): Promise<OrderOutcome>;
  /** Shows in brickfox's log of each order what became of its status. At most 500 in a call, as below. */
  reportStatus(reports: readonly StatusReport[]): Promise<void>;
  /** Shows at each product and variant in brickfox what became of it. */
  reportProducts(reports: readonly ProductReport[]): Promise<void>;
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

function bodyOf(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The channel's order status asks for a carrier mapping or an invoice number first. */
const STATUS_BLOCKED = 'gates_not_supported';

/** Extras switched on for the channel keep it from importing orders. */
const IMPORT_BLOCKED = 'blocked_by_extras';
const ORDERS_BLOCKED = 'Extras of the channel block the import of orders. Ask brickfox support to switch them off.';
const ORDERS_NOT_POSSIBLE =
  'brickfox cannot take orders right now. The next run tries again; if it stays so, ask brickfox support whether the import of orders is switched on for this channel.';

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
      return { status: response.status, body: bodyOf(await response.text()) };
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

  /** One call as the signed-in access. */
  async function asSignedIn(method: string, path: string, body?: object): Promise<Answer> {
    const send = async () => {
      token ??= await signIn();
      return ask(`/api/saleschannel/${path}`, {
        method,
        headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...(body && { 'content-type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
      });
    };
    const answer = await send();
    if (answer.status !== 401) return answer;
    // A token lasts about an hour, so a long run outlives it.
    token = undefined;
    return send();
  }

  async function sendReports(path: string, reports: readonly object[]) {
    const answer = await asSignedIn('POST', path, { elements: reports });
    // It names the place and the field, by which the fault is found.
    if (answer.status === 400) throw new BrickfoxError(`brickfox refused reports: ${String(answer.body.message).slice(0, 200)}`);
    if (answer.status !== 200 && answer.status !== 202) throw refusalOf(answer);
  }

  return {
    async get(list, query = {}) {
      const answer = await asSignedIn('GET', `${list}?${new URLSearchParams(query)}`);
      if (answer.status !== 200) throw refusalOf(answer);
      return answer.body;
    },
    async sendOrder(order) {
      const answer = await asSignedIn('POST', 'orders', { elements: [order] });
      const { status, body } = answer;
      if (status === 409) throw new BrickfoxError(body.reason === IMPORT_BLOCKED ? ORDERS_BLOCKED : ORDERS_NOT_POSSIBLE);
      // Refused for what is in this one order; a 422 without a result is about the access.
      if (status === 400 || status === 413 || (status === 422 && body.fileRejected === true)) return 'notCreated';
      // Open whether brickfox has it, and perhaps because of this one order.
      if (status >= 500) throw new BrickfoxTimeout(`brickfox failed on an order (${status}).`);
      if (status !== 200) throw refusalOf(answer);
      if (Number(body.failed) > 0) return 'faulty';
      if (Number(body.notCreated) > 0 || body.fileRejected === true) return 'notCreated';
      if (Number(body.imported) > 0) return 'imported';
      if (Number(body.duplicates) > 0) return 'duplicate';
      throw new BrickfoxError('brickfox did not say what became of an order.');
    },
    reportStatus: (reports) =>
      sendReports(
        'orderstatus/report',
        reports.map((report) => ({ action: 'orderStatusExport', ...report }))
      ),
    reportProducts: (reports) => sendReports('products/report', reports),
  };
}
