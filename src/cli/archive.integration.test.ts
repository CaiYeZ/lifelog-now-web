import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { makeBackupFile } from '../domain/backup';
import { createEntry } from '../domain/entries';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const temporary: string[] = [];

function tmp(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lifelog-cli-${name}-`));
  temporary.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function runArchive(args: string[]): ReturnType<typeof spawnSync> {
  return spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'archive', '--', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    shell: process.platform === 'win32'
  });
}

afterEach(() => {
  for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('npm run archive integration', () => {
  it('passes action words through npm and writes, commits and pushes only generated Markdown', () => {
    const bare = tmp('bare');
    git(bare, ['init', '--bare']);
    const repo = tmp('repo');
    git(repo, ['init']);
    git(repo, ['config', 'user.name', 'Lifelog CLI Test']);
    git(repo, ['config', 'user.email', 'lifelog@example.invalid']);
    fs.writeFileSync(path.join(repo, 'other.txt'), 'base\n');
    git(repo, ['add', 'other.txt']);
    git(repo, ['commit', '-m', 'base']);
    git(repo, ['remote', 'add', 'origin', bare]);
    fs.writeFileSync(path.join(repo, 'other.txt'), 'unrelated edit\n');

    const entry = createEntry(
      {
        now: new Date(2026, 11, 25, 17, 25),
        dayKey: '2026-12-25',
        mode: 'cutoff',
        items: ['真实 CLI 测试'],
        note: '文字',
        background: null,
        location: '株洲'
      },
      'cli-test'
    );
    const backupPath = path.join(tmp('backup'), 'backup.json');
    fs.writeFileSync(backupPath, JSON.stringify(makeBackupFile([entry])));
    // The literal output directory also happens to be a Git wildcard.
    const out = path.join(repo, 'LifeLog-[AB]');
    const sibling = 'LifeLog-A/2026-12-25.md';
    fs.mkdirSync(path.join(repo, 'LifeLog-A'));
    fs.writeFileSync(path.join(repo, sibling), 'staged private edit\n');
    git(repo, ['add', '--', sibling]);
    fs.writeFileSync(path.join(repo, sibling), 'unstaged private edit\n');
    const result = runArchive([
      backupPath,
      out,
      'overwrite',
      'commit',
      'push',
      'message=LifeLog:_npm_CLI_test'
    ]);
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(fs.readFileSync(path.join(out, '2026-12-25.md'), 'utf8')).toContain('**17:25 截止**\n\n- 真实 CLI 测试');
    expect(git(bare, ['log', '-1', '--format=%s'])).toBe('LifeLog:_npm_CLI_test');
    expect(git(bare, ['show', '--name-only', '--format=', 'HEAD'])).toBe('LifeLog-[AB]/2026-12-25.md');
    expect(git(repo, ['show', ':' + sibling])).toBe('staged private edit');
    expect(fs.readFileSync(path.join(repo, sibling), 'utf8')).toBe('unstaged private edit\n');
    expect(git(repo, ['status', '--porcelain'])).toContain('M other.txt');
  });

  it('checks the entire batch before overwriting staged or working edits', () => {
    const repo = tmp('target-conflict');
    git(repo, ['init']);
    git(repo, ['config', 'user.name', 'Lifelog CLI Test']);
    git(repo, ['config', 'user.email', 'lifelog@example.invalid']);
    const day = '2026-12-25';
    const file = day + '.md';
    const target = path.join(repo, file);
    fs.writeFileSync(target, 'base\n');
    git(repo, ['add', '--', file]);
    git(repo, ['commit', '-m', 'base']);
    const head = git(repo, ['rev-parse', 'HEAD']);
    const backup = path.join(tmp('input'), 'backup.json');
    const entries = ['2026-12-24', day].map(dayKey => createEntry({
      now: new Date(dayKey + 'T12:00:00'), dayKey, mode: 'cutoff', items: ['模拟归档'],
      note: '', background: null, location: null
    }, 'cli-test'));
    fs.writeFileSync(backup, JSON.stringify(makeBackupFile(entries)));
    fs.writeFileSync(target, 'staged edit\n');
    git(repo, ['add', '--', file]);
    fs.writeFileSync(target, 'working edit\n');
    const result = runArchive([backup, repo, 'overwrite', 'commit']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(file);
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(repo, ['show', ':' + file])).toBe('staged edit');
    expect(fs.readFileSync(target, 'utf8')).toBe('working edit\n');
    expect(fs.existsSync(path.join(repo, '2026-12-24.md'))).toBe(false);
  });

  it('refuses to overwrite a manually changed daily file unless overwrite is explicit', () => {
    const repo = tmp('no-overwrite');
    git(repo, ['init']);
    git(repo, ['config', 'user.name', 'Lifelog CLI Test']);
    git(repo, ['config', 'user.email', 'lifelog@example.invalid']);
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
    git(repo, ['add', 'base.txt']);
    git(repo, ['commit', '-m', 'base']);
    const out = path.join(repo, 'archive');
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, '2026-12-25.md'), '我手工改过的原文，不能被覆盖。\n');
    const entry = createEntry(
      {
        now: new Date(2026, 11, 25, 17, 25),
        dayKey: '2026-12-25',
        mode: 'cutoff',
        items: ['新稿'],
        note: '',
        background: null,
        location: null
      },
      'cli-test'
    );
    const backupPath = path.join(tmp('backup'), 'backup.json');
    fs.writeFileSync(backupPath, JSON.stringify(makeBackupFile([entry])));
    const head = git(repo, ['rev-parse', 'HEAD']);
    const result = runArchive([backupPath, out, 'commit']);
    expect(result.status).toBe(2);
    expect(fs.readFileSync(path.join(out, '2026-12-25.md'), 'utf8')).toBe('我手工改过的原文，不能被覆盖。\n');
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(head);
  });
});
