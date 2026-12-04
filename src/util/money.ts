/**
 * Money helpers. Actual stores amounts as integer cents ("amount" in the API
 * docs: the value multiplied by 100), so every parser converts to cents with
 * exact integer arithmetic instead of floating point.
 */

/**
 * Parse a decimal amount such as `1,234.56`, `-12.5`, `$3.00`, `(4.00)` or
 * Firefly's `12.500000000000` to signed integer cents, rounding half away from
 * zero at the cent.
 */
export function parseCents(value: string): number {
  let body = value.trim().replace(/[$,\s]/g, '');
  let negative = false;
  if (body.startsWith('(') && body.endsWith(')')) {
    negative = true;
    body = body.slice(1, -1);
  }
  if (body.startsWith('-')) {
    negative = !negative;
    body = body.slice(1);
  } else if (body.startsWith('+')) {
    body = body.slice(1);
  }
  const match = /^(\d*)(?:\.(\d*))?$/.exec(body);
  const whole = match?.[1] ?? '';
  const fraction = match?.[2] ?? '';
  if (!match || (whole === '' && fraction === '')) {
    throw new Error(`Invalid amount ${JSON.stringify(value)}`);
  }
  const scaled = BigInt(`${whole}${fraction}` || '0');
  const scale = 10n ** BigInt(fraction.length);
  const cents = (scaled * 200n + scale) / (2n * scale);
  const result = Number(cents);
  return negative && result !== 0 ? -result : result;
}

/** Format integer cents as a plain decimal string, e.g. `-1234` → `-12.34`. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
