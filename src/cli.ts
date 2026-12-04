#!/usr/bin/env node
import { Command } from 'commander';
import { doctor } from './commands/doctor.ts';
import { fireflyExport } from './commands/firefly-export.ts';
import { migrateBuild, migrateSuggest, migrateVerify } from './commands/migrate.ts';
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

try {
  await program.parseAsync();
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
