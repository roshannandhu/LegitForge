/** Decimal input is converted once; every subsequent monetary operation uses integers. */
export function currencyExponent(currency: string): number {
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid currency code');
  const exponent = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  if (exponent == null || exponent > 3) throw new Error('Unsupported currency precision');
  return exponent;
}

export function assertMinor(amount: number): number {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('Money must be a non-negative safe integer');
  return amount;
}

export function toMinor(amount: number, currency = 'INR'): number {
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Invalid monetary amount');
  const exponent = currencyExponent(currency);
  const decimal = String(amount);
  if (!/^\d+(?:\.\d+)?$/.test(decimal)) throw new Error('Unsupported monetary precision');
  const [whole, fraction = ''] = decimal.split('.');
  if (fraction.length > exponent) throw new Error('Monetary precision exceeds currency precision');
  return assertMinor(Number(BigInt(whole) * BigInt(10) ** BigInt(exponent) + BigInt(fraction.padEnd(exponent, '0') || '0')));
}

export function sumMinor(amounts: number[]): number {
  return amounts.reduce((sum, amount) => assertMinor(sum + assertMinor(amount)), 0);
}

export function taxMinor(subtotal: number, basisPoints: number): number {
  assertMinor(subtotal);
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints > 10000) throw new Error('Invalid tax basis points');
  return assertMinor(Number((BigInt(subtotal) * BigInt(basisPoints) + BigInt(5000)) / BigInt(10000)));
}

export function rateBasisPoints(rate: number): number {
  const points = Math.round(rate * 10000);
  if (!Number.isFinite(rate) || Math.abs(rate * 10000 - points) > 1e-8 || points < 0 || points > 10000) throw new Error('Invalid tax rate');
  return points;
}

export function formatCurrency(amount: number, currency = 'INR', unit: 'major' | 'minor' = 'major'): string {
  const value = unit === 'minor' ? assertMinor(amount) / 10 ** currencyExponent(currency) : amount;
  const formatted = new Intl.NumberFormat('en-IN', { maximumFractionDigits: currencyExponent(currency) }).format(value);
  return currency === 'INR' ? `₹${formatted}` : `${currency} ${formatted}`;
}
