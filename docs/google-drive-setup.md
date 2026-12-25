# 给「此刻」配置 Google Drive：跟着点就行

这份配置只需要做一次。目的是得到一串以 `.apps.googleusercontent.com` 结尾的 **OAuth 客户端 ID**，填进电脑和手机上的「此刻」。它相当于告诉 Google：“这个 GitHub Pages 网站是我允许的，请让它把同步文件放到我的 Drive。”

- 不需要绑定信用卡，也不需要买服务器。
- 不需要把 Google 密码、客户端密钥交给本应用或任何人。
- 客户端 ID 不是密码；真正的客户端密钥不要复制到应用里。
- 建议全程用同一个 Google 账号：创建 Google Cloud 项目、在应用里授权的账号保持一致。

## 先用一句话理解会发生什么

完成后，你的 Google Drive 里会有一个由应用创建的 `Lifelog 同步` 文件夹。电脑和手机各自在里面写一份自己的记录快照，再从对方的快照里合并新记录。应用只申请 `drive.file` 权限，只能访问它自己创建的文件，不能读取你 Drive 里的其他内容。

## 第一步：创建项目并启用 Google Drive API

1. 电脑浏览器打开 <https://console.cloud.google.com/>，用你的 Google 账号登录。
2. 页面顶部项目选择器 → **新建项目 / New Project**。名称填 `Lifelog`，位置不用改，点 **创建 / Create**。
3. 等提示创建完成，确认顶部当前项目是 `Lifelog`。
4. 左侧菜单 → **API 和服务 / APIs & Services** → **库 / Library**。
5. 搜索 `Google Drive API`，点进去，再点蓝色 **启用 / Enable**。看到“已启用”即可。

## 第二步：配置 OAuth 同意屏幕（Google Auth Platform）

新版控制台把入口放在 **Google Auth Platform**；旧界面叫 **API 和服务 → OAuth 同意屏幕**。两处做的是同一件事，找不到时可在页面顶部搜索框搜 `Google Auth Platform`。

1. 打开 **Google Auth Platform**（旧入口：**API 和服务 → OAuth 同意屏幕**）。
2. 如果出现 **开始使用 / Get started**，按下面填写；如果已经显示设置页，则点左侧 **品牌 / Branding** 补填：
   - 应用名称：`此刻 Lifelog`
   - 用户支持邮箱：选你自己的邮箱
   - 开发者联系信息：填你自己的邮箱
   - 受众群体 / User type：选 **外部 / External**（个人 Gmail 通常只有这一项）
3. 左侧 **目标对象 / Audience**：
   - 确认用户类型是 **外部 / External**
   - 发布状态保持 **测试 / Testing** 即可，不用申请 Google 正式审核或发布
   - 在 **测试用户 / Test users** 下点 **添加用户 / Add users**，填你用来授权的 Google 账号邮箱，点 **保存 / Save**
4. 如果左侧有 **数据访问 / Data Access**，点 **添加或移除范围 / Add or remove scopes**，搜索并勾选：
   `https://www.googleapis.com/auth/drive.file`
   然后点 **更新 / Update**、**保存 / Save**。若当前界面没有这一步，可以先跳过；应用运行时只会请求这一个权限。

> 测试状态只允许“测试用户”名单里的账号授权。因此把自己邮箱加进去很重要。

## 第三步：创建网页 OAuth 客户端 ID

1. 打开 **Google Auth Platform → 客户端 / Clients**；旧界面是 **API 和服务 → 凭据 / Credentials**。
2. 点 **创建客户端 / Create client**（旧界面：**创建凭据 → OAuth 客户端 ID**）。
3. **应用类型 / Application type** 必须选 **Web 应用 / Web application**。
4. 名称填 `此刻 Lifelog 网页`。
5. 找到 **已授权的 JavaScript 来源 / Authorized JavaScript origins**，点 **添加 URI / Add URI**，只填：

   ```text
   https://caiyez.github.io
   ```

   注意三点：要用 `https://`；末尾**不能有斜杠**；**不能带 `/lifelog-now-web/` 路径**。
6. **已授权的重定向 URI / Authorized redirect URIs** 可以留空。本应用使用 Google 登录弹窗，不需要重定向地址。
7. 点 **创建 / Create**。弹窗会显示一串客户端 ID 和客户端密钥：
   - 只复制 **客户端 ID**，形如 `1234567890-xxxxxxxx.apps.googleusercontent.com`
   - **客户端密钥不用复制**，也不要发给我或写进 GitHub
