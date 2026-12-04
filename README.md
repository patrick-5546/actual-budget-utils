# actual-budget-utils

Scripts for [Actual Budget](https://actualbudget.org/): a one-time migration
from Firefly III, a bank CSV importer, LLM category guessing, and a yearly
budget summary. They use the official
[`@actual-app/api`](https://actualbudget.org/docs/api/) package.

## Setup

```sh
mise trust && make setup
cp .env.example .env && chmod 600 .env   # then fill it in
node src/cli.ts doctor
```

## Development

Run `make help` for the development commands, and `make check test` before
committing.
