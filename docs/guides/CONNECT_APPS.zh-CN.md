# YOYI 全生态控糖 App 接入与日常使用教程

[English](CONNECT_APPS.md) | **简体中文**

部署好你的 YOYI 站点后，打开网站点右上角 **「解锁」**，输入你设置的 `API_SECRET`，进入 **「设置 → 血糖数据源」**，页面里已经针对每种主流 App 自动拼好了带复制按钮的专属连接地址：

![YOYI 设置中心：按 App 一键获取专属接入地址](../assets/screenshots/settings-connect-zh.png)

> **下文统一示例**：假设你的 YOYI 网址为 `https://your-yoyi.pages.dev`，管理员密码为 `YourStrongSecret2026`。实际填写时请替换为你的真实网址与密码（部署完成下载的 `.txt` 备份里已经全部帮你拼好了）。

---

## 1. 欧态（Ottai）/ 硅基 / 其他标准直传 App（URL + API Key）

> **实测状态**：欧态（Ottai）真机直连实测通过；硅基等同样使用标准 Nightscout `网址 + API Key` 的国产 App 协议一致。

**第一步：在 YOYI 后台获取连接信息**——解锁后进入 **设置 → 血糖数据源 → 点击「硅基 / 欧态 / 其他」**，直接点击复制干净的主站地址与 `API Key / API_SECRET`（点击眼睛图标可核对明文）：

![YOYI 后台：硅基 / 欧态 / 其他通用 App 连接页](../assets/screenshots/settings-app-standard-zh.png)

**第二步：填入 App 设置**——这类 App 通常把「网址」和「密钥」分成两个输入框，**最容易踩的坑是往网址后面多加 `/api/v1/`**，请注意不要加：

| 字段名 | 正确填写示例 | 常见错误（不要这样填） |
| --- | --- | --- |
| **服务器地址 / Nightscout URL** | `https://your-yoyi.pages.dev` | ~~`https://your-yoyi.pages.dev/api/v1/`~~ |
| **API 密钥 / API Secret** | `YourStrongSecret2026` | 漏掉大小写或带前后空格 |

保存并开启上传开关后，等待 1–5 分钟刷新 YOYI 首页即可看到实时血糖与趋势箭头。

---

## 2. xDrip+（Android）

> **实测状态**：Android 真机上传模式与 Nightscout 跟随模式均已实测通过。

### 场景 A：用 xDrip+ 上传血糖到 YOYI（主机）

**第一步：在 YOYI 后台一键复制拼好格式的地址**——解锁后进入 **设置 → 血糖数据源 → 点击「xDrip+」**，YOYI 已经帮你把密码、`@`、域名和 `/api/v1/` 全部拼成了一整行，点 **复制** 即可（不需要自己手敲拼装）：

![YOYI 后台：xDrip+ 一键同步地址页面](../assets/screenshots/settings-app-xdrip-zh.png)

**第二步：在手机 xDrip+ 中粘贴并开启同步**：
1. 打开 xDrip+ → 左上角菜单 → **设置 → 云上传 → Nightscout 同步设置 (REST-API)**；
2. 开启 **启用**；
3. 点击 **远程网址基本URL**，直接粘贴刚才在 YOYI 后台复制的整行地址（格式：`https://YourStrongSecret2026@your-yoyi.pages.dev/api/v1/`，**密码与域名间用 `@` 连接，末尾带 `/api/v1/`**）并点确定；
4. 按需保持移动数据上传与电池/治疗上传开启，返回主屏等待下一个读数，YOYI 首页左上角绿点常亮并显示实时血糖即成功。

### 场景 B：用 xDrip+ 从 YOYI 拉取血糖（跟随端 / 配合欧态直传）

如果你已经让欧态/硅基直接上传到了 YOYI，想让另一台安卓手机或本机 xDrip+ 跟随看数：

