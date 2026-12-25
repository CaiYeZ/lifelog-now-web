# 此刻 · Lifelog

> 不用猜开始，只记下这一刻。

一个本地优先的个人 Lifelog：在电脑和安卓手机上，用「截止 / 此刻 / 开始」记下**写下这一笔时的准确时分**。它不会推测活动从几点开始、持续了多久，也不把“拿剧当背景”算成一段专注时间。

![电脑端落笔页](docs/screenshots/desktop-capture.png)

<p align="center">
  <img src="docs/screenshots/mobile-capture.png" width="310" alt="手机端落笔页" />
  &nbsp;&nbsp;
  <img src="docs/screenshots/mobile-timeline.png" width="310" alt="手机端当天时间线" />
</p>

截图使用端到端测试生成的示例数据，不包含你的真实日志。

## 现在能做什么

- **忠实于《人生笔记》的时间含义**
  - 截止：到这一刻已经做了什么。
  - 此刻：现在正在做什么、处于什么状态。
  - 开始：从这一分钟开始做什么。
  - 点下按钮时自动取得设备当前时分；离线也保存当时的钟点，不用事后猜。
- **背景不是主活动**
  - 在「此刻」里填写正在播放的剧或歌，它会成为当前背景并一直显示在记录页。
  - 电脑端页首常驻一条背景状态；手机上落笔页是输入框下方的紧凑状态行，其他页面则在顶部显示。任何页面都能直接“结束并记下”。
  - 接着写“拿外卖”“做 mod”时不会复制背景；如确实想留一条“此刻背景仍在播放”，可手动勾选“附记背景”。
  - 点“结束背景”时生成一条准确时刻的截止记录。没有秒表，也没有自动时长。
- **更贴合每天反复落笔的动作**
  - 「常写」事项按出现频率与近期使用排在输入框上方：点一下加入，再点一下移出，不用重复打字。
  - 保存「此刻」或「开始」后自动回到最常用的「截止」，避免下一次顺手写事项时沿用错模式。
  - 电脑端进入落笔页自动把光标放进输入框，保存后也回到这里；`Ctrl+Enter` 记下，连续记录很少需要碰鼠标。
  - **未保存的草稿自动留在本机**：事项、感想、当前模式、背景和地点在普通刷新或误切页面后都能接着写；成功保存后草稿自动清空。
  - 手机首屏经过压缩：在 390×844 的常见尺寸下，空手时和已有背景播放时，主保存按钮都完整位于底部导航上方，不必先滚动。
- **只改文字，不改历史**
  - 编辑不会改变原始记录时刻、模式或日期归属。
  - 每次编辑保留旧版本，可以在时间线里查看、恢复。
  - 删除有二次确认，并留下同步用的删除标记；完整备份会保留它。
- **离线优先**
  - 安卓 Chrome 安装为应用后，无网络、电脑关机都能打开、写入、关闭再打开。
  - 页面外壳与资源由 Service Worker 缓存；记录保存在浏览器 IndexedDB。
  - 联网时普通刷新优先向网络取得最新页面，断网时才使用缓存；旧版哈希资源不会被立即清掉，避免应用更新后刷新白屏。
- **重读，而不是做绩效报表**
  - 按天查看原稿、切换前后日期。
  - 「重读」按月份列出一页页日子，可以搜索事项、感想、背景和地点，再回到那一天。
  - 不显示推测时长、时间占比或效率评分。
- **带走自己的数据**
  - 导出 / 导入合并完整 JSON 备份，包含历史和删除标记。
  - 导出全部或当天 Markdown；ZIP、写入所选文件夹（支持的桌面 Chromium）、复制今日原稿。
  - Markdown 保持你熟悉的 `@地点`、`**HH:MM 截止**`、`- 事项`、`> 感想` 写法。
- **Google Drive 多设备同步**
  - 每台设备只写自己的快照，其他设备的记录按修订版本合并。
  - 同一版本在两边改出不同内容时，两份内容都保留，不会静默丢失。
  - 只申请 `drive.file` 权限，只看到本应用在 Drive 中创建的文件；不读取你的 Obsidian 云盘目录。
- **电脑端归档与 GitHub 留档**
  - 随附命令行读取应用导出的备份，生成 Markdown 到指定文件夹。
  - 可选只提交本次生成的文件并推送到现有 GitHub 仓库；不会带走仓库里其他已暂存或未提交的更改。

