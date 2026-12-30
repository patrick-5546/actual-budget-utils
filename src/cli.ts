#!/usr/bin/env node
import { styleText } from 'node:util';
import { Command, Option } from 'commander';
import { doctor } from './commands/doctor.ts';
import { guessAndSaveCategories } from './commands/guess-categories.ts';
import { guessAndSavePayees } from './commands/guess-payees.ts';
import { importFiles } from './commands/import.ts';
import { serve } from './commands/serve.ts';
import { printYearSummary } from './commands/year-summary.ts';
import { LLM_PROVIDERS } from './config.ts';

const program = new Command('actual-utils')
  .description('Import, categorize and summarize transactions in Actual Budget.')
  .showHelpAfterError();

const llmOption = () =>
  new Option('--llm <name>', 'instead of the one LLM in .env picks').choices(LLM_PROVIDERS);
const MODEL_OPTION = [
  '--model <id>',
  "instead of the LLM's default; its /model command lists them",
] as const;

program
  .command('doctor')
  .description('check .env, the server and API versions, and that the budget decrypts')
  .action(doctor);

program
  .command('serve')
  .description('import in a web page that only this computer can open')
  .option('--port <number>', 'where to serve it', '5010')
  .action(serve);

program
  .command('guess-payees')
  .description('name the payees that config/payees.csv lacks, from the budget or by asking an LLM')
  .argument('<paths...>', 'CSV files or folders')
  .option('--since <date>', 'ignore rows dated before YYYY-MM-DD')
  .option('--until <date>', 'ignore rows dated after YYYY-MM-DD')
  .addOption(llmOption())
  .option(...MODEL_OPTION)
  .option('--dry-run', 'print the guesses without changing config/payees.csv')
  .action(guessAndSavePayees);

program
  .command('import')
  .description('import bank CSV files (or every CSV in a folder) into the budget')
  .argument('<paths...>', 'CSV files or folders')
  .option('--dry-run', 'show what would be added and matched without changing anything')
  .option('--since <date>', 'ignore rows dated before YYYY-MM-DD')
  .option('--until <date>', 'ignore rows dated after YYYY-MM-DD')
  .action(importFiles);

program
  .command('guess-categories')
  .description('ask an LLM to categorize uncategorized transactions, tagged #ai-guess for review')
  .option('--since <date>', 'only transactions from YYYY-MM-DD on')
  .addOption(llmOption())
  .option(...MODEL_OPTION)
  .option('--dry-run', 'print the guesses without changing anything')
  .action(guessAndSaveCategories);

program
  .command('year-summary')
  .description("a year's budgeted, spent and saved amounts, up to the last month that has ended")
  .argument('<year>', 'calendar year, e.g. 2026')
  .option('--through <month>', 'stop after this month (1-12) instead')
  .action(printYearSummary);

try {
  await program.parseAsync();
} catch (error) {
  const label = styleText('red', 'error:', { stream: process.stderr });
  console.error(`${label} ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
