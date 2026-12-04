# Agent instructions

Before changing code, read `README.md`. `make help` lists the development
commands and `node src/cli.ts --help` the CLI commands.

- Never commit real financial data: `.env`, `config/` (except `*.example.*`
  files) and `migration/` are gitignored, and tests use synthetic fixtures only.
- `@actual-app/api` must match the Actual server's version exactly; upgrade them
  together.
- Node runs the TypeScript sources directly, so use only erasable syntax (no
  enums, namespaces or parameter properties) and import local files with their
  `.ts` extension.

Before finishing, run `make check` and `make test`.
