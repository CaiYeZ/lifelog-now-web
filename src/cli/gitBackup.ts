import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

export interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function git(cwd: string, args: string[]): GitResult {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stdout: args.includes('-z') ? result.stdout : (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? '').trim()
  };
}

function must(result: GitResult, description: string): string {
  if (result.status !== 0) {
    throw new Error(`${description}失败：${result.stderr || result.stdout || '未知 Git 错误'}`);
  }
  return result.stdout;
}

export function checkArchiveTargets(
  outputDirectory: string,
  files: string[],
  expected?: Map<string, string>
) {
  const inside = git(outputDirectory, ['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 || inside.stdout !== 'true') {
    throw new Error('输出文件夹不在 Git 仓库中。请选择仓库内的目录，或去掉 --commit。');
  }
  const root = must(git(outputDirectory, ['rev-parse', '--show-toplevel']), '查找 Git 根目录');
  const relativePaths = files.map((file) => {
    const relative = path.relative(root, path.resolve(file));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`文件不在 Git 仓库内：${file}`);
    }
    return relative.split(path.sep).join('/');
  });
  if (relativePaths.length) {
    // Porcelain -z preserves whitespace and returns repository-relative names.
    const status = must(git(root, [
      '--literal-pathspecs', 'status', '--porcelain=v1', '-z', '--no-renames',
      '--untracked-files=no', '--', ...relativePaths
    ]), '检查归档目标');
    for (const row of status.split('\0')) {
      if (!row) continue;
      const state = row.slice(0, 2);
      const relative = row.slice(3);
      const file = path.resolve(root, relative);
      // A failed commit can leave an identical generated file staged. Never
      // replace a distinct index version, a deletion or a conflicted file.
      if (![' M', 'M ', 'A '].includes(state) ||
          (expected && fs.readFileSync(file, 'utf8') !== expected.get(file))) {
        throw new Error(`归档目标有未提交的更改：${relative}。请先保存并处理暂存区和工作区的修改，再重试归档。`);
      }
    }
  }
  return { root, relativePaths };
}

/**
 * One-way archive backup. It only stages and commits the supplied generated files;
 * unrelated staged or unstaged work in the vault repository is left alone.
 */
export function commitGeneratedFiles(options: {
  outputDirectory: string;
  files: string[];
  expected?: Map<string, string>;
  message: string;
  push?: boolean;
}): { commit: string | null; pushed: boolean; detail: string } {
  const { root, relativePaths } = checkArchiveTargets(options.outputDirectory, options.files, options.expected);
  if (!relativePaths.length) return { commit: null, pushed: false, detail: '没有可提交的文件' };

  // New files do not appear in the tracked status check above.
  if (options.expected) {
    for (const file of options.files) {
      if (fs.readFileSync(file, 'utf8') !== options.expected.get(file)) {
        throw new Error(`归档文件在生成后已变化，请核对后重试：${file}`);
      }
    }
  }

  // -- ends option parsing but Git still interprets [AB] and other pathspec patterns.
  must(git(root, ['--literal-pathspecs', 'add', '--', ...relativePaths]), '暂存生成文件');
  const changed = git(root, ['--literal-pathspecs', 'diff', '--cached', '--quiet', '--', ...relativePaths]);
  // Bind a retry to this exact commit, branch, destination and archive set.
  // Store only a digest in local Git config, never the remote URL.
  const pendingKey = 'lifelog.pendingArchivePush';
  function pushArchive(retry: boolean) {
    const oid = must(git(root, ['rev-parse', 'HEAD']), '读取归档提交');
    const branch = must(git(root, ['symbolic-ref', 'HEAD']), '读取当前分支');
    const target = must(git(root, ['remote', 'get-url', '--push', '--all', 'origin']), '读取推送目标');
    const key = createHash('sha256').update(JSON.stringify([oid, branch, target, [...relativePaths].sort()])).digest('hex');
    if (retry && git(root, ['config', '--local', '--get', pendingKey]).stdout !== key) return null;
    must(git(root, ['config', '--local', pendingKey, key]), '记录待推送归档');
    const push = git(root, ['push', 'origin', `${oid}:${branch}`]);
    const commit = oid.slice(0, 10);
    if (push.status !== 0) {
      throw new Error(`已在本地提交 ${commit}，但推送到 GitHub 失败：${push.stderr || push.stdout}`);
    }
    git(root, ['config', '--local', '--unset', pendingKey]);
    return { commit, pushed: true, detail: `已推送归档 ${commit}。` };
  }

  if (changed.status === 0) {
    if (options.push && git(root, ['config', '--local', '--get', pendingKey]).status === 0) {
      const result = pushArchive(true);
      if (result) return result;
      throw new Error('待推送归档与当前提交、分支、目标或文件列表不一致，请核对后手动推送。');
    }
    return { commit: null, pushed: false, detail: '生成内容与 Git 中的版本相同，无需提交' };
  }
  if (changed.status !== 1) throw new Error(`检查 Git 差异失败：${changed.stderr}`);

  // --only makes a partial commit of the listed paths. Other staged files are not included.
  must(git(root, ['--literal-pathspecs', 'commit', '--only', '-m', options.message, '--', ...relativePaths]), '创建 Git 提交');
  if (options.push) return pushArchive(false)!;
  const commit = must(git(root, ['rev-parse', '--short', 'HEAD']), '读取提交编号');
  return { commit, pushed: false, detail: `已提交 ${commit}，其他未提交的更改没有被包含。` };
}
