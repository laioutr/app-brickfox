import { expect, it } from 'vitest';
import { createBrickfoxClient } from './client';
import { RefusedAccess } from './refusedAccess';

it('sends a refused password again only once a person checks, or with another password', async () => {
  let signIns = 0;
  const fetcher = (async () => {
    signIns += 1;
    return new Response('{}', { status: 401 });
  }) as typeof fetch;
  const refused = new RefusedAccess();
  const access = { email: 'connector@example.test', password: 'wrong' };
  const read = (password = access.password) => createBrickfoxClient({ ...access, password }, { fetcher, refused }).get('categories');

  await expect(read()).rejects.toThrow('refused the email or the password.');
  await expect(read()).rejects.toThrow('not sent again');
  expect(signIns).toBe(1);
  await expect(read('other')).rejects.toThrow('refused the email or the password.');
  expect(signIns).toBe(2);
  refused.forget(access);
  await expect(read()).rejects.toThrow('refused the email or the password.');
  expect(signIns).toBe(3);
});
