/** The order numbers a person typed, with commas between them. */
export const orderNumbersIn = (text = '') => text.split(',').flatMap((number) => number.trim() || []);
