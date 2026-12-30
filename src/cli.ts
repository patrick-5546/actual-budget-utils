#!/usr/bin/env node
import { styleText } from 'node:util';
import { Command } from 'commander';
import { doctor } from './commands/doctor.ts';
import { guessCategories } from './commands/guess-categories.ts';
import { importFiles } from './commands/import.ts';
import { yearSummary } from './commands/year-summary.ts';
import { DEFAULT_MODEL } from './llm/copilot.ts';

const program = new Command('actual-utils')
  .description('Import, categorize and summarize transactions in Actual Budget.')
  .showHelpAfterError();

program
  .command('doctor')
  .description('check .env, the server and API versions, and that the budget decrypts')
  .action(doctor);

program
  .command('import')
  .description('import bank CSV files (or every CSV in a folder) into the budget')
  .argument('<paths...>', 'CSV files or folders')
  .option('--dry-run', 'show what would be added and matched without changing anything')
  .option('--since <date>', 'ignore rows dated before YYYY-MM-DD')
  .option('--until <date>', 'ignore rows dated after YYYY-MM-DD')
  .option('--local <budgetId>', 'use a budget in .cache/local instead of the server one')
  .action(importFiles);

program
  .command('guess-categories')
  .description('ask Copilot to categorize uncategorized transactions, tagged #ai-guess for review')
  .option('--since <date>', 'only transactions from YYYY-MM-DD on')
  .option('--model <id>', 'Copilot model', DEFAULT_MODEL)
  .option('--dry-run', 'print the guesses without changing anything')
  .option('--list-models', 'list the Copilot models you can use')
  .option('--local <budgetId>', 'use a budget in .cache/local instead of the server one')
  .action(guessCategories);

program
  .command('year-summary')
  .description("a year's budgeted, spent and saved amounts, up to the last month that has ended")
  .argument('<year>', 'calendar year, e.g. 2026')
  .option('--through <month>', 'stop after this month (1-12) instead')
  .option('--local <budgetId>', 'use a budget in .cache/local instead of the server one')
  .action(yearSummary);

try {
  await program.parseAsync();
} catch (error) {
  const label = styleText('red', 'error:', { stream: process.stderr });
  console.error(`${label} ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