1. 在 xDrip+ → **设置 → 硬件数据源** 中选择 **Nightscout 跟踪器（Nightscout Follower）**；
2. 在 **Nightscout 跟踪网址** 填入：`https://your-yoyi.pages.dev/`（若站点开启了私密保护，请改填 YOYI「设置 → 隐私与分享」生成的带 `token=` 地址或 `https://密码@域名/`）；
3. **重要防循环提醒**：开启跟随模式时，请务必确认 **云上传 → Nightscout 同步（REST-API）** 处于**关闭**状态，避免把刚拉下来的数据又传回去。

![xDrip+ 接入 YOYI 三步实拍](../assets/guides/xdrip-setup-steps.png)

<details>
<summary>查看 xDrip+ Pixel 7 真机填写操作录屏（GIF）</summary>
<br />
<img alt="xDrip+ 接入 YOYI 真机录屏" src="../assets/guides/xdrip-connect-demo.gif" width="300" />
</details>

---

## 3. AndroidAPS（AAPS 4.0+ · NSClientV3 闭环）

> **实测状态**：Pixel 7 真机 **AndroidAPS 4.0.2** 全链路实测通过——完整兼容 Nightscout `15.0.9`、支持 Master–Client 远程控制（QR 码/PIN 配对、自动签发 `aaps-client` 角色与专属客户端令牌、签名 Ping-Pong、Food 实时推送）及 Virtual Pump + OpenAPS SMB（详见 [三大闭环测试报告](../TEST_REPORT_CLOSED_LOOP.md)）。

**第一步：在 YOYI 后台直接复制 AAPS 连接信息（无需额外生成令牌）**
1. 解锁后进入 YOYI **设置 → 血糖数据源 → 点击「AAPS 闭环」**；
2. 依次点击 **复制** 获取 **`Nightscout URL`** 与 **`访问令牌（即 API_SECRET）`**（YOYI 原生支持直接使用你的管理员密码 `API_SECRET` 接入 NSClientV3，开箱即用）：

![YOYI 后台：AAPS 闭环连接信息页面](../assets/screenshots/settings-app-aaps-zh.png)

**第二步：在手机 AndroidAPS 4.0 中依次填入网址与访问令牌**
1. 打开 AndroidAPS → 左上角菜单 → **配置 → 通讯 → 勾选 NSClientV3**；
2. 点击 NSClientV3 展开卡片中的 **设置**；
3. 点击 **Nightscout URL(网址)**，填入复制的主站网址 `https://your-yoyi.pages.dev`（**不要加 `/api/v1/`**）并点确定；
4. 点击 **Nightscout 访问令牌**，将刚才复制的 **`访问令牌（即 API_SECRET）`** **在「在此输入密码」与「确认密码」两栏各粘贴一遍**并点确定；
5. 回到 **打开插件（NSClientV3）**，状态栏显示 **Connected / Synced**、且 YOYI 首页同步出 `IOB`、`COB`、闭环状态与未来虚线预测曲线即表示全链路跑通。

![AndroidAPS 4.0 接入 YOYI 四步实拍（含网址与访问令牌）](../assets/guides/aaps-setup-steps.png)

<details>
<summary>查看 AndroidAPS 4.0 Pixel 7 真机完整操作录屏（含填写网址与令牌，GIF）</summary>
<br />
<img alt="AndroidAPS 4.0 接入 YOYI 真机录屏" src="../assets/guides/aaps-connect-demo.gif" width="300" />
</details>

---

## 4. Loop（iOS 闭环）

> **实测状态**：iOS 模拟器官方 Loop v3.14.15（MockCGM + MockPump）全链路实测 22/22 全通（详见 [三大闭环测试报告](../TEST_REPORT_CLOSED_LOOP.md)）。

**第一步：在 YOYI 后台复制 Loop / Trio 专用连接信息**——解锁后进入 **设置 → 血糖数据源 → 点击「Loop / Trio」**，依次复制 **站点网址 (URL)** 与 **API Key / API_SECRET**（Trio 同样使用这一页）：

![YOYI 后台：Loop / Trio 连接信息页面](../assets/screenshots/settings-app-loop-zh.png)

