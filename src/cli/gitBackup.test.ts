import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkArchiveTargets, commitGeneratedFiles } from './gitBackup';

  it('retries only the failed archive push without creating another commit', () => {
    const repo = tmp('retry');
    const bare = tmp('retry-bare');
    git(repo, ['init']);
    git(repo, ['config', 'user.name', 'Lifelog Test']);
    git(repo, ['config', 'user.email', 'lifelog@example.invalid']);
    git(repo, ['remote', 'add', 'origin', bare]);
    const file = path.join(repo, '2026-12-25.md');
    fs.writeFileSync(file, 'archive\n');
    const options = { outputDirectory: repo, files: [file], message: 'archive', push: true };
    expect(() => commitGeneratedFiles(options)).toThrow('推送到 GitHub 失败');
    const archive = git(repo, ['rev-parse', 'HEAD']);
    git(bare, ['init', '--bare']);
    git(repo, ['checkout', '-b', 'unrelated']);
    git(repo, ['commit', '--allow-empty', '-m', 'unrelated']);
    expect(() => commitGeneratedFiles(options)).toThrow('不一致');
    expect(spawnSync('git', ['-C', bare, 'show-ref']).status).toBe(1);
    git(repo, ['checkout', '-']);
    expect(commitGeneratedFiles(options).pushed).toBe(true);
    expect(git(bare, ['rev-parse', 'HEAD'])).toBe(archive);
    expect(commitGeneratedFiles(options).pushed).toBe(false);
  });

const temporary: string[] = [];

