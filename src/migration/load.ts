import * as api from '@actual-app/api';
import type { Dataset } from './dataset.ts';
import type { RuleSpec } from './rules.ts';

type NewTransaction = Parameters<typeof api.addTransactions>[1][number] & { id: string };
type NewRule = Parameters<typeof api.createRule>[0];

/** True when the open budget has no accounts and no transactions yet. */
export async function budgetIsEmpty(): Promise<boolean> {
  return (await api.getAccounts()).length === 0;
}

/**
 * Write a dataset into the open, empty budget: categories, accounts,
 * transactions (with linked transfers), closed accounts, budgets and rules.
 */
export async function loadDataset(
  dataset: Dataset,
  rules: readonly RuleSpec[],
  log: (message: string) => void,
): Promise<void> {
  // Categories: replace Actual's default expense groups, keep its income group.
  const groups = await api.getCategoryGroups();
  const income = groups.find((g) => g.is_income);
  if (!income) {
    throw new Error("The budget has no income category group; it isn't a fresh Actual budget");
  }
  for (const group of groups.filter((g) => !g.is_income)) {
    await api.deleteCategoryGroup(group.id);
  }
  const categoryIds = new Map((income.categories ?? []).map((c) => [c.name, c.id]));
  for (const name of dataset.incomeCategories) {
    if (!categoryIds.has(name)) {
      categoryIds.set(
        name,
        await api.createCategory({ name, group_id: income.id, is_income: true }),
      );
    }
  }
  for (const group of dataset.categoryGroups) {
    const groupId = await api.createCategoryGroup({ name: group.name });
    for (const name of group.categories) {
      categoryIds.set(name, await api.createCategory({ name, group_id: groupId }));
    }
  }
  const categoryId = (name: string): string => {
    const id = categoryIds.get(name);
    if (!id) {
      throw new Error(`Category ${JSON.stringify(name)} wasn't created`);
    }
    return id;
  };
  log(`created ${categoryIds.size} categories`);

  const groupIds = new Map<string, string>();
  const accountIds = new Map<string, string>();
  for (const account of dataset.accounts) {
    let groupId = groupIds.get(account.group);
    if (!groupId) {
      groupId = await api.createAccountGroup({ name: account.group });
      groupIds.set(account.group, groupId);
    }
    accountIds.set(
      account.name,
      await api.createAccount(
        { name: account.name, offbudget: account.offBudget, account_group_id: groupId },
        0,
      ),
    );
  }
  const accountId = (name: string): string => {
    const id = accountIds.get(name);
    if (!id) {
      throw new Error(`Account ${JSON.stringify(name)} wasn't created`);
    }
    return id;
  };
  log(`created ${accountIds.size} accounts`);

  const transferPayees = new Map(
    (await api.getPayees()).flatMap((p) => (p.transfer_acct ? [[p.transfer_acct, p.id]] : [])),
  );
  const transferPayee = (account: string): string => {
    const id = transferPayees.get(accountId(account));
    if (!id) {
      throw new Error(`Account ${account} has no transfer payee`);
    }
    return id;
  };
  for (const account of dataset.accounts) {
    const transactions: NewTransaction[] = dataset.transactions
      .filter((t) => t.account === account.name)
      .map((t) => ({
        id: t.id,
        date: t.date,
        amount: t.amount,
        ...(t.transferAccount
          ? { payee: transferPayee(t.transferAccount), transfer_id: t.transferId ?? undefined }
          : { payee_name: t.payee ?? undefined }),
        ...(t.category ? { category: categoryId(t.category) } : {}),
        ...(t.splits
          ? {
              subtransactions: t.splits.map((part) => ({
                amount: part.amount,
                category: categoryId(part.category),
              })),
            }
          : {}),
        ...(t.importedPayee ? { imported_payee: t.importedPayee } : {}),
        ...(t.notes ? { notes: t.notes } : {}),
        ...(t.importedId ? { imported_id: t.importedId } : {}),
        cleared: true,
      }));
    if (transactions.length > 0) {
      await api.addTransactions(accountId(account.name), transactions);
    }
  }
  log(`added ${dataset.transactions.length} transactions`);

  for (const account of dataset.accounts.filter((a) => a.closed)) {
    await api.closeAccount(accountId(account.name));
  }

  await applyBudgets(dataset, log);

  const payeeIds = new Map((await api.getPayees()).map((p) => [p.name.toLowerCase(), p.id]));
  const payeeId = (value: string): string => {
    if (value.startsWith('transfer:')) {
      return transferPayee(value.slice('transfer:'.length));
    }
    const id = payeeIds.get(value.toLowerCase());
    if (!id) {
      throw new Error(`Payee ${JSON.stringify(value)} doesn't exist for a rule`);
    }
    return id;
  };
  for (const rule of rules) {
    const resolved = {
      stage: rule.stage,
      conditionsOp: rule.conditionsOp,
      conditions: rule.conditions.map((c) => ({
        field: c.field,
        op: c.op,
        value:
          c.field === 'account'
            ? accountId(c.value)
            : c.field === 'payee'
              ? payeeId(c.value)
              : c.value,
      })),
      actions: rule.actions.map((a) => ({
        op: 'set',
        field: a.field,
        value: a.field === 'category' ? categoryId(a.value) : payeeId(a.value),
      })),
    } as unknown as NewRule;
    await api.createRule(resolved);
  }
  log(`created ${rules.length} rules`);
}

/**
 * Set the budget type, every month's budget amounts and the rollover flags.
 * Running it again on a loaded budget re-applies them, e.g. after changing
 * the budget type, since Actual keeps each type's amounts separately.
 */
export async function applyBudgets(
  dataset: Dataset,
  log: (message: string) => void,
): Promise<void> {
  if (((await api.getPreferences()).budgetType ?? 'envelope') !== dataset.budgetType) {
    await api.setPreference('budgetType', dataset.budgetType);
    log(`switched to ${dataset.budgetType} budgeting`);
  }
  const categoryIds = new Map((await api.getCategories()).map((c) => [c.name, c.id]));
  const categoryId = (name: string): string => {
    const id = categoryIds.get(name);
    if (!id) {
      throw new Error(`The budget has no category named ${JSON.stringify(name)}`);
    }
    return id;
  };
  // One at a time: on a synced budget, batchBudgetUpdates returns before its
  // changes are applied, and the first real load lost a month of them.
  for (const budget of dataset.budgets) {
    await api.setBudgetAmount(budget.month, categoryId(budget.category), budget.amount);
  }
  log(`set ${dataset.budgets.length} monthly budget amounts`);

  // A flag set for a month also applies to every later month.
  const [firstMonth] = await api.getBudgetMonths();
  if (firstMonth) {
    for (const name of dataset.rolloverCategories) {
      await api.setBudgetCarryover(firstMonth, categoryId(name), true);
    }
    if (dataset.rolloverFrom) {
      for (const name of rolloverFromCategories(dataset)) {
        await api.setBudgetCarryover(firstMonth, categoryId(name), false);
        await api.setBudgetCarryover(dataset.rolloverFrom, categoryId(name), true);
      }
    }
  }
}

/** The categories that start rolling over at rolloverFrom: the budgeted ones. */
export const rolloverFromCategories = (dataset: Dataset): string[] =>
  [...new Set(dataset.budgets.map((b) => b.category))].filter(
    (name) => !dataset.rolloverCategories.includes(name),
  );
