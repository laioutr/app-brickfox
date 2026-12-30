import { describe, expect, it, vi } from 'vitest';
import { createBrickfoxClient } from './brickfox/client';
import { checkConnection } from './checkConnection';
import { createProductrClient } from './productr/client';
import { BRICKFOX_APP, type BrickfoxSettings, settingsIfSet, settingsOf } from './settings';
import { logger } from '../../../test/fakes';

const access = { email: 'connector@example.test', password: 'p"a\\ss' };
const settings: BrickfoxSettings = {
  brickfoxEmail: access.email,
  brickfoxPassword: access.password,
  productrToken: 'prt_x',
  productrFamily: '',
  productrFamilyVariant: '',
  productrPriceList: '',
  productrSalePriceList: '',
  productrRecommendedPriceList: '',
  productrStockSource: '',
  checkoutrToken: '',
  checkoutrOrdersFrom: '',
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** Answers each call in turn and records what was asked. */
function answering(...answers: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const answer = answers.shift();
    if (!answer) throw new TypeError('fetch failed');
    return answer;
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}
const authorizationOf = (init: RequestInit) => new Headers(init.headers).get('authorization');

describe('checkConnection', () => {
  it('signs in and reads one of each side without acknowledging anything at brickfox', async () => {
    const brickfox = answering(json(200, { token: 'jwt' }), json(200, { elements: [], nextCursor: 'c1' }));
    const columns = { priceLists: [{ key: 'eur' }], sources: [{ key: 'default' }], locales: ['de', 'en'] };
    const productr = answering(json(200, columns), json(200, columns));

    const found = await checkConnection(createBrickfoxClient(access, brickfox), createProductrClient('prt_x', productr), settings);

    expect(found).toEqual({ priceLists: 1, stockSources: 1, languages: 2 });
    expect(JSON.parse(String(brickfox.calls[0]!.init.body))).toEqual({ username: access.email, password: access.password });
    expect(new URL(brickfox.calls[1]!.url).searchParams.has('cursor')).toBe(false);
    expect(authorizationOf(brickfox.calls[1]!.init)).toBe('Bearer jwt');
    expect(authorizationOf(productr.calls[0]!.init)).toBe('Bearer prt_x');
  });

  it('refuses an answer without the next cursor: it is not brickfox’s', async () => {
    const brickfox = answering(json(200, { token: 'jwt' }), json(200, {}));
    await expect(checkConnection(createBrickfoxClient(access, brickfox), createProductrClient('x', answering()), settings)).rejects.toThrow(
      'cannot be read'
    );
  });

  /** Productr with one family, one price list and one source, by the path asked for. */
  const productrOf = () =>
    createProductrClient('prt_x', {
      fetcher: (async (url: string | URL | Request) => {
        const path = new URL(String(url)).pathname.split('/v1/api/')[1]!;
        const answers: Record<string, object> = {
          'file-columns': { priceLists: [{ key: 'retail' }], sources: [{ key: 'default' }], locales: ['de'] },
          'price-lists': { lists: [{ id: 'l1', key: 'retail', kind: 'regular', currency: 'EUR', taxIncluded: true }] },
          'families': { families: [{ id: 'f1', key: 'shoes' }] },
          'families/f1': { attributes: [], variants: [{ key: 'bySize', levels: [] }] },
        };
        return json(answers[path] ? 200 : 404, answers[path] ?? {});
      }) as typeof fetch,
    });
  const checkedWith = (named: Partial<BrickfoxSettings>) => {
    const brickfox = answering(json(200, { token: 'jwt' }), json(200, { elements: [], nextCursor: 'c1' }));
    return checkConnection(createBrickfoxClient(access, brickfox), productrOf(), { ...settings, ...named });
  };

  it('accepts settings that name what Productr has', async () => {
    const named = { productrFamily: 'shoes', productrFamilyVariant: 'bySize', productrPriceList: 'retail', productrStockSource: 'default' };
    await expect(checkedWith({ ...named, checkoutrOrdersFrom: '2027-01-15' })).resolves.toMatchObject({ priceLists: 1 });
  });

  it('names every setting that does not fit at once', async () => {
    const failure = await checkedWith({
      productrFamily: 'shoess',
      productrPriceList: 'retial, retale',
      productrSalePriceList: 'retail',
      productrStockSource: 'main',
      checkoutrOrdersFrom: '15.01.2027',
    }).catch((error: Error) => error.message);

    expect(failure).toContain('no family with the key shoess');
    expect(failure).toContain('no price list with the key retial, which the setting Price list');
    expect(failure).toContain('no price list with the key retale');
    expect(failure).toContain('retail in the setting Sale price list is of the kind regular');
    expect(failure).toContain('no stock source with the key main');
    expect(failure).toContain('Orders from is no date');
  });

  it('names a family variant without a family', async () => {
    await expect(checkedWith({ productrFamilyVariant: 'bySize' })).rejects.toThrow('Family variant needs the setting Family');
  });

  it('names a scope the token lacks once, however many reads needed it', async () => {
    const brickfox = answering(json(200, { token: 'jwt' }), json(200, { elements: [], nextCursor: 'c1' }));
    const columns = json(200, { priceLists: [], sources: [], locales: [] });
    const productr = createProductrClient('prt_x', answering(columns, json(403, {}), json(403, {})));
    const named = { ...settings, productrFamily: 'shoes', productrPriceList: 'retail' };
    const failure = await checkConnection(createBrickfoxClient(access, brickfox), productr, named).catch((error: Error) => error.message);
    expect(failure).toBe('The Productr token lacks a scope this app needs.');
  });

  it('names a family variant the family does not have', async () => {
    await expect(checkedWith({ productrFamily: 'shoes', productrFamilyVariant: 'byColor' })).rejects.toThrow(
      'no family variant with the key byColor'
    );
  });
});

describe('the brickfox client', () => {
  it('tries refused credentials once only, so brickfox does not lock the access', async () => {
    const brickfox = answering(json(401, { message: 'Invalid credentials.' }));
    await expect(createBrickfoxClient(access, brickfox).get('orderstatus')).rejects.toThrow('refused the email or the password');
    expect(brickfox.calls).toHaveLength(1);
  });

  it('signs in again once when the token has run out', async () => {
    const brickfox = answering(json(200, { token: 'old' }), json(401, {}), json(200, { token: 'new' }), json(200, { nextCursor: 'c' }));
    await expect(createBrickfoxClient(access, brickfox).get('orderstatus')).resolves.toEqual({ nextCursor: 'c' });
    expect(authorizationOf(brickfox.calls[3]!.init)).toBe('Bearer new');
  });

  it('gives up when brickfox refuses a fresh token too', async () => {
    const brickfox = answering(json(200, { token: 'a' }), json(401, {}), json(200, { token: 'b' }), json(401, {}));
    await expect(createBrickfoxClient(access, brickfox).get('orderstatus')).rejects.toThrow('unexpected answer (401)');
    expect(brickfox.calls).toHaveLength(4);
  });

  it('takes an answer cut off halfway for no answer, never for an empty one', async () => {
    const cutOff = new Response(new ReadableStream({ pull: (stream) => stream.error(new Error('aborted')) }));
    const brickfox = answering(json(200, { token: 'jwt' }), cutOff);
    await expect(createBrickfoxClient(access, brickfox).get('orderstatus')).rejects.toThrow('did not answer');
  });

  it.each([
    [422, {}, 'set up no sales channel'],
    [404, {}, 'does not know the sales channel'],
    [409, { reason: 'gates_not_supported' }, 'holds back the order status'],
    [502, {}, 'not available'],
    [302, {}, 'unexpected answer'],
  ])('says what a %i means', async (status, body, words) => {
    const brickfox = answering(json(200, { token: 'jwt' }), json(status, body));
    await expect(createBrickfoxClient(access, brickfox).get('orderstatus')).rejects.toThrow(words);
  });

  it('never names the password where brickfox does not answer', async () => {
    const failure = await createBrickfoxClient(access, answering())
      .get('orderstatus')
      .catch((error: Error) => error);
    expect(String(failure)).toContain('did not answer');
    expect(String(failure)).not.toContain(access.password);
  });
});

describe('the Productr client', () => {
  it.each([
    [401, 'refused the token'],
    [403, 'lacks a scope'],
    [500, 'unexpected answer'],
  ])('says what a %i means', async (status, words) => {
    await expect(createProductrClient('x', answering(json(status, {}))).fileColumns()).rejects.toThrow(words);
  });

  it('refuses an answer that is not a list of columns', async () => {
    await expect(createProductrClient('x', answering(json(200, {}))).fileColumns()).rejects.toThrow('cannot be read');
    await expect(createProductrClient('x', answering(new Response('<html>'))).fileColumns()).rejects.toThrow('cannot be read');
  });

  it('says so where Productr does not answer', async () => {
    await expect(createProductrClient('x', answering()).fileColumns()).rejects.toThrow('did not answer');
  });
});

describe('settingsOf', () => {
  it('names every setting that is missing', () => {
    const config = { [BRICKFOX_APP]: { brickfoxEmail: 'a@example.test', brickfoxPassword: '', productrToken: '' } };
    expect(() => settingsOf(config)).toThrow('Not set: brickfox password, Productr token.');
    expect(() => settingsOf({})).toThrow('brickfox email, brickfox password, Productr token');
  });
});

describe('settingsIfSet', () => {
  it('fails no scheduled run of an app that is not set up, and says what is missing', () => {
    const log = logger();
    expect(settingsIfSet({ [BRICKFOX_APP]: { ...settings, brickfoxEmail: '', brickfoxPassword: '', productrToken: '' } }, log)).toBeUndefined();
    expect(log.lines.map(({ message }) => message)).toEqual([expect.stringContaining('the app is not set up')]);
  });

  it('fails where a part of the access is missing, so a shop in use does not stop unnoticed', () => {
    expect(() => settingsIfSet({ [BRICKFOX_APP]: { ...settings, productrToken: '' } }, logger())).toThrow('Not set: Productr token.');
  });

  it('hands over the settings once the access is there', () => {
    const log = logger();
    expect(settingsIfSet({ [BRICKFOX_APP]: settings }, log)).toEqual(settings);
    expect(log.lines).toEqual([]);
  });
});
