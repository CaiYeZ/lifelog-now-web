#!/usr/bin/env node
// Post-commit helper: push the commit that was just created to its upstream.
// A push failure must never undo or hide a successfully created local commit.
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

// Capture through a file rather than a pipe so this also works in restricted
// Windows sandboxes that do not allow Node to create grandchild pipes.
function git(args) {
  const dir = mkdtempSync(join(tmpdir(), 'lifelog-git-'));
  const file = join(dir, 'output.txt');
  const fd = openSync(file, 'w+');
  const result = spawnSync('git', args, {
    env,
    stdio: ['ignore', fd, fd],
    windowsHide: true
  });
  closeSync(fd);
  const output = readFileSync(file, 'utf8');
  rmSync(dir, { recursive: true, force: true });
  return { status: result.status, output, error: result.error };
}

const gitDirResult = git(['rev-parse', '--absolute-git-dir']);
if (gitDirResult.status !== 0) {
  process.stderr.write('auto-push: unable to locate the Git directory.\n');
  process.exit(0);
}

const logPath = join(gitDirResult.output.trim(), 'auto-push.log');
const log = (message) => {
  appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`);
};
// Create the log before measuring its size for the first push attempt.
appendFileSync(logPath, '');

if (process.env.GIT_AUTO_PUSH === '0') {
  log('Skipped: GIT_AUTO_PUSH=0.');
  process.exit(0);
}

const branchResult = git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
if (branchResult.status !== 0) {
  log('Skipped: detached HEAD.');
  process.exit(0);
}

const branch = branchResult.output.trim();
const upstreamResult = git([
  'rev-parse',
  '--abbrev-ref',
  '--symbolic-full-name',
  '@{u}'
]);
const pushArgs = ['push', '--porcelain'];
if (upstreamResult.status !== 0) {
  // A new local branch is published to origin under the same name and starts
  // tracking it. Existing upstreams are always respected.
  pushArgs.push('--set-upstream', 'origin', `HEAD:refs/heads/${branch}`);
}

const requestedAttempts = Number.parseInt(
  process.env.GIT_AUTO_PUSH_ATTEMPTS ?? '3',
  10
);
const attempts = Number.isFinite(requestedAttempts)
  ? Math.min(Math.max(requestedAttempts, 1), 5)
  : 3;
const sleep = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

let pushed = false;
for (let attempt = 1; attempt <= attempts; attempt += 1) {
  const startedAt = statSync(logPath).size;
  const fd = openSync(logPath, 'a');
  log(
    `Push attempt ${attempt}/${attempts} for ${branch}: git ${pushArgs.join(' ')}`
  );
  const result = spawnSync('git', pushArgs, {
    env,
    stdio: ['ignore', fd, fd],
    windowsHide: true
  });
  closeSync(fd);

  if (result.error) {
    log(`Git could not start: ${result.error.message}`);
  }
  pushed = result.status === 0;
  log(
    pushed
      ? `Pushed ${branch} successfully.`
      : `Push failed (exit ${result.status ?? 'unknown'}). The commit is kept locally.`
  );
  process.stdout.write(readFileSync(logPath).subarray(startedAt));

  if (pushed || attempt === attempts) break;
  sleep(attempt * 2000);
}

if (!pushed) {
  process.stdout.write(
    `[auto-push] Push failed after ${attempts} attempt(s); the local commit is intact. ` +
      `It will be retried on the next commit. Details: ${logPath}\n`
  );
}

// post-commit hooks run after the commit exists. Always exit cleanly so a
// network problem is never reported as a failed commit.
process.exit(0);