## 日常使用：电脑、手机打开同一个网址

唯一日常入口是已部署的 GitHub Pages：

<https://caiyez.github.io/lifelog-now-web/>

- **电脑端：**用 Chrome 或 Edge 打开这个网址即可，可以安装为应用或固定标签页。不要用 `127.0.0.1` 或 `localhost` 记真实记录。
- **安卓端：**用 Chrome 打开完全相同的网址，再从菜单安装到主屏幕。
- 两端各自先保存在本机浏览器中；要在电脑和手机之间互相看到，需要在两端连接同一个 Google Drive 同步配置。

浏览器按网址隔离本地数据，所以线上地址与本地预览是两个互不相通的仓库。本文的 `npm install`、`npm run build`、`npm run preview` 等命令只用于开发者构建与自动化测试，**不是你日常记录电脑端的方式**。

本轮没有改动 [原 Lifelogs](</E:/ObsidianValues/MyObsidian/Lifelogs>)，也没有自动读取其中的 154 份历史日志。新应用从空白本子开始；是否只读导入旧日志留到后续阶段。

## 在安卓上安装

可安装网页应用需要 **HTTPS** 地址，在线版本由 GitHub Pages 提供。构建目录 `site` 只有应用代码，不含日志或密钥。

1. 运行 `npm run build`，得到 [site](site/) 文件夹。这里已经是可直接发布的静态网站，**共 9 个同层文件，没有子文件夹，也不再需要 ZIP 压缩包**。
2. 仓库的 [GitHub Actions 工作流](.github/workflows/deploy-pages.yml) 会在推送到 `main` 时执行 `npm ci → npm run build → 上传 site → 部署 GitHub Pages`。不需要手动上传带哈希的散文件。
3. 安卓 Chrome 打开 <https://caiyez.github.io/lifelog-now-web/>，等页面完全加载一次。
4. Chrome 菜单 →「安装应用」或「添加到主屏幕」。
5. 安装后先打开一次确认。此后可开飞行模式验证：仍能落笔、关闭应用再打开仍能看到原记录。

不需要安卓小组件、原生 APK 或电脑端常驻服务。手机和电脑各自保存一份本机数据库，通过 Google Drive 交换快照。

`site/` 使用可读的固定文件名：`index.html`、`app.js`、`styles.css`、`service-worker.js`、`manifest.webmanifest`、`favicon.svg`、三个 PNG 图标。每次构建都会改变 Service Worker 的构建编号，因此即使 JS/CSS 文件名固定，浏览器也能正确发现并替换为新版。`site/` 是生成产物，已被 Git 忽略；需要手工上传到其他 HTTPS 静态托管时，全选其中的 9 个文件即可。

## 配置 Google Drive

第一次操作可以照着图文步骤式的独立指南：[给「此刻」配置 Google Drive](docs/google-drive-setup.md)。下面是同一流程的简要版。

应用不内置任何人的 OAuth 凭证。需要你在自己的 Google Cloud 项目中创建一个“Web 应用”OAuth 客户端，然后把公开的客户端 ID 填进「设置 → Google Drive 同步」。**不要把客户端密钥放进这个项目，也不需要提供 Google 密码给本应用。**

