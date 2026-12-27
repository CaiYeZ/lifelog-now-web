# 发布到 GitHub Pages 并在安卓安装

线上地址只有一个：

<https://caiyez.github.io/lifelog-now-web/>

电脑和手机都打开它。下面说明以后如何更新网站，以及安卓如何安装。

## 现在如何更新网站

仓库已经包含 GitHub Actions 工作流 `.github/workflows/deploy-pages.yml`，不需要再手动上传一个个带哈希的文件，也不再有发布 ZIP。

1. 在项目目录运行 `npm run build`。
2. 构建结果全部生成到 `site/`：`index.html`、`app.js`、`chunk-jszip.min.js`、`styles.css`、`service-worker.js`、`manifest.webmanifest`、`favicon.svg` 和三个图标，共 10 个文件，没有子文件夹。
3. 把源码更改提交到 `main` 并推送到 GitHub。推送 `main` 会自动触发工作流：安装依赖 → 构建 → 上传 `site` → 部署 GitHub Pages。
4. 等 1～3 分钟刷新线上地址。Service Worker 会先取最新页面，再替换本机缓存；你的 IndexedDB 记录不变，不需要重新连接 Google Drive。

当前工作目录已运行一次 `npm run hooks:install` 启用推送钩子；重新克隆仓库后也要再运行一次：

```powershell
npm run hooks:install
```

之后每次本地 `git commit` 完成后会自动推送当前分支。钩子不会自动提交未暂存的修改，不会强推；网络或权限失败也不会撤销本地提交，详情在 `.git/auto-push.log`，下一次提交会重试。临时关闭自动推送，可在当前 PowerShell 会话先运行 `$env:GIT_AUTO_PUSH='0'`。

仓库 Settings → Pages → Build and deployment → Source 已设为 **GitHub Actions**。

`site/` 是生成产物，已被 Git 忽略；不要把接口密钥、备份 JSON 或日志放进仓库。若把 `site/` 手工上传到其他 HTTPS 静态托管，直接全选其中 10 个文件即可。

## 在安卓上安装

1. 手机用 Chrome 打开 <https://caiyez.github.io/lifelog-now-web/>，等页面完整加载一次。
2. 点右上角三个点 → **安装应用**；没有该项时选 **添加到主屏幕**。
3. 从桌面图标打开，开飞行模式测试：写一条记录 → 从后台彻底关掉 → 飞行模式再打开，记录还在，就算安装成功。
4. 恢复网络。Google Drive 授权是独立步骤，见 [Google Drive 配置指南](google-drive-setup.md)。

## 常见情况

- **刚更新后看到旧界面**：等 Pages 工作流结束，再刷新一次；仍不行按 `Ctrl+F5`。不要清除站点数据，否则会删掉尚未同步的本机记录。
- **打开是 404**：确认工作流最近一次部署成功，等待 Pages 发布，网址末尾带 `/`。
- **手机 Chrome 没有“安装应用”**：确认是 `https://` 开头的地址并刷新；可选“添加到主屏幕”。不要在微信内置浏览器里打开。
- **GitHub Pages 打不开或太慢**：可把 `site/` 的 10 个文件手动部署到 Cloudflare Pages 的 Direct Upload 或 Netlify Drop；换域名后需要把新来源加入 Google OAuth 的已授权 JavaScript 来源。