**第二步：在 iPhone Loop 中填入并登录**：
1. 打开 Loop → **Settings（设置）→ Services（服务）→ 添加服务 → Nightscout**；
2. 点击 **Login（登录）**，填入：
   - **Site URL**：`https://your-yoyi.pages.dev`（不要加 `/api/v1/`）
   - **API Secret**：`YourStrongSecret2026`
3. 点击登录，Loop 会自动通过 `/api/v1/experiments/test` 验密并同步 Profile；
4. 完成后即可自动上传 CGM 血糖、推注大剂量（内置防重传双算保护）、碳水、Temporary Override 覆盖以及 6 小时预测曲线。

![Loop 接入 YOYI 三步实拍](../assets/guides/loop-setup-steps.png)

<details>
<summary>查看 Loop 模拟器填写操作录屏（GIF）</summary>
<br />
<img alt="Loop 接入 YOYI 实操录屏" src="../assets/guides/loop-connect-demo.gif" width="300" />
</details>

---

## 5. Trio（iOS 闭环）

> **实测状态**：iOS 模拟器官方 Trio v1.0.2（oref1 + SMB + Override + Nightscout-as-CGM）全部 14 个 Nightscout 接口 104/104 全通（详见 [三大闭环测试报告](../TEST_REPORT_CLOSED_LOOP.md)）。

1. 打开 Trio → **Settings（设置）→ Services（服务）→ Nightscout**；
2. 填入：
   - **URL**：`https://your-yoyi.pages.dev`
   - **Password / API Secret**：`YourStrongSecret2026`
3. 点击 **Connect to Nightscout**，确认显示连接成功；
4. 按需开启 **Allow Uploads**、**Fetch Treatments**（YOYI 已完整实现 Trio 所需的 `$exists` + `$and` 防自回声过滤，避免碳水双算）或 **Use Nightscout as CGM**。

![Trio 接入 YOYI 三步实拍](../assets/guides/trio-setup-steps.png)

<details>
<summary>查看 Trio 模拟器填写操作录屏（GIF）</summary>
<br />
<img alt="Trio 接入 YOYI 实操录屏" src="../assets/guides/trio-connect-demo.gif" width="300" />
</details>

---

## 6. 手表 / 桌面小组件、家人分享、提醒推送与老站搬家

### 手表与桌面小组件（`/pebble` 接口）

支持 Pebble JSON 协议的 Garmin 表盘、Apple Watch 第三方表盘（如 Sugarmate / GlucoTracker / WatchDrip）或桌面小组件，直接填写：

```text
https://your-yoyi.pages.dev/pebble?units=mmol
```
*(若使用 mg/dL，请把末尾改为 `?units=mgdl`；私密模式下请追加 `&token=<家人只读令牌>`)*

### 一键分享给家人看糖（私密安全）

1. 解锁后进入 **设置 → 隐私与分享**；
2. 选择 **私密保护（推荐）**，陌生人即使拿到网址也无法查看；
3. 点击 **生成家人只读链接**，把链接发到微信给家人点开即可实时看糖（页面打开瞬间会自动把 `?token=` 从地址栏抹除，避免截屏泄露，且只读不可误操作修改任何数据）。

### 7 渠道低高糖提醒与桌面静音

进入 **设置 → 提醒与通知**，可按场景一键套用阈值预设并添加 **Bark（推荐 iOS）、Telegram、企业微信、飞书、钉钉、Pushover 或通用 Webhook**。如果某台旧手机/平板只用来放桌面当安静的时钟看板，可在该设备右上角 **「显示」** 菜单里单独关闭 **「提醒横幅」**，丝毫不影响其他设备接收推送。

### 从老 Nightscout / NSCF 一键迁移历史数据

进入 **设置 → 数据迁移**，填入旧 Nightscout 地址与密钥（如有），点击检测即可分批断点拉取历史血糖、治疗、配置与食物记录；已存在的记录会自动去重跳过（0 额外写行）。

### 关于雅培 LibreLinkUp 与 Dexcom Share

YOYI 已内置云端拉取连接器（在 **设置 → 血糖数据源** 中可见），但目前处于 **内测阶段（尚未经过真实官方账号实测）**，暂不保证可用性；日常使用强烈建议优先通过手机 App 上传。
