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
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? '').trim()
  };
}

function must(result: GitResult, description: string): string {
  if (result.status !== 0) {
    throw new Error(`${description}失败：${result.stderr || result.stdout || '未知 Git 错误'}`);
  }
  return result.stdout;
}

/**
 * One-way archive backup. It only stages and commits the supplied generated files;
 * unrelated staged or unstaged work in the vault repository is left alone.
 */
export function commitGeneratedFiles(options: {
  outputDirectory: string;
  files: string[];
  message: string;
  push?: boolean;
}): { commit: string | null; pushed: boolean; detail: string } {
  const inside = git(options.outputDirectory, ['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 || inside.stdout !== 'true') {
    throw new Error('输出文件夹不在 Git 仓库中。请选择仓库内的目录，或去掉 --commit。');
  }
  const root = must(git(options.outputDirectory, ['rev-parse', '--show-toplevel']), '查找 Git 根目录');
  const relativePaths = options.files.map((file) => {
    const relative = path.relative(root, path.resolve(file));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`文件不在 Git 仓库内：${file}`);
    }
    return relative.split(path.sep).join('/');
  });
  if (!relativePaths.length) return { commit: null, pushed: false, detail: '没有可提交的文件' };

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