function tmp(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lifelog-${name}-`));
  temporary.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

afterEach(() => {
  for (const dir of temporary.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('one-way GitHub archive backup', () => {
  it('preserves a matching sibling index on failed commits, retries and unchanged runs', () => {
    const repo = tmp('literal');
    git(repo, ['init']);
    git(repo, ['config', 'user.name', 'Lifelog Test']);
    git(repo, ['config', 'user.email', 'lifelog@example.invalid']);
    const out = path.join(repo, '[AB]');
    const generated = path.join(out, '2026-12-25.md');
    const sibling = 'B/2026-12-25.md';
    fs.mkdirSync(out);
    fs.mkdirSync(path.join(repo, 'B'));
    fs.writeFileSync(generated, 'archive\n');
    fs.writeFileSync(path.join(repo, sibling), 'staged\n');
    git(repo, ['add', '--', sibling]);
    fs.writeFileSync(path.join(repo, sibling), 'working\n');
    const options = { outputDirectory: out, files: [generated], message: 'archive' };
    expect(() => commitGeneratedFiles({ ...options, message: '' })).toThrow('创建 Git 提交失败');
    expect(git(repo, ['show', ':' + sibling])).toBe('staged');
    expect(commitGeneratedFiles(options).commit).toBeTruthy();
    expect(commitGeneratedFiles(options).commit).toBeNull();
    expect(git(repo, ['show', '--name-only', '--format=', 'HEAD'])).toBe('[AB]/2026-12-25.md');
    expect(git(repo, ['show', ':' + sibling])).toBe('staged');
    expect(fs.readFileSync(path.join(repo, sibling), 'utf8')).toBe('working\n');
  });

  it('checks staged-only and working-only changes but allows a clean update or identical retry', () => {
    const repo = tmp('preflight');
    git(repo, ['init']);
    git(repo, ['config', 'user.name', 'Lifelog Test']);
    git(repo, ['config', 'user.email', 'lifelog@example.invalid']);
    const name = '2026-12-25.md';
    const file = path.join(repo, name);
    const expected = new Map([[file, 'archive\n']]);
    const check = () => checkArchiveTargets(repo, [file], expected);
    fs.writeFileSync(file, 'base\n');
    git(repo, ['add', '--', name]);
    git(repo, ['commit', '-m', 'base']);
    expect(check).not.toThrow();
    fs.writeFileSync(file, 'manual\n');
    expect(check).toThrow(name);
    git(repo, ['add', '--', name]);
    expect(check).toThrow(name);
    fs.writeFileSync(file, 'archive\n');
    expect(check).toThrow(name);
    git(repo, ['add', '--', name]);
    expect(check).not.toThrow();
  });

  it('refuses a distinct staged version even when the working file already matches the export', () => {
    const repo = tmp('partial');
    git(repo, ['init']);
    git(repo, ['config', 'user.name', 'Lifelog Test']);
    git(repo, ['config', 'user.email', 'lifelog@example.invalid']);
    const name = '2026-12-25.md';
    const file = path.join(repo, name);
    fs.writeFileSync(file, 'private index version\n');
    git(repo, ['add', '--', name]);
    fs.writeFileSync(file, 'archive\n');
    expect(() => commitGeneratedFiles({ outputDirectory: repo, files: [file], message: 'archive' }))
      .toThrow('归档目标有未提交的更改');
    expect(git(repo, ['show', ':' + name])).toBe('private index version');
    expect(fs.readFileSync(file, 'utf8')).toBe('archive\n');
  });

  it('commits only generated files and leaves other staged work untouched', () => {
    const repo = tmp('repo');
    git(repo, ['init']);
    git(repo, ['config', 'user.name', 'Lifelog Test']);
    git(repo, ['config', 'user.email', 'lifelog@example.invalid']);
    fs.writeFileSync(path.join(repo, 'vault-note.md'), 'original\n');
    git(repo, ['add', 'vault-note.md']);
    git(repo, ['commit', '-m', 'base']);
    fs.writeFileSync(path.join(repo, 'vault-note.md'), 'unrelated staged edit\n');
    git(repo, ['add', 'vault-note.md']);

    const out = path.join(repo, 'Lifelog-export');
    fs.mkdirSync(out);
    const generated = path.join(out, '2026-12-25.md');
    fs.writeFileSync(generated, '**17:25 截止**\n\n- 测试\n');
    const result = commitGeneratedFiles({
      outputDirectory: out,
      files: [generated],
      message: 'LifeLog: test archive'
    });
    expect(result.commit).toMatch(/^[0-9a-f]+$/);
    expect(git(repo, ['show', '--name-only', '--format=', 'HEAD'])).toBe('Lifelog-export/2026-12-25.md');
    const status = git(repo, ['status', '--porcelain']);
    expect(status).toContain('M  vault-note.md');
    expect(status).not.toContain('2026-12-25.md');
  });

  it('does nothing when generated Markdown has not changed', () => {
    const repo = tmp('same');
    git(repo, ['init']);
    git(repo, ['config', 'user.name', 'Lifelog Test']);
    git(repo, ['config', 'user.email', 'lifelog@example.invalid']);
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
    git(repo, ['add', 'base.txt']);
    git(repo, ['commit', '-m', 'base']);
    const generated = path.join(repo, '2026-12-25.md');
    fs.writeFileSync(generated, 'same\n');
    commitGeneratedFiles({ outputDirectory: repo, files: [generated], message: 'first' });
    const before = git(repo, ['rev-parse', 'HEAD']);
    const second = commitGeneratedFiles({ outputDirectory: repo, files: [generated], message: 'second' });
    expect(second.commit).toBeNull();
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(before);
  });

  it('can push a commit to a separate bare repository when explicitly requested', () => {
    const bare = tmp('bare');
    git(bare, ['init', '--bare']);
    const repo = tmp('push-repo');
    git(repo, ['init']);
    git(repo, ['config', 'user.name', 'Lifelog Test']);
    git(repo, ['config', 'user.email', 'lifelog@example.invalid']);
    git(repo, ['remote', 'add', 'origin', bare]);
    fs.writeFileSync(path.join(repo, 'readme.txt'), 'base\n');
    git(repo, ['add', 'readme.txt']);
    git(repo, ['commit', '-m', 'base']);
    const generated = path.join(repo, 'archive', '2026-12-25.md');
    fs.mkdirSync(path.dirname(generated));
    fs.writeFileSync(generated, '**17:25 截止**\n\n- 推送测试\n');
    const result = commitGeneratedFiles({
      outputDirectory: path.dirname(generated),
      files: [generated],
      message: 'LifeLog: pushed archive',
      push: true
    });
    expect(result.pushed).toBe(true);
    expect(git(bare, ['log', '-1', '--format=%s'])).toBe('LifeLog: pushed archive');
  });

  it('rejects an output directory outside Git', () => {
    const nonRepo = tmp('not-git');
    // An empty temp directory might accidentally sit inside a repository on some systems;
    // initialize a parent-less fresh place and assert only when Git agrees it is outside.
    const probe = spawnSync('git', ['-C', nonRepo, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
    if (probe.stdout.trim() === 'true') return;
    expect(() =>
      commitGeneratedFiles({
        outputDirectory: nonRepo,
        files: [path.join(nonRepo, '2026-12-25.md')],
        message: 'should fail'
      })
    ).toThrow('不在 Git 仓库');
  });
});
