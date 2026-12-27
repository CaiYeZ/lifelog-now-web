import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseBackupFile } from '../domain/backup';
import { generateMarkdownFiles } from '../domain/markdown';
import { checkArchiveTargets, commitGeneratedFiles } from './gitBackup';

interface Arguments {
  input: string;
  out: string;
  force: boolean;
  commit: boolean;
  push: boolean;
  message?: string;
  help: boolean;
}

function parseArgs(argv: string[]): Arguments {
  const result: Arguments = {
    input: '',
    out: 'archive-preview',
    force: false,
    commit: false,
    push: false,
    help: false
  };
  const positional: string[] = [];
  const keywords: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' || arg === '-i') result.input = argv[++i] ?? '';
    else if (arg === '--out' || arg === '-o') result.out = argv[++i] ?? '';
    else if (arg === '--message' || arg === '-m') result.message = argv[++i] ?? '';
    else if (arg === '--force' || arg === '--overwrite') result.force = true;
    else if (arg === '--commit') result.commit = true;
    else if (arg === '--push') result.push = true;
    else if (arg === '--help' || arg === '-h' || arg === 'help') result.help = true;
    else if (!arg.startsWith('-')) {
      if (positional.length < 2) positional.push(arg);
      else keywords.push(arg);
    }
    else throw new Error(`未知参数：${arg}`);
  }
  // Positional form is friendlier through `npm run`, which can consume option-looking args.
  if (!result.input && positional[0]) result.input = positional[0];
  if (positional[1]) result.out = positional[1];
  // npm run can consume option-looking arguments (e.g. --push is an npm config).
  // Plain words after the two paths travel through npm untouched.
  for (const keyword of keywords) {
    if (keyword === 'overwrite' || keyword === 'force') result.force = true;
    else if (keyword === 'commit') result.commit = true;
    else if (keyword === 'push') result.push = true;
    else if (keyword === 'help') result.help = true;
    else if (keyword.startsWith('message=')) result.message = keyword.slice('message='.length);
    else throw new Error(`未知的动作参数：${keyword}`);
  }
  return result;
}

const HELP = `
此刻 · Lifelog 电脑端归档

用法：
  npm run archive -- <lifelog-backup.json> <输出文件夹> [动作…]
  或：npx tsx src/cli/archive.ts --input <lifelog-backup.json> --out <输出文件夹> [选项]

动作（经 npm 调用时直接写单词，不加 --）：
  overwrite           允许覆盖输出文件夹中内容不同的同名日志
  commit              若输出文件夹在 Git 仓库内，仅提交这次生成的 Markdown
  push                与 commit 同用，提交后推送到 origin（GitHub）
  message=文字        自定义提交说明（不要有空格时最稳妥）

直接运行 npx tsx 时也可用选项：
  --overwrite         允许覆盖输出文件夹中内容不同的同名日志（直接运行时也可写 --force）
  --commit            若输出文件夹在 Git 仓库内，仅提交这次生成的 Markdown
  --push              与 --commit 同用，提交后推送到 origin（GitHub）
  --message <文字>    自定义提交说明
  --help              显示帮助（经 npm 调用时可写：npm run archive -- help）

说明：
  · 输入是应用「设置 → 导出 JSON」得到的完整备份；不是云端同步快照。
  · 默认输出到 ./archive-preview，不触碰原 Lifelogs。
  · 永远不删除输出文件夹中的其他文件。
  · --commit 使用限定路径的提交，不把仓库里其他已暂存的更改一起提交。
`.trim();

function main(): void {
  let args: Arguments;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error('使用 --help 查看用法。');
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    console.log(HELP);
    return;
  }
  if (!args.input) {
    console.error('缺少 --input <备份.json>。使用 --help 查看用法。');
    process.exitCode = 1;
    return;
  }
  if (args.push && !args.commit) {
    console.error('--push 必须与 --commit 一起使用。');
    process.exitCode = 1;
    return;
  }

  let backup;
  try {
    const raw = JSON.parse(fs.readFileSync(path.resolve(args.input), 'utf8'));
    backup = parseBackupFile(raw);
  } catch (error) {
    console.error(`无法读取备份：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  const outDirectory = path.resolve(args.out);
  fs.mkdirSync(outDirectory, { recursive: true });
  const generated = generateMarkdownFiles(backup.entries);
  if (!generated.length) {
    console.log('备份里还没有可见的日志，没有写入文件。');
    return;
  }
  const expected = new Map(generated.map(file => [path.join(outDirectory, file.filename), file.content]));
  if (args.commit) {
    try {
      checkArchiveTargets(outDirectory, [...expected.keys()], expected);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
      return;
    }
  }
  const touched: string[] = [];
  let written = 0;
  let unchanged = 0;
  let skipped = 0;
  for (const file of generated) {
    const destination = path.join(outDirectory, file.filename);
    try {
      fs.accessSync(destination);
      const existing = fs.readFileSync(destination, 'utf8');
      if (existing === file.content) {
        unchanged += 1;
        touched.push(destination);
        continue;
      }
      if (!args.force) {
        skipped += 1;
        console.warn(`未覆盖已有文件：${destination}（内容不同，确认后加 --overwrite）`);
        continue;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const temporary = `${destination}.tmp-${process.pid}`;
    fs.writeFileSync(temporary, file.content, 'utf8');
    fs.renameSync(temporary, destination);
    written += 1;
    touched.push(destination);
  }

  console.log(`归档目录：${outDirectory}`);
  console.log(`Markdown 日志：${generated.length} 份 · 新写入 ${written} · 内容相同 ${unchanged}${skipped ? ` · 跳过 ${skipped}` : ''}`);
  console.log('原 Lifelogs 没有被改动；这里只写入你指定的输出目录。');

  if (skipped > 0) {
    console.error('有文件因内容不同而未被覆盖；未执行 Git 提交。');
    process.exitCode = 2;
    return;
  }

  if (args.commit) {
    try {
      const message =
        args.message ??
        `LifeLog: 归档 ${generated[0].dayKey}${generated.length > 1 ? ` 等 ${generated.length} 天` : ''}`;
      const gitResult = commitGeneratedFiles({
        outputDirectory: outDirectory,
        files: touched,
        expected,
        message,
        push: args.push
      });
      console.log(`GitHub 留档：${gitResult.detail}`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}

main();
