import { z } from 'zod';
import { fireflyEnv } from '../config.ts';
import { FireflyClient } from '../firefly/client.ts';
import { type FireflySnapshot, SNAPSHOT_PATH, writeSnapshot } from '../firefly/snapshot.ts';
import { countLines, facts, print } from '../util/output.ts';

const RawAccount = z.object({
  id: z.string(),
  attributes: z.object({
    name: z.string(),
    type: z.string(),
    account_role: z.string().nullish(),
    currency_code: z.string().nullish(),
    active: z.boolean(),
    current_balance: z.string().nullish(),
  }),
});

const RawGroup = z.object({
  id: z.string(),
  attributes: z.object({
    transactions: z.array(
      z.object({
        transaction_journal_id: z.string(),
        type: z.string(),
        date: z.string(),
        book_date: z.string().nullish(),
        amount: z.string(),
        currency_code: z.string(),
        description: z.string(),
        source_id: z.string().nullish(),
        source_name: z.string().nullish(),
        destination_id: z.string().nullish(),
        destination_name: z.string().nullish(),
        category_name: z.string().nullish(),
        budget_name: z.string().nullish(),
        notes: z.string().nullish(),
        external_id: z.string().nullish(),
        tags: z.array(z.string()).nullish(),
      }),
    ),
  }),
});

const RawNamed = z.object({ id: z.string(), attributes: z.object({ name: z.string() }) });
const RawLimit = z.object({
  attributes: z.object({
    start: z.string(),
    end: z.string(),
    amount: z.string(),
    currency_code: z.string().nullish(),
  }),
});
const RawRulePart = z.object({
  type: z.string(),
  value: z.string().nullish(),
  active: z.boolean().optional(),
});
const RawRule = z.object({
  attributes: z.object({
    title: z.string(),
    rule_group_id: z.union([z.string(), z.number()]),
    active: z.boolean(),
    strict: z.boolean(),
    stop_processing: z.boolean(),
    triggers: z.array(RawRulePart),
    actions: z.array(RawRulePart),
  }),
});
const RawRuleGroup = z.object({ id: z.string(), attributes: z.object({ title: z.string() }) });
const RawAbout = z.object({ data: z.object({ version: z.string() }) });

/** Copy everything the migration needs from Firefly III into migration/firefly/snapshot.json. */
export async function fireflyExport(): Promise<void> {
  const client = new FireflyClient(fireflyEnv());
  const about = RawAbout.parse(await client.get('about'));

  const accounts = z
    .array(RawAccount)
    .parse(await client.all('accounts', { type: 'all' }))
    .map(({ id, attributes: a }) => ({
      id,
      name: a.name,
      type: a.type,
      role: a.account_role ?? null,
      currency: a.currency_code ?? null,
      active: a.active,
      currentBalance: a.current_balance ?? null,
    }));

  const splits = z
    .array(RawGroup)
    .parse(await client.all('transactions', { type: 'all' }))
    .flatMap((group) =>
      group.attributes.transactions.map((s) => ({
        groupId: group.id,
        journalId: s.transaction_journal_id,
        type: s.type,
        date: s.date.slice(0, 10),
        bookDate: s.book_date ? s.book_date.slice(0, 10) : null,
        amount: s.amount,
        currency: s.currency_code,
        description: s.description,
        sourceId: s.source_id ?? null,
        sourceName: s.source_name ?? null,
        destinationId: s.destination_id ?? null,
        destinationName: s.destination_name ?? null,
        category: s.category_name ?? null,
        budget: s.budget_name ?? null,
        notes: s.notes ?? null,
        externalId: s.external_id ?? null,
        tags: s.tags ?? [],
      })),
    );

  const categories = z
    .array(RawNamed)
    .parse(await client.all('categories'))
    .map((c) => c.attributes.name);

  const budgets = [];
  for (const budget of z.array(RawNamed).parse(await client.all('budgets'))) {
    const limits = z
      .array(RawLimit)
      .parse(
        await client.all(`budgets/${budget.id}/limits`, { start: '2000-01-01', end: '2100-12-31' }),
      )
      .map(({ attributes: l }) => ({
        start: l.start.slice(0, 10),
        end: l.end.slice(0, 10),
        amount: l.amount,
        currency: l.currency_code ?? null,
      }));
    budgets.push({ id: budget.id, name: budget.attributes.name, limits });
  }

  const groupTitles = new Map(
    z
      .array(RawRuleGroup)
      .parse(await client.all('rule-groups'))
      .map((g) => [g.id, g.attributes.title]),
  );
  const rules = z
    .array(RawRule)
    .parse(await client.all('rules'))
    .map(({ attributes: r }) => ({
      group: groupTitles.get(String(r.rule_group_id)) ?? String(r.rule_group_id),
      title: r.title,
      active: r.active,
      strict: r.strict,
      stopProcessing: r.stop_processing,
      triggers: r.triggers.map((t) => ({
        type: t.type,
        value: t.value ?? null,
        active: t.active ?? true,
      })),
      actions: r.actions.map((a) => ({
        type: a.type,
        value: a.value ?? null,
        active: a.active ?? true,
      })),
    }));

  const snapshot: FireflySnapshot = {
    exportedAt: new Date().toISOString(),
    fireflyVersion: about.data.version,
    accounts,
    splits,
    categories,
    budgets,
    rules,
  };
  writeSnapshot(snapshot);
  const byType = new Map<string, number>();
  for (const split of splits) {
    byType.set(split.type, (byType.get(split.type) ?? 0) + 1);
  }
  print(
    `Wrote ${SNAPSHOT_PATH}`,
    facts([
      ['Firefly III', about.data.version],
      ['Accounts', String(accounts.length)],
      ['Splits', countLines(byType)],
      ['Categories', String(categories.length)],
      ['Budgets', String(budgets.length)],
      ['Rules', String(rules.length)],
    ]),
  );
}
