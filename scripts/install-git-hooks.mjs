#!/usr/bin/env node
// Run once after cloning this repository to enable the tracked post-commit hook.
import { spawnSync } from 'node:child_process';

const result = spawnSync(
  'git',
  ['config', '--local', 'core.hooksPath', '.githooks'],
  { stdio: 'inherit', windowsHide: true }
);

if (result.error) {
  console.error(`Unable to install Git hooks: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
