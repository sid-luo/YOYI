# YOYI 无 Git 网页快速安装与一键升级站

本目录构建独立、无状态的 **YOYI 快速安装站**（单站中英文自动切换，包含 `/` 安装页与 `/upgrade/` 一键升级页）。

## 核心架构

- **100% Cloudflare 边缘机房内部直传**：用户浏览器仅发送轻量控制指令，YOYI 发布包（Worker + 静态资源 + 10 国语言包）全部由安装站 Worker 从自身 `ASSETS` 流式直传至 Cloudflare Upload API，**0 字节经过用户本地网络下载或上传**。
- **官方 OAuth + 极简权限**：使用 Cloudflare 官方 Authorization Code + PKCE S256 + `client_secret_basic`，仅申请 `user-details.read`、`workers-scripts.admin`（兼容旧版 `workers-scripts.write`）、`page.write` 三项权限；令牌加密存放于最长 30 分钟的 `__Host-` AES-GCM `HttpOnly` Cookie，部署成功后即刻撤销。
- **零数据覆盖保护**：新安装强制使用 `If-None-Match: *`，同名冲突返回 `409` 绝不覆盖；自动在用户账号内创建随机 `yoyi-xxxxxxxx.pages.dev` Pages 入口（附带 `*.workers.dev` 备用地址）。
- **一键配置备份 (.txt)**：部署完成后在浏览器本地生成 `.txt` 备份文件，包含全部访问网址、管理员密码与主流 App 连接地址，不发回服务器。
- **无损一键升级（`/upgrade/`）**：自动发现账号中通过本安装站创建的 YOYI 实例，校验 `YOYI_INSTALL_ID` 与 `LightscoutStore` 绑定无误后，使用 `keep_bindings` 原地更新代码与静态前端，100% 保留原有 SQLite 血糖数据、域名、密码与设置。

## 本地构建与验证

在仓库根目录执行：

```bash
# 1. 从真实 YOYI 源码构建安装发布包
npm run installer:release

# 2. TypeScript 类型检查
npm run installer:check

# 3. 运行安装器单元测试
npm run installer:test

# 4. 打包演练（不执行真实部署）
npm run installer:deploy:dry
```

## 上线准备（选定长期域名后执行）

1. 在 Cloudflare Dashboard 为安装站绑定长期自定义域名（例如 `https://install.your-domain.com`），并在 `Cloudflare Dashboard → Manage Account → OAuth Apps` 创建服务端 Web OAuth Client：
   - Grant：`authorization_code`，认证方式：`client_secret_basic`
   - Redirect URI：`https://你的安装域名/oauth/callback`
   - Scopes：`user-details.read`、`workers-scripts.admin`（Dashboard 中对应 `Workers → Admin`，新建 Worker 必需；亦兼容旧版 `workers-scripts.write`）、`page.write`
2. 写入 4 个加密环境变量并部署：
   ```bash
   npx wrangler secret put INSTALLER_ORIGIN --config installer/wrangler.jsonc
   npx wrangler secret put OAUTH_CLIENT_ID --config installer/wrangler.jsonc
   npx wrangler secret put OAUTH_CLIENT_SECRET --config installer/wrangler.jsonc
   npx wrangler secret put SESSION_SECRET --config installer/wrangler.jsonc
   npx wrangler deploy --config installer/wrangler.jsonc
   ```
3. 先用 `Private` 状态完成一次测试账号验收，再通过 DNS TXT 验证并转为 `Public` 供任意用户使用。