8. 可以关闭弹窗。稍等几分钟让 Google 应用新设置。

## 第四步：在电脑上的「此刻」连接

1. 打开唯一入口：<https://caiyez.github.io/lifelog-now-web/>。
2. 左侧点 **设置** → 找到 **Google Drive 同步**。
3. 在 **Google OAuth 网页客户端 ID** 粘贴刚才那串以 `.apps.googleusercontent.com` 结尾的 ID。
4. **专属同步文件夹名称**保留默认的 `Lifelog 同步` 即可。
5. 先点 **保存同步配置**，再点 **连接 Drive 并同步**。浏览器会弹出 Google 登录／授权窗口。
6. 选择你的 Google 账号。如果出现“Google 尚未验证此应用”，这是因为它是你自己刚创建的个人应用；核对窗口里的项目就是你刚建的，再点 **高级 / Advanced → 前往（不安全）** 继续。这不是要输入密码给应用。
7. 勾选同意本次授权。成功后应用会显示“本次会话已连接”，并显示已同步的设备快照数量。

此时在 Google Drive 的“我的云端硬盘”里应当出现 `Lifelog 同步` 文件夹，里面有 `lifelog-device-…json` 文件。看到它，说明电脑已通。

## 第五步：手机用完全相同的配置连接

1. 手机 Chrome 打开同一个网址：<https://caiyez.github.io/lifelog-now-web/>。
2. 点底部 **设置** → **Google Drive 同步**。
3. 粘贴**同一个客户端 ID**；文件夹名仍保持 `Lifelog 同步`。
4. 点 **保存同步配置** → **连接 Drive 并同步**，在弹窗里选择**同一个 Google 账号**并同意。
5. 手机可能会多弹一次权限确认；允许该网站打开登录窗口。若浏览器拦截弹窗，允许 `caiyez.github.io` 的弹出窗口后重试。

手机连接后，Drive 里会有第二份属于手机的 `lifelog-device-…json` 快照；两份文件是正常的，不要互相覆盖或删除。

## 怎么确认真的同步了

1. 电脑记录一条 `同步测试-A`，等约两秒，或在设置点 **立即同步**。
2. 手机打开设置点 **立即同步**，返回「落笔／今日」，应看到 `同步测试-A`。
3. 手机再记一条 `同步测试-B`，等约两秒；电脑点 **立即同步**，应看到它。
4. 确认后可删除这两条测试记录，下一次同步会让另一端也删掉。

手机断网时照常记录；恢复网络后，在仍然连接的会话里会自动补传。电脑和手机各自都要先连接一次。Google 的短期授权过期或换了一个新的浏览器会话后，按钮会回到“连接 Drive 并同步”；再点一次即可，已经写在本机的记录不会丢。

## 常见报错怎么处理

| 看到的提示 | 处理办法 |
|---|---|
| 连接按钮是灰的 | 先确认在线、客户端 ID 已粘贴，并点了“保存同步配置” |
| `origin_mismatch`、来源不匹配或被阻止 | 回 Google Cloud 客户端，把 `https://caiyez.github.io` 原样加入“已授权的 JavaScript 来源”，不要带路径或斜杠；等几分钟再试 |
| “访问被阻止”、`access_denied` | 把当前授权的 Google 邮箱加入 OAuth 的“测试用户”，确认弹窗里选的是同一账号 |
| `Google Drive API has not been used…` 或 403 | 第一步的 Google Drive API 尚未启用，或当前项目选错了 |
| `invalid_client`、401 或登录又过期 | 客户端 ID 复制不完整／来错了项目，重新复制“Web 应用”的客户端 ID；或隔一会儿再点一次连接 |
| 手机点了没弹窗 | 允许浏览器为 `caiyez.github.io` 显示弹窗；关闭广告拦截后重试 |
| 显示已连接，但另一台设备没记录 | 两端都点一次“立即同步”；确认是同一个 Google 账号、同一个客户端 ID、同一个文件夹名 |
| 想换一个 Google 账号重新授权 | 在本机设置里把客户端 ID 改回或保持正确值并保存，清掉授权状态后重新点连接；或者重新创建一份 Web 客户端 |

应用只用到 `drive.file`，这不是完全访问 Drive 的权限。若以后你删除这个 Google Cloud 项目或客户端 ID，授权会失效，需要重新创建一个客户端。同步也不是备份：仍建议定期在设置里导出完整 JSON，并保留在私人位置。
