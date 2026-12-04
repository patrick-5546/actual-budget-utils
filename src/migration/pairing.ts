/** A transaction from one account's point of view, before it becomes an Actual transaction. */
export interface SourceRow {
  /** Stable id used in the review files: `ff:<journal id>` or `raw:<file>:<row>`. */
  id: string;
  source: 'firefly' | 'raw';
  /** Actual account name. */
  account: string;
  date: string;
  /** Signed cents: negative is money leaving the account. */
  amount: number;
  /** The bank's description, kept as Actual's imported payee. */
  description: string;
  notes: string | null;
  fireflyCategory: string | null;
  importedId: string | null;
  /** Raw rows: the Actual account on the other side of a move between your own accounts. */
  transferTo?: string;
  openingBalance?: boolean;
}

export interface TransferPair {
  out: SourceRow;
  in: SourceRow;
}

const DAY_MS = 86_400_000;
export const daysBetween = (a: string, b: string): number =>
  Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;

/**
 * Pair Firefly's two-sided transfers: money leaving a cash account (paying a
 * card, moving savings, funding PayPal) with the same amount arriving in a
 * different account within `windowDays`. Closest dates pair first, and each
 * row pairs at most once. Card refunds and reimbursements also sat in
 * Firefly's Transfers category, so money leaving a card never pairs.
 */
export function pairTransfers(
  rows: readonly SourceRow[],
  isCashAccount: (account: string) => boolean,
  windowDays: number,
): { pairs: TransferPair[]; unpaired: SourceRow[] } {
  const outs = rows.filter((r) => r.amount < 0 && isCashAccount(r.account));
  const ins = rows.filter((r) => r.amount > 0);
  const candidates: { out: SourceRow; in: SourceRow; gap: number }[] = [];
  for (const out of outs) {
    for (const incoming of ins) {
      if (incoming.amount !== -out.amount || incoming.account === out.account) {
        continue;
      }
      const gap = daysBetween(out.date, incoming.date);
      if (gap <= windowDays) {
        candidates.push({ out, in: incoming, gap });
      }
    }
  }
  candidates.sort(
    (a, b) =>
      a.gap - b.gap || a.out.date.localeCompare(b.out.date) || a.out.id.localeCompare(b.out.id),
  );
  const used = new Set<string>();
  const pairs: TransferPair[] = [];
  for (const candidate of candidates) {
    if (used.has(candidate.out.id) || used.has(candidate.in.id)) {
      continue;
    }
    used.add(candidate.out.id);
    used.add(candidate.in.id);
    pairs.push({ out: candidate.out, in: candidate.in });
  }
  pairs.sort((a, b) => a.out.date.localeCompare(b.out.date) || a.out.id.localeCompare(b.out.id));
  return { pairs, unpaired: rows.filter((r) => !used.has(r.id)) };
}
