# Agent instructions

Before changing code, read `README.md`. `make help` lists the development
commands and `node src/cli.ts --help` the CLI commands.

- Never commit real financial data: `.env` and `config/` (except `*.example.*`
  files) are gitignored, and tests use synthetic fixtures only.
- `src/commands` (the terminal) and `src/gui` (the web page) are two front ends.
  What they share goes in `src/workflow`.
- Node runs the TypeScript sources directly, so use only erasable syntax (no
  enums, namespaces or parameter properties) and import local files with their
  `.ts` extension.

Before finishing, run `make check` and `make test`.
