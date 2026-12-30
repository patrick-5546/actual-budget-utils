# Budgeting in Actual with this tool

## What this tool expects

It works best with these habits:

- **Import every card together with the bank account that paid it.** Otherwise,
  a payment can be added as spending, then again as a transfer when you import
  the card later.
- **Download from a week before your last import through today.** A gap leaves
  purchases out, which you'd only notice when an account doesn't reconcile.
- **Cash out each Venmo payment by itself, for the exact amount.** A combined
  cashout is one transaction with every payment's note, which you'd have to
  split to give them different categories.
- **Pay from your bank in Venmo, and cash out everything.** Actual never sees
  what you spend from a Venmo balance, or what you leave in it.
- **Only keep category rules for payees that always get the same category.**
  What a rule categorizes isn't tagged for review. Add a rule by hand when you
  keep confirming the same guess.
- **Use US dollars.** PayPal rows in other currencies are refused.

## Setting up

1. [Install Actual](https://actualbudget.org/docs/install/) on a server, and
   create a budget.
2. Add your accounts, with the names that `config/accounts.json` uses.
3. For each card, add a
   [rule](https://actualbudget.org/docs/budgeting/rules/) that turns its
   payments into transfers. For example, if the account is Chase Sapphire
   Preferred and the imported payee contains `AUTOMATIC PAYMENT - THANK`, set
   the payee to the bank account that pays it. The rule belongs on the card,
   because the bank's own row doesn't always say which card was paid.
4. Turn off **Payees → Category learning settings**, or Actual adds rules by
   itself from the categories you change.
5. Name the category group for money you invest **Savings & Investing**, because
   `year-summary` looks for that name to count it as invested instead of spent.
   Hide the group on the Budget page to leave it out of the totals there too.

## Money you get back

Put costs you front for someone else, such as a trip you're reimbursed for, and
the reimbursement itself in a **Reimbursable** category (group
**Pass-through**). The trip then nets to zero instead of showing up as spending
and income. Let the category carry its balance forward, so that a reimbursement
you're still waiting for stays visible as a negative balance.

Hide the Pass-through group on the Budget page so that tracking budgeting
leaves it out of the month's totals, then choose **Toggle hidden categories**
in the **Category** column's menu to keep it on the page and in the category
picker. In reports, filter `Category group is not Pass-through` to see only
your usual income and expenses.

Money you move to an account Actual doesn't track and back, such as a
bank-bonus account or an account abroad, goes in **Untracked Accounts** in the
same way. When a bonus comes back with it, split that transaction so the bonus
is income.

## New year

Budgeted categories carry their balances from month to month, so an uneven
month evens out over the year. To start a year from zero, click each one's
balance on the Budget page and choose **Remove overspending rollover** in
December, then **Rollover overspending** in January. Do it in that order,
since each choice also applies to every later month. Leave the Pass-through
categories rolling over.

Then set each category's January budget and choose **Copy until year end** in
its menu.
