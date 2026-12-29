#!/usr/bin/env node
import { styleText } from 'node:util';
import { Command } from 'commander';
import { doctor } from './commands/doctor.ts';
import { fireflyExport } from './commands/firefly-export.ts';
import { guessCategories } from './commands/guess-categories.ts';
import { importFiles } from './commands/import.ts';
import { migrateBudgets, migrateBuild, migrateSuggest, migrateVerify } from './commands/migrate.ts';
import { yearSummary } from './commands/year-summary.ts';
import { DEFAULT_MODEL } from './llm/copilot.ts';

const program = new Command('actual-utils')
  .description('Migrate from Firefly III to Actual Budget, and work with the Actual budget.')
  .showHelpAfterError();

program
  .command('doctor')
  .description('check .env, the server and API versions, and that the budget decrypts')
  .action(doctor);

const firefly = program.command('firefly').description('read data from Firefly III');
firefly
  .command('export')
  .description('snapshot Firefly III (read-only) into migration/firefly/snapshot.json')
  .action(fireflyExport);

const migrate = program
  .command('migrate')
  .description('move the Firefly III history into Actual (one time)');
migrate
  .command('suggest')
  .description('write the review files (payees, transfer pairs, categories), with LLM suggestions')
  .option('--model <id>', 'Copilot model for the suggestions', DEFAULT_MODEL)
  .option('--no-llm', 'write the review files without suggestions')
  .option('--refresh', "re-suggest categories whose decision you haven't changed")
  .action(migrateSuggest);
migrate
  .command('build')
  .description('load the history into a local rehearsal budget or the real one, then verify it')
  .option('--local', 'build a new local rehearsal budget (nothing is sent to the server)')
  .option('--server', 'load into the empty server budget in ACTUAL_SYNC_ID')
  .option('--name <name>', 'name of the local rehearsal budget')
  .option('--yes', 'confirm loading into the server budget')
  .action(migrateBuild);
migrate
  .command('verify')
  .description('re-check a built budget against the dataset and Firefly')
  .option('--local <budgetId>', 'check a local rehearsal budget instead of the server one')
  .action(migrateVerify);
migrate
  .command('budgets')
  .description(
    're-apply the budget type, monthly budget amounts and rollover flags to a built budget',
  )
  .option('--local <budgetId>', 'use a local rehearsal budget instead of the server one')
  .action(migrateBudgets);

program
  .command('import')
  .description('import bank CSV files (or every CSV in a folder) into the budget')
  .argument('<paths...>', 'CSV files or folders')
  .option('--dry-run', 'show what would be added and matched without changing anything')
  .option('--since <date>', 'ignore rows dated before YYYY-MM-DD')
  .option('--until <date>', 'ignore rows dated after YYYY-MM-DD')
  .option('--local <budgetId>', 'use a local rehearsal budget instead of the server one')
  .action(importFiles);

program
  .command('guess-categories')
  .description('ask Copilot to categorize uncategorized transactions, tagged #ai-guess for review')
  .option('--since <date>', 'only transactions from YYYY-MM-DD on')
  .option('--model <id>', 'Copilot model', DEFAULT_MODEL)
  .option('--dry-run', 'print the guesses without changing anything')
  .option('--list-models', 'list the Copilot models you can use')
  .option('--local <budgetId>', 'use a local rehearsal budget instead of the server one')
  .action(guessCategories);

program
  .command('year-summary')
  .description("a year's budgeted, spent and +/- per category, up to the last month that has ended")
  .argument('<year>', 'calendar year, e.g. 2026')
  .option('--through <month>', 'stop after this month (1-12) instead')
  .option('--local <budgetId>', 'use a local rehearsal budget instead of the server one')
  .action(yearSummary);

try {
  await program.parseAsync();
} catch (error) {
  const label = styleText('red', 'error:', { stream: process.stderr });
  console.error(`${label} ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