1. 在 [Google Cloud Console](https://console.cloud.google.com/) 新建个人项目，启用 **Google Drive API**。
2. 配置 OAuth 同意屏幕；应用仍在测试状态时，把自己的 Google 账号加入测试用户。
3. 创建 OAuth 客户端 ID，类型选 **Web 应用**。
4. 在“已授权的 JavaScript 来源”中加入：`https://caiyez.github.io`。只填到 `.github.io`，不要带 `/lifelog-now-web/`；若以后换成自定义域名，则按应用设置页显示的 `window.location.origin` 填写。
5. 回到应用「设置」，填客户端 ID，点「保存同步配置」，再点「连接 Drive 并同步」。第一次会打开 Google 授权窗口。
6. 手机端连接一次，电脑端用**相同的客户端 ID 和文件夹名**连接一次。各自首次同步后，Drive 里会出现 `Lifelog 同步` 文件夹和各设备自己的 `lifelog-device-….json` 快照。

实际行为：

- 授权范围只有 `https://www.googleapis.com/auth/drive.file`。
- 访问令牌只放在内存与 `sessionStorage`，不写入日志、不写进 Git、不发送到其他地方；过期后需重新点一次连接。新的浏览器会话也建议重新连接。
- 本次会话连接成功后，每次本机写入后约 1.2 秒自动尝试上传（离线则记为待同步，联网后在连接有效时补传）。
- 另一台设备的更新通过「立即同步」拉取。每台设备只覆盖自己的快照。
- 同步失败不会阻止或删除刚刚写下的事实；错误会显示在设置页。
- Google Drive 是传输与同步媒介，不承担版本优化；GitHub/完整备份负责留档。

> 实际验证：用户已在真实 Google 账号环境中完成 OAuth 授权，并确认电脑端与手机端可以通过 Google Drive 同步。分页读取、每个设备独立文件、合并和并行修改保留等逻辑另有模拟 Drive 自动化测试。

## 备份、Markdown 与 GitHub

### 在应用内

- **导出 JSON**：所有当前与历史版本、删除标记；适合迁移或换设备后「导入并合并」。备份包含私人日志，请放进私人位置。
- **导入并合并**：不清空本机，按记录 ID 与修订版本合并；并行修改会保留。
- **下载 ZIP / 写入所选文件夹**：生成新的每日 Markdown，不触碰原 Lifelogs。
- **复制今日原稿**：得到与导出文件相同的文本，可直接粘进 Typora。

Markdown 示例：

```markdown
@株洲

**17:25 截止**

- 睡觉
- 吃午饭(卤肉饭)

> 今天试一下新的 Lifelog。

**19:05 此刻**

- 制作 mod
- 背景播放：看《一起同过窗 2》

> 主线剧情✅
```

背景若附记在一条记录里，会占一个 `- 背景播放：…` 条目；它和 `此刻` 状态一样只是当时写下的事实，不会被换算成时长。修改文字后旧稿只留在历史里，Markdown 导出当前版本。

### 电脑命令行归档

先从应用设置导出完整 JSON，然后在本项目目录运行。经 `npm run` 调用时，动作直接写单词，**不要给 `overwrite / commit / push / message=` 加 `--`**，否则 npm 会把它们当作自己的参数吃掉。

```powershell
# 只生成到工作区的预览目录
npm run archive -- "D:\Backups\lifelog-backup-2026-12-25.json" "D:\Project\LifeLog流程优化\archive-preview" overwrite

# 查看帮助
npm run archive -- help

# 写入库内一个单独的新目录，只提交并推送本次生成的文件
npm run archive -- "D:\Backups\lifelog-backup-2026-12-25.json" "E:\ObsidianValues\MyObsidian\LifeLog-Archive" overwrite commit push "message=LifeLog: 归档 2026-12-25"
```

规则：

- 默认输出是工作区里的 `archive-preview`，不会自动写到原 Lifelogs。
- 目标已有同名文件且内容不同，没有 `overwrite` 时会跳过并停止 Git 提交，不覆盖你的手工修改。
- 程序从不删除目标文件夹里的其他文件。
- `commit` 要求输出目录位于一个 Git 工作树中。它只 `git add` 与提交本次生成的 Markdown；其他已暂存工作不会被卷入。测试验证了这一点。
- `push` 只在你明确写出时执行，使用该仓库已有的 `origin` 与你的 Git 凭证。建议仓库保持私有。该命令不替代完整 JSON 备份。
- 直接运行 `npx tsx src/cli/archive.ts --input … --out … --commit --push` 时也可以使用常见的 `--` 选项。

**归档命令不会在后台运行。** 它只有在你明确写出 `commit`、`push` 时才会操作你指定的归档仓库，不会写入原 Lifelogs，也不会替你提交未导出的内容。

## Git 仓库、自动推送与发布

- 源码仓库：<https://github.com/CaiYeZ/lifelog-now-web>，默认分支 `main`。
- 当前目录已设置 `origin` 与 `origin/main` 上游，并启用了仓库内的 post-commit 钩子。修改文件后，仍由你执行 `git add` 和 `git commit`；**每次本地提交完成后会自动推送当前分支**，不需要再手动 `git push`。
- 钩子不会自动提交未暂存的修改，也不会强推。断网或没有权限时，本地提交仍会保留，详情写入 `.git/auto-push.log`，下一次提交会再次尝试推送。
- 临时关闭自动推送：在当前 PowerShell 会话先运行 `$env:GIT_AUTO_PUSH='0'`。重新克隆仓库后，运行一次 `npm run hooks:install` 即可启用钩子。
- 推送到 `main` 后，[GitHub Actions 工作流](.github/workflows/deploy-pages.yml) 会安装依赖、构建 `site/` 并部署到 GitHub Pages。日常访问地址仍是 <https://caiyez.github.io/lifelog-now-web/>。

## 数据与隐私

- 日志、历史版本：当前浏览器／安装应用的 IndexedDB 数据库 `lifelog-now`。
- 设备 ID、作息界线、设备名、Drive 配置、待同步标记：该站点的 `localStorage`，不随记录同步。
- 当前背景：仅当前设备本地保存，因此电脑在放剧时不会让手机也显示“背景播放中”。
- Google 访问令牌：内存 + `sessionStorage`，短期有效。
- 没有账号系统、统计埋点、自建服务器或第三方字体请求；只有你点击 Drive 连接时加载 Google 官方授权组件并访问 Drive API。
- 清理浏览器站点数据、卸载应用、换域名或重置手机会清掉该地址下的本机数据库。**先导出 JSON。**

## 验证情况

```powershell
npm install       # 初次检出后安装依赖（node_modules 是可再生缓存，不保留在交付目录）
npm test          # 45 项单元／组件级／CLI 集成测试
npm run build     # TypeScript 检查 + 生产构建 + Service Worker 预缓存
npm run test:e2e  # 用真实 Chrome 做 18 个检查组的手机尺寸端到端测试
npm run test:all  # 依次执行以上全部
```

端到端测试实际覆盖：

- 手机尺寸下 `截止 / 此刻 / 开始` 三种写入、自动时分、地点、感想。
- 写入后执行普通刷新（不按 Ctrl+F5），页面直接恢复且记录和原始时分都还在。
- 「常写」按频率／近期排序，点一下加入、再点移出。
- 未保存的事项、模式、背景和感想经过普通刷新仍还原；成功保存后草稿清空。
- 保存后自动回到截止；背景不会因记录其他事项被复制计量；切换到其他页面仍能看见当前背景，并能直接结束、留下准确记录。
- 电脑端加载落笔页后焦点自动进入输入框。
- 编辑不改原时刻和模式、历史版本恢复、二次确认删除。
- 设置浏览器离线（飞行模式）→ 写入 → 完全关闭页面 → 离线重新打开，Service Worker 与 IndexedDB 仍保存文字及原始时刻。
- 导出 JSON 后在全新浏览器恢复完整记录、历史和删除状态。
- 导出 ZIP 后在 Node 中解包检查 Markdown，不含已删除事项、旧版本或被推测的时长。
- 重读页归档与搜索。
- 模拟 Drive 的分页、设备快照、拉取、推送、并行编辑保留、损坏文件跳过、上传失败仍保留已拉取记录、过期令牌错误。
- 临时 Git 仓库中：只提交生成的 Markdown，不带走其他已暂存文件；推送到临时裸仓库。

真实 Google 账号的 OAuth 同意与 Drive 双端同步已由用户实际测试通过。源码的日常提交会由本仓库钩子推送到 GitHub，并由 GitHub Actions 构建发布；归档命令不会在后台运行，只有显式写出 `commit`、`push` 才会写入你指定的归档仓库。

## 项目结构

```text
.github/workflows/
  deploy-pages.yml 推送 main 后构建 site 并部署 GitHub Pages
.githooks/, scripts/
  git-auto-push.mjs, install-git-hooks.mjs  自动推送钩子与一次性安装脚本
  test-e2e.mjs      真实浏览器端到端检查
  make-icons.py     生成 PWA 图标
src/
  domain/      时间语义、记录修订、合并、备份校验、Markdown 生成（纯逻辑）
  data/        IndexedDB 本机仓库
  services/    Google Drive 适配、下载／ZIP／目录导出
  state/       本地优先状态、自动同步、离线和会话令牌
  components/  落笔、当天时间线、重读、设置
  cli/         备份 → Markdown、限定路径的 Git 留档
  styles.css   纸张／墨色视觉与手机、电脑布局
  service-worker.js  离线缓存与更新机制
docs/
  android-deploy.md, google-drive-setup.md, screenshots/
public/        源图标与 favicon
site/          唯一发布目录（由 npm run build 生成，不提交）
```

历史日志自动导入、原生桌面托盘／全局快捷键、离线语音速记不在这一版里。现有版本已经能承接每天的新记录，并保留以后继续扩展所需的结构化数据。
