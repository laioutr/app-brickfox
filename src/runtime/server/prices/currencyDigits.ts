/**
 * The digits of a currency's minor unit as ISO 4217 has them, and Productr with it. `Intl` tells how many a reader is shown,
 * which is none for HUF.
 */
const OTHER_DIGITS = new Map<string, number>([
  ...'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF'.split(' ').map((code) => [code, 0] as const),
  ...'BHD IQD JOD KWD LYD OMR TND'.split(' ').map((code) => [code, 3] as const),
  ...'CLF UYW'.split(' ').map((code) => [code, 4] as const),
]);

const digitsOf = (currency: string) => OTHER_DIGITS.get(currency) ?? 2;

/** An amount in minor units, rounded; shifted as a text, since 1.005 times 100 is less than 100.5. */
export const minorUnitsOf = (amount: number, currency: string) => Math.round(Number(`${amount.toFixed(8)}e${digitsOf(currency)}`));

/** Minor units as brickfox writes an amount. */
export const amountOf = (minorUnits: number, currency: string) => Number(amountCell(minorUnits, currency));

/** Minor units as a cell of an import. */
export const amountCell = (minorUnits: number, currency: string) => {
  const digits = digitsOf(currency);
  return (minorUnits / 10 ** digits).toFixed(digits);
};
