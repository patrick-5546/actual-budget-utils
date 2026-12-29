# actual-budget-utils

Scripts for a self-hosted [Actual Budget](https://actualbudget.org/): a
one-time migration of the Firefly III history, a bank CSV importer, LLM
category guessing, and a yearly budget summary. They use the official
[`@actual-app/api`](https://actualbudget.org/docs/api/) package, which works
on a local, decrypted copy of the budget and syncs it with the server.

## Setup

```sh
mise trust && make setup                 # Node and the lint tools, then npm ci
cp .env.example .env && chmod 600 .env   # then fill it in
node src/cli.ts doctor                   # checks the settings below
```

### `.env`

| Variable                             | What it is                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| `ACTUAL_SERVER_URL`                  | The Actual server's URL.                                                              |
| `ACTUAL_API`                         | A budget-scoped API key: in the budget, **Settings → General → Security → API keys**. |
| `ACTUAL_KEY`                         | The budget's end-to-end encryption password. Keep a copy in a password manager.       |
| `ACTUAL_SYNC_ID`                     | The budget's sync ID: **Settings → Show advanced settings → Sync ID**.                |
| `FIREFLY_III_URL`, `FIREFLY_III_PAT` | Only for the one-time migration.                                                      |

The LLM commands use the signed-in [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli)
account.

### Private configuration

Everything under `config/` except the `*.example.*` files is gitignored, as
is `migration/`; none of it may be committed.

- `config/accounts.json` maps each bank file's account key to an Actual
  account. Keys are `<bank>` or `<bank>:<id>`, where the id is a card's last
  four digits (Chase, from the file name; Capital One, from `Card No.`) or a
  Wealthfront account name. A Wealthfront `Transfer` row whose description
  is a mapped key (an investment account) imports as a transfer; other
  `Transfer` rows move money between cash-account categories and are
  skipped. PayPal's moves to PayPal Savings use `paypal:savings`. Under
  `categories`, a key can get a category that every new row from it is
  given, whatever the rules say, e.g. an authorized user's card whose
  charges are all gifts.
- `config/payees.csv` names payees: each row maps a payee key (the bank
  description without store numbers and codes) to the payee name. Edit the
  `payee` column freely; the importer uses it. The migration creates a rule
  for each payee whose history is mostly one category, so a distinct payee
  name (e.g. "PayPal Rewards" for PayPal's cash-back deposits) also
  categorizes that payee's new transactions.
- `config/category_hints.md` is free-form guidance for the LLM commands.
- `config/migration.json` drives the migration (accounts, category groups,
  the cutoff date, raw files). `categoryByPayee` splits a Firefly category
  into several by payee, e.g. Firefly's one Income into Salary, Interest &
  Rewards and Other Income. `budgetType` picks Actual's envelope or tracking
  budgeting, and `rolloverFrom` the month from which the categories with a
  budget carry their balance forward, so quiet months make room for annual
  bills.

## Monthly workflow

1. Download each bank's CSV into one folder, from a week before your last
   import through today. Don't open and re-save the files in Excel; it changes
   the date format and the importer refuses the file.
   - PayPal: **Activity → Download**, with **Transaction type: Balance
     affecting**. The other reports include authorizations that move no money.
   - Wealthfront: the cash account's activity; its `Transfer` rows to
     categories are skipped, transfers to the bond portfolio are kept.
   - Venmo (optional): the month's statement. Nothing is imported from it;
     its notes (who paid whom, for what) are copied onto the matching
     Wealthfront "Venmo" rows in the same import. A cashout is described by
     the payment of the same amount, so include last month's statement when
     a payment from its last days was cashed out this month.

2. Preview, then import, with `--since` a week before your last import:

   ```sh
   node src/cli.ts import ~/Downloads/statements --since 2026-12-21 --dry-run
   node src/cli.ts import ~/Downloads/statements --since 2026-12-21
   ```

   `--since` goes by transaction date, not posted date, so the week of overlap
   picks up purchases that posted after the last import. Card files are
   imported before cash accounts, so a card payment rule creates the transfer
   that the cash account's file then matches.

   Re-importing a file adds nothing: each row gets a stable import id (the
   bank's own, or one derived from its date, amount, description and position
   among identical rows). Without one, Actual matches a row to an existing
   transaction with the same amount within a week.

   Interest that only a statement shows, such as PayPal Savings', comes from
   you: when an import touches an account listed under `statementInterest` in
   `config/accounts.json`, it asks for each finished month's interest (blank
   asks again next time, 0 records none) and adds it on the month's last day,
   then prints the balance to compare with the statement.

3. Let Copilot categorize what the rules left uncategorized, then review the
   guesses in Actual by searching `#ai-guess`. A foreign transaction fee
   instead gets the category of the purchase it was charged on (3% of it, on
   the same card). A refund gets the category of the purchase it returns (same
   account, payee and amount, in the 90 days before), tagged for review like
   the guesses:

   ```sh
   node src/cli.ts guess-categories --dry-run
   node src/cli.ts guess-categories
   ```

   Once they're reviewed, select them in Actual and clear the tag from their
   notes with **Find and Replace**, so the search only finds new guesses.

   What a rule categorizes isn't tagged for review, so only keep rules for
   payees that always get the same category, and add one by hand when you keep
   confirming the same guess. Turn off **Payees → Category learning settings**
   in Actual, or it adds rules by itself from the categories you change.

4. In Actual, **Reconcile** each account against its statement balance, then
   budget the month. Skim it first for what a rule or guess can't know, such as
   a gift bought with the groceries. Wait about a week after a month ends to
   call it final; late purchases may not have posted yet.

### Money you get back

Put costs you front for someone else, such as a work trip the company
reimburses, and the reimbursement itself in the **Reimbursable** category
(group **Pass-through**). The trip then nets to zero instead of showing up as
spending and income. That category carries its balance forward, so a
reimbursement you're still waiting for stays visible as a negative balance
from month to month.

Hide the Pass-through group on the Budget page so that tracking budgeting
leaves it out of the month's totals, then choose **Toggle hidden categories**
in the **Category** column's menu to keep it on the page and in the category
picker. In reports, filter `Category group is not Pass-through` to see only
your usual income and expenses.

Money you move to an account Actual doesn't track and back, such as a
bank-bonus account or an account abroad, goes in **Untracked Accounts** in
the same way. When a bonus comes back with it, split that transaction so the
bonus is Interest & Rewards.

### Year summary

`node src/cli.ts year-summary 2027` prints what each group and category
budgeted and spent, and how much you saved, up to the last month that has
ended. If you haven't imported that month yet, stop at an earlier one with
`--through 5`.

Hidden groups are left out, as on the Budget page. Hide **Savings & Investing**
there too, so that money you invest counts as saved instead of spent. The
summary shows it as **Invested**.

### New year

Budgeted categories carry their balances from month to month, so an uneven
month evens out over the year. To start a year from zero, click each one's
balance on the Budget page and choose **Remove overspending rollover** in
December, then **Rollover overspending** in January. Do it in that order,
since each choice also applies to every later month. Leave the Pass-through
categories rolling over.

Then set each category's January budget and choose **Copy until year end** in
its menu.

## Migration from Firefly III (one time)

The migration is re-runnable: every step reads the Firefly snapshot and the
review files and writes nothing to Firefly.

```sh
node src/cli.ts firefly export            # read-only snapshot of Firefly
node src/cli.ts migrate suggest           # review files, with LLM suggestions
# review the three files below
node src/cli.ts migrate build --local     # rehearsal budget, verified
node src/cli.ts migrate build --server --yes
```

`migrate suggest` keeps your edits when re-run and only fills in new rows.
It also rewrites each file's first column, which says why a row needs you,
and sorts those rows to the top:

- `migration/review/transfers.csv`: Firefly's two-sided transfers paired
  into linked Actual transfers (money leaving a cash account that arrives in
  another account with the same amount within `transferWindowDays`). Set
  `link` to `no` to unpair a row, or add a row with `link` = `yes` to pair
  two transactions by hand. `check` names an unpaired same-amount move in
  another account that could be the pair's real other half.
- `migration/review/categories.csv`: Firefly's workarounds (the unpaired
  `Transfers` rows, withdrawals filed under `Income`, uncategorized rows).
  Set `decision` to a category, `transfer:<account>` for an account Firefly
  didn't have, or `uncategorized`. `review` is `decide` for rows without a
  category and `check` for the LLM's suggestions, biggest amounts first; it's
  blank once you've changed the decision. To recategorize any other
  transaction, add a row with its `id` (`ff:<Firefly journal id>`) and a
  `decision`; `migrate suggest` fills in the other columns. A decision such
  as `Salary 188.80; Discretionary 188.80` splits the transaction; the
  unsigned amounts must add up to its amount.
- `config/payees.csv`: payee names. `rule` is the category that the
  migration's rule for the name sets, and `count` is how many transactions
  show the name; keys only seen on transfers sit at the bottom. `check` flags
  a key whose name keeps it from getting the right rule: rename the key to
  give it its own rule, but only if that rule should apply going forward.

Venmo statements in the folders listed under `venmoStatements` in
`config/migration.json` add their notes to the bank's Venmo rows. When a
row's notes change, `migrate suggest` asks about it again, unless you have
already changed its decision.

`migrate build --local` writes a budget that only exists in `.cache/local`,
and both builds finish with `migrate verify`'s checks: every account, month,
category, transfer and budget amount against the dataset, and every account
against Firefly. It also prints each account's balance on the cutoff, with
the balance the raw bank files imply, to compare with your statements.
`--server` only loads into a budget with no accounts yet. `migrate budgets`
re-applies the budget type, monthly amounts and rollover flags to a loaded
budget, e.g. after changing `budgetType`, since Actual keeps each type's
amounts separately.

After the server build, import your past bank CSVs once, up to the cutoff
(`node src/cli.ts import --until <cutoff> --dry-run <files>`, then without
`--dry-run`). Rows that match the migrated history just gain an import id; the
few new ones are transactions Firefly's importer dropped, such as identical
purchases on the same day, and `migrate verify` then reports exactly those.
Leave out Wealthfront's files: the migration already took what it needs from
the all-time file, and Firefly's own ids on a few 2024 rows keep them from
matching, so they would come in twice.

## Upgrading

- `@actual-app/api` must match the server's version, and every command
  checks: upgrade them together with
  `npm install --save-exact @actual-app/api@<server version>`.
- Dependabot proposes the other npm and GitHub Actions updates after a week.
- Update the tools in `mise.toml` with `mise upgrade`, then commit `mise.lock`.

## Development

Node runs the TypeScript in `src/` directly. Run `make help` for the
development commands, and `make check test` before committing. Tests use
synthetic data only.
