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

  must(git(root, ['add', '--', ...relativePaths]), '暂存生成文件');
  const changed = git(root, ['diff', '--cached', '--quiet', '--', ...relativePaths]);
  if (changed.status === 0) {
    return { commit: null, pushed: false, detail: '生成内容与 Git 中的版本相同，无需提交' };
  }
  if (changed.status !== 1) throw new Error(`检查 Git 差异失败：${changed.stderr}`);

  // --only makes a partial commit of the listed paths. Other staged files are not included.
  must(git(root, ['commit', '--only', '-m', options.message, '--', ...relativePaths]), '创建 Git 提交');
  const commit = must(git(root, ['rev-parse', '--short', 'HEAD']), '读取提交编号');
  let pushed = false;
  let detail = `已提交 ${commit}，其他未提交的更改没有被包含。`;
  if (options.push) {
    const push = git(root, ['push', 'origin', 'HEAD']);
    if (push.status !== 0) {
      throw new Error(`已在本地提交 ${commit}，但推送到 GitHub 失败：${push.stderr || push.stdout}`);
    }
    pushed = true;
    detail = `已提交并推送 ${commit}。`;
  }
  return { commit, pushed, detail };
}
