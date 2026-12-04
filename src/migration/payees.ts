/**
 * Payee keys group a bank's raw descriptions of one merchant ("STARBUCKS #123
 * SEATTLE WA", "STARBUCKS #456 BELLEVUE WA" → "STARBUCKS") by dropping store
 * numbers, reference codes and what follows them. config/payees.csv maps each
 * key to a clean payee name; both the migration and the importer use it.
 */
export function payeeKey(description: string): string {
  let text = description
    .toUpperCase()
    .replace(/&AMP;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  // "AMAZON MKTPL*AB12C3", "LYFT *2 RIDES": cut a starred code that contains a digit.
  text = text.replace(/\s*\*\s*\S*\d.*$/, '');
  // "COSTCO WHSE #1225 REDMOND WA", "ARCO#07060": cut a store number.
  text = text.replace(/\s*#\s*\d.*$/, '');
  // "VENMO-PAYMENT-1046616693517", "ACCTVERIFY-LD0C8F68B": drop hyphenated codes.
  text = text.replace(/-[A-Z0-9]*\d[A-Z0-9]*/g, '');
  const tokens = text.split(' ');
  const firstWithDigit = tokens.findIndex((token) => /\d/.test(token));
  if (firstWithDigit > 0) {
    tokens.length = firstWithDigit;
  } else if (firstWithDigit === 0) {
    tokens.length = 1;
  }
  const key = tokens
    .join(' ')
    .replace(/[\s\-_.,:;/]+$/, '')
    .trim();
  return key || description.toUpperCase().trim();
}

/** "PUGET SOUND ENERGY INC" → "Puget Sound Energy Inc": a readable fallback name. */
export function titleCase(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(^|[\s\-/(&])([a-z])/g, (_, before: string, letter: string) => before + letter.toUpperCase());
}
