import { expect, it } from 'vitest';
import { orderNumbersIn } from './orderNumbers';

it('reads order numbers with commas between them', () => {
  expect(orderNumbersIn(' 1001, 1002,,A 3 ,')).toEqual(['1001', '1002', 'A 3']);
  expect(orderNumbersIn()).toEqual([]);
});
