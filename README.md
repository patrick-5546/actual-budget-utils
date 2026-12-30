# actual-budget-utils

Scripts for a self-hosted [Actual Budget](https://actualbudget.org/): a bank
CSV importer, LLM payee and category guessing, and a yearly budget summary.
They use the official
[`@actual-app/api`](https://actualbudget.org/docs/api/) package, which works on
a local, decrypted copy of the budget and syncs it with the server.

It imports CSV files from Bilt, BMO, Capital One, Chase, Citi, PayPal and
Wealthfront, and copies the notes from Venmo statements.

[Budgeting in Actual with this tool](docs/budgeting.md) covers the habits it
expects and how to set up Actual for it.

## Setup

[mise](https://mise.jdx.dev/) installs the right version of Node and the lint
tools.

```sh
mise trust && make setup
cp .env.example .env && chmod 600 .env   # then fill it in
cp config/accounts.example.json config/accounts.json   # then list your accounts
node src/cli.ts doctor   # checks .env and the connection to the server
```

`guess-categories` sends transactions to the LLM that `LLM` in `.env` picks, and
`guess-payees` and `serve` send it bank descriptions and your payee names. They
use the login of its command-line tool:

- `claude` (the default): [Claude Code](https://code.claude.com/docs/en/setup).
- `copilot`: the [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli).

### Private configuration

Everything under `config/` except the `*.example.*` files is gitignored and must
not be committed.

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
  description without store numbers and codes) to the payee name. A key
  that isn't listed, or has no name, is used as the name, in title case.
  If you rename a payee in Actual, rename it here too, or the next import
  brings the old name back.
  `guess-payees` adds rows; any columns but `key` and `payee` are only for you.
- `config/category_hints.md` is free-form guidance for `guess-categories`.

## Monthly workflow

`node src/cli.ts serve` does steps 2 and 3 in a web page that only this
computer can open: drop in the files, name the new payees, look over the
preview, then import. Nothing is saved until you import, and the page keeps no
copy of the files.

1. Download each bank's CSV into one folder, from a week before your last
   import through today. Don't open and re-save the files in Excel; it changes
   the date format and the importer refuses the file. Include every card you
   paid from a bank account.
   - PayPal: **Activity → Download**, with **Transaction type: Balance
     affecting**. The other reports include authorizations that move no money.
   - Wealthfront: the cash account's activity.
   - Venmo (optional): the month's statement. Nothing is imported from it;
     its notes (who paid whom, for what) are copied onto the matching
     Wealthfront "Venmo" rows in the same import. A cashout is described by
     the payment of the same amount, so include last month's statement when
     a payment from its last days was cashed out this month.

2. Name the payees that `config/payees.csv` doesn't list yet, with `--since` a
   week before your last import. A payee gets the name that past transactions
   with the same bank description have in Actual, or else a guess from the LLM:

   ```sh
   node src/cli.ts guess-payees ~/Downloads/statements --since 2026-12-21
   ```

   Then review the rows it added at the top of the file, and clear their
   `check` column. Look closest at `guess: existing name`: a wrong one mixes two
   businesses, and a rule can then set the wrong category. Fill in the names it
   couldn't tell.

3. Preview, then import:

   ```sh
   node src/cli.ts import ~/Downloads/statements --since 2026-12-21 --dry-run
   node src/cli.ts import ~/Downloads/statements --since 2026-12-21
   ```

   `--since` goes by transaction date, not posted date, so the week of overlap
   picks up purchases that posted after the last import.

   Importing a file again adds nothing, unless the bank has reworded a row
   since. Check the rows that the preview says may already be in. If one is a
   duplicate, import it and delete the new copy in Actual; it won't come back.

   A row can also match a transaction that didn't come from a file, such as the
   other side of a transfer. That takes the same amount within a week, but not
   the same payee.

   Interest that only a statement shows, such as PayPal Savings', comes from
   you: when an import touches an account listed under `statementInterest` in
   `config/accounts.json`, it asks for each finished month's interest (blank
   asks again next time, 0 records none) and adds it on the month's last day,
   then prints the balance to compare with the statement.

4. Let the LLM categorize what the rules left uncategorized, then review the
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

5. In Actual, **Reconcile** each account against its statement balance, then
   budget the month. Skim it first for what a rule or guess can't know, such as
   a gift bought with the groceries. Wait about a week after a month ends to
   call it final; late purchases may not have posted yet.

### Year summary

`node src/cli.ts year-summary 2027` prints what each group and category
budgeted and spent, and how much you saved, up to the last month that has
ended. If you haven't imported that month yet, stop at an earlier one with
`--through 5`.

Hidden groups are left out, as on the Budget page, except that what you put in
**Savings & Investing** is shown as **Invested**.

## Upgrading

- `@actual-app/api` must match the server's version, and every command
  checks: upgrade them together with
  `npm install --save-exact @actual-app/api@<server version>`.
- Dependabot proposes the other npm and GitHub Actions updates after a week.
- Update the tools in `mise.toml` with `mise upgrade`, then commit `mise.lock`.

## Development

[AGENTS.md](AGENTS.md) has the rules for changing code. Run
`make help` for the development commands.
