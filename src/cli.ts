#!/usr/bin/env node
import { Command } from 'commander';
import { doctor } from './commands/doctor.ts';

const program = new Command('actual-utils')
  .description('Migrate from Firefly III to Actual Budget, and work with the Actual budget.')
  .showHelpAfterError();

program
  .command('doctor')
  .description('check .env, the server and API versions, and that the budget decrypts')
  .action(doctor);

try {
  await program.parseAsync();
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
