# YOYI 快速部署与无损升级指南

[English](QUICK_INSTALL.md) | **简体中文**

> [!IMPORTANT]
> **非医疗器械免责声明**：YOYI 为个人开发的开源软件，开发者不具备任何医疗及相关专业资质，本软件亦未在任何国家或地区申请或获得医疗器械认证，无法提供任何医疗建议、诊断或治疗手段。若你正在使用闭环系统，在本软件中录入碳水、临时目标等记录可能会同步并影响闭环软件的判断——这属于闭环软件自身行为，本软件不具备控制胰岛素泵或直接注射胰岛素的能力。

YOYI 提供 **两种一键部署方式**（以及面向开发者的命令行方式），全部运行在你自己的 Cloudflare 免费账号中，无需购买服务器或数据库。

| 对比项 | 模式一：网页快速安装器（推荐） | 模式二：GitHub 一键部署 |
| --- | --- | --- |
| 是否需要 GitHub 账号 | **不需要** | 需要 |
| 是否需要命令行 | **不需要** | 不需要 |
| 预计部署耗时 | **约 1 分钟**（注册好 Cloudflare 账号后） | 约 2–3 分钟 |
| 静态资源上传方式 | **Cloudflare 机房内部直传**（0 字节走本地网络） | Cloudflare Builds 拉取 GitHub 自动构建 |
| 默认访问入口 | 自动生成 `*.pages.dev` + 备用 `*.workers.dev` | `*.workers.dev`（可自绑自定义域名） |
| 配置备份文件 | 部署完成一键下载本地 **`.txt` 备份文件** | 在 Cloudflare Dashboard 查看环境变量 |
| 后续升级 | 支持 `/upgrade/` **网页一键无损升级** | 同步 GitHub 仓库触发自动构建 |

---

## 模式一：无 Git 网页快速安装器（推荐）

![YOYI 快速安装 3 步演示](../assets/screenshots/yoyi-installer-demo.gif)

> YOYI 网页快速安装站源码已内置于本仓库 [installer/](../../installer) 目录。整个过程完全通过 Cloudflare 官方 OAuth 授权，静态文件与 Worker 代码在 Cloudflare 边缘机房内部直接流式传输，不经过你的本地网络下载或上传，也不覆盖你账号中已有的任何项目。

### 准备工作

只需要一个免费的 [Cloudflare 账号](https://dash.cloudflare.com/sign-up)。

### 第一步：授权连接 Cloudflare 账号

打开 YOYI 快速安装页，点击 **「连接 Cloudflare 账号」**，在 Cloudflare 官方授权页登录并同意授予本次部署所需的 3 项最小权限（`User Details Read`、`Workers Admin`、`Pages Write`）。

![第一步：连接 Cloudflare 账号](../assets/screenshots/installer-zh-step1.png)

### 第二步：设置强密码与初始偏好

授权返回后：

1. 点击 **「随机生成强密码」**（或自行输入不少于 12 位、同时包含大小写字母与数字的密码），作为你的 `API_SECRET`；
2. 选择默认血糖单位（**`mmol/L`** 或 **`mg/dL`**）；
3. 选择首页隐私模式（推荐 **`私密保护`**，只有输入密码或通过你生成的家人链接才能查看）；
4. 点击 **「一键部署到我的 Cloudflare」**，等待片刻（通常 1 分钟内）即可自动完成。

![第二步：设置管理员密码与偏好](../assets/screenshots/installer-zh-step2.png)

### 第三步：立即下载配置备份 (.txt)

部署完成后，临时授权会被服务端**自动立即撤销**。结果页会展示你的专属 `*.pages.dev` 主访问地址、备用 `*.workers.dev` 地址以及刚才设置的密码。

> **强烈建议点击绿色按钮「下载配置备份 (.txt)」**：该文件完全在你的浏览器本地生成（不会上传到任何服务器），里面已经帮你整理好了 xDrip+、AndroidAPS、Loop/Trio 与欧态/硅基的接入信息，方便随时查阅或换新手机时使用。

![第三步：部署完成并下载配置备份 txt](../assets/screenshots/installer-zh-step3.png)

### 以后如何无损升级？

当 YOYI 发布新版本时，打开安装站的 **`/upgrade/`** 页面，连接同一个 Cloudflare 账号：
1. 页面会自动识别你之前通过快速安装器创建的 YOYI 实例；
2. 勾选确认后点击 **「开始无损升级」**；
3. 升级过程只更新 Worker 代码与前端界面，**100% 保留原有历史血糖数据、访问网址、密码与全部自定义设置**。

---

## 模式二：通过 GitHub 一键部署到 Cloudflare

如果你本来就有 GitHub 账号，或者希望把代码保存在自己的 GitHub 私有仓库中：

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/sid-luo/YOYI)

1. 点击上方橙色的 **Deploy to Cloudflare** 按钮，登录 Cloudflare；
2. 在 **Git account** 处关联你的 GitHub 账号，并建议勾选 **Create private Git repository**（创建私有仓库）；
3. 在环境变量 **API_SECRET** 栏填入你的管理员密码（**至少 12 位，同时包含大写字母、小写字母与数字**）；
4. 按需调整 `DISPLAY_UNITS`（`mmol` 或 `mg`）与 `AUTH_DEFAULT_ROLES`（`readable` 公开只读 / `denied` 默认私密）；
5. 点击 **Deploy**，等待约 1–2 分钟构建完成后，打开页面生成的 `*.workers.dev` 网址即可开始使用。

> 忘记密码时，可随时登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → 点击你的 `yoyi` 实例 → **Settings → Variables and Secrets** 查看或修改 `API_SECRET`。

---

## 模式三：本地命令行部署（适合开发者）

```bash
git clone https://github.com/sid-luo/YOYI.git
cd yoyi
npm install
npx wrangler login
npx wrangler secret put API_SECRET
npx wrangler deploy
```

---

## 下一步：接入你的控糖 App

部署完成后，继续阅读 [全生态控糖 App 接入与使用教程](CONNECT_APPS.zh-CN.md)，把欧态、硅基、xDrip+、AndroidAPS、Loop 或 Trio 连接到你的 YOYI 站点。
