# YOYI（原研发代号 Lightscout）主流闭环实机与模拟器测试验收报告

> **测试原则**：本项目面向糖尿病患者日常监测与闭环（APS）数据同步，涉及胰岛素剂量决策展示与治疗记录完整性。所有测试均以**真实客户端源码构建**、**真实 Cloudflare Workers + Durable Objects SQLite 边缘运行**、**全链路抓包零 4xx/5xx**、**防重放不双倍给药**、**CF 免费配额留足余量**为验收底线。  
> **安全边界**：本报告不含任何真实密钥、Token 或生产域名；所有模拟测试均运行于独立隔离租户，严禁污染真机默认数据。

---

## 一、测试总览矩阵

| 序号 | 客户端生态 | 测试平台与版本 | 泵 / CGM 来源 | 接入协议 | 核心验收结论 | 对应提交 |
|---|---|---|---|---|---|---|
| 1 | **AndroidAPS (AAPS)** | Google Pixel 7 真机（Android 17），源码编译 `AndroidAPS 4.0.1`（`9c8787bc00`） | Virtual Pump（虚拟泵）+ OpenAPS SMB + xDrip+ 真机实时 CGM | API v3 + Socket.IO (`/storage` & `/alarm`) | **全绿通过**：双向实时同步、删除广播、重连风暴根治（DO 调用降幅 **99.4%**） | `9c6d6dc` → `e57bab3` |
| 2 | **Loop** | macOS Xcode 27.2 虚拟 `iPhone 18 Pro`（iOS 27.2），源码编译官方 `Loop v3.14.15 (57)` | `CGM Simulator` + `Pump Simulator`（闭环开启） | API v1（`GET/POST/PUT/DELETE`） | **全绿通过**：22/22 请求 `200 OK`（0 错），自动闭环基础率、碳水/大剂量、自动重传去重、覆盖启停、改删全通 | `563df3d` → `d2c8348` |
| 3 | **Trio（原 iAPS）** | macOS Xcode 27.2 虚拟 `iPhone 18 Pro`（iOS 27.2），源码编译官方 `Trio v1.0.2 (1)`（`main 0b29cd5`） | `Glucose Simulator` / `Nightscout as CGM` + `Pump Simulator`（oref1 + SMB 闭环开启） | API v1（全部 14 个方法） | **全绿通过**：两轮累计 **104/104** 请求 `200 OK`（0 错），含导入配置、自动 SMB 与临时基础率、防回声不双算、临时目标、覆盖启停删除重建、删碳水、Lightscout 作 CGM 驱动闭环全通 | `29b6749` |
| 4 | **六大协议 & 高并发医疗压测** | Vitest 本地回归 + Cloudflare 边缘在线压测（隔离租户） | Loop / Trio / xDrip4iOS / Juggluco / GDH / Reporter | API v1 / v2 / v3 / `/pebble` / `/ws` | **全绿通过**：本地 **28/28** 全绿；边缘 30 路并发 `30/30 200`、10 路同 `syncIdentifier` 竞态 0 双倍推注、500 条重放 0 写行 | `563df3d` → `29b6749` |

---

## 二、测试一：AndroidAPS 4.0.1（Pixel 7 真机 + 虚拟泵）实测记录

### 2.1 测试环境
- **手机端**：Google Pixel 7（Android 17），同时运行原有真机 `xDrip+`（每 5 分钟上传真实血糖，全程零干扰）与本机源码编译的 `AndroidAPS 4.0.1`（Virtual Pump + OpenAPS SMB + `LocalProfile1` + NSClientV3）。
- **服务端**：Cloudflare Workers + Durable Objects SQLite 独立预览实例 `lightscout-preview`（默认租户）。

### 2.2 端到端实测用例与证据

| 用例编号 | 操作场景 | 实测结果与核心证据 | 状态 |
|---|---|---|---|
| AAPS-01 | NSClientV3 首次换票与全量拉取 | 自动以 `API_SECRET` 换取 JWT，获得全集合 `crud` 权限；首次全量拉取 468 条 SGV，后续每 5 分钟精准增量拉取 1 条（带弱 `ETag` 游标），零 4xx/5xx | 通过 |
| AAPS-02 | 双机并发防覆盖（xDrip+ 电量 + AAPS 泵/闭环） | `/api/v2/properties` 与 `/pebble` 同时呈现 xDrip+ 血糖/电量（`80%`）与 AAPS `LocalProfile1`、Virtual Pump 余量（`50U`）、OpenAPS SMB 建议及 `IOB/COB`，互不覆盖 | 通过 |
| AAPS-03 | 长连接稳定性与防风暴实测 | 根治 Engine.IO v4 `polling -> websocket` 带 `sid` 升级竞态后，50 分钟 Cloudflare 边缘实测 DO 调用由 `9,740 次/小时` 降至 `~49–61 次/小时`（降幅 **99.4%**），Worker 平均 CPU `0.83 ms` | 通过 |
| AAPS-04 | AAPS 端记录摄入碳水 `30g` | 0.34s 上传 `POST /api/v3/treatments` 返回 `◄ ADDED OK CA` 并回写 `nightscoutId`，OpenAPS SMB 立刻生成 `COB=30` 及 `COB/ZT/IOB/UAM` 四条预测曲线 | 通过 |
| AAPS-05 | AAPS 虚拟泵手动注射大剂量 `1.5 U` | `CommandBolus enacted: true` → 0.35s 上传返回 `◄ ADDED OK BS`，云端实时呈现 `IOB=1.50U`、`COB=30g`、`LastBolusAmount=1.5`，临床报表当日汇总同步 `30g / 1.5U` | 通过 |
| AAPS-06 | AAPS 调整基础量（`LocalProfile1 120%`，30 分钟） | `ProfileSwitch` + `EffectiveProfileSwitch` 全绿上传、队列 `Remaining: 0`；Lightscout 领域引擎算出的 `basal=0.96 U/h, ISF=2.33, IC=8.33, dia=8h` 与 AAPS 本机计算完全吻合 | 通过 |
| AAPS-07 | AAPS 端删除 `30g` 碳水同步 | 触发 API v3 软删返回 `◄ UPDATED OK CA`，300ms 内向在线端广播 `◄ WS DELETE treatments`，云端同步消失且队列归零 | 通过 |
| AAPS-08 | Lightscout 网页/API 反向推送至 AAPS | 写入 8 类治疗（碳水、大剂量、餐前合并自动拆条、临时基础率百分比/绝对速率、临时目标、指血校准）均在 50ms 内推送至 AAPS 且完整反序列化；删除 8 条后 AAPS 实时收到 8 条 `◄ WS DELETE treatments` | 通过 |
| AAPS-09 | 24 小时真实运行 CF 免费额度观测 | 近 24h 入库 `270 entries + 14 treatments + 363 devicestatus`，推算日请求 `971 次`（免费上限 **0.97%**）、日写行 `1,955 行`（**1.96%**）、总库 `1.04 MiB`（占单 DO 1 GB 免费上限 **0.10%**） | 通过 |

### 2.3 AAPS 实测中发现并已根治的全部缺陷
1. 空 `Authorization: Bearer` 须严格回 `401` 触发 AAPS 自动换票（`auth-service.ts`）；
2. 补齐 `GET /api/v2/authorization/debug/check/:permission`（`v2.ts`）；
3. 全部 API v3 GET/history 补齐弱 `ETag`、`/api/v3/lastModified` 空集合返回 `0` 且含复数 `foods` 路由（`v3.ts`）；
4. 补齐 Engine.IO v4 `polling -> websocket` 带 `sid` 完整内存状态机与 `2probe` 门控防 0ms `"6"` 重连风暴（`realtime.ts`）；
5. 补齐 `DELETE` 实时向 `/storage` 推送 `["delete", {"colName", "identifier"}]`（`realtime.ts`、`v1.ts`、`v3.ts`）；
6. 兼容 AAPS 4.0.1 `iCfg.insulinEndTime` 解析 `dia=8h`（`profile.ts`）；
7. 网页端 `Meal Bolus` 同时填碳水和胰岛素自动拆两条，避免 AAPS 丢碳水（`app.js`）。

---

## 三、测试二：官方 Loop v3.14.15 (57)（虚拟 iPhone 18 Pro + 模拟泵）实测记录

### 3.1 测试环境
- **设备端**：Xcode 27.2 + `iPhone 18 Pro`（iOS 27.2 Simulator），源码编译官方最新版 `LoopWorkspace`（`Loop v3.14.15 (57)`，开启 `SIMULATORS_ENABLED`，挂载 `CGM Simulator` + `Pump Simulator`，开启「闭环模式」）。
- **网络与隔离**：通过本地透明多租户 X 光代理（`http://127.0.0.1:8799` → 真实 Cloudflare 边缘 `lightscout-preview`，自动注入 `x-lightscout-tenant: loop-sim-live`），100% 穿透真实线上边缘、逐包记录 HTTP 往返且完全隔离默认租户真机数据。

### 3.2 端到端实测用例与 X 光抓包证据（25/25 全部 `200 OK`，`0` 报错）

| 用例编号 | 操作场景 | 实测抓包路径与关键数据 | 耗时 / 状态 |
|---|---|---|---|
| LOOP-01 | 首次登录验密与读取已有配置 | `GET /api/v1/experiments/test` → `{"status":"ok"}`；紧接着 `GET /api/v1/profile/current` 正常返回配置 | `885ms` / `301ms`，`200 OK` |
| LOOP-02 | 自动上传 Loop 疗法配置 | `POST /api/v1/profile` 上传完整 `store.Default`（基础率 `1.2 U/h`、ISF `50`、IC `15`、DIA `6h`）及 `loopSettings` | `393–889ms`，`200 OK` |
| LOOP-03 | 模拟 CGM 上报与自动闭环临时基础率 | 设置 `Constant 8.5 mmol/L` 并开启 `Upload CGM Samples` + 闭环模式，点亮绿色闭环圆环；Loop 上传 `POST /api/v1/entries`（`sgv: 153.13`，浮点毫秒时间戳自动取整）并向模拟泵自动下发 `3.0 U/h × 30 min` 高临时基础率（`enacted.received: true`），后续回落后自动取消临时基础率 | `539–962ms`，`200 OK` |
| LOOP-04 | 餐前碳水 + 系统解锁触发模拟泵注射大剂量 | 录入 `3g 🌮` 碳水 + 系统密码解锁执行 `1.10 U` 推荐大剂量；Loop 实时发出 `POST /api/v1/treatments`（`Carb Correction` & `Correction Bolus`，含 `syncIdentifier` 与 `timestamp`）及 76 点未来 6 小时预测曲线，虚拟泵储药量精确扣减至 `198.9 U` | `645–782ms`，`200 OK` |
| LOOP-05 | **医疗安全实测：大剂量自动重传去重** | 实测抓到 Loop 在 `1.10 U` 大剂量输注完毕后（2 分半后）以同一 `syncIdentifier` **自动重传**了一次 `POST /api/v1/treatments`；查询云端 `treatments` 库确认严格去重**仅存 1 条**（杜绝双倍大剂量） | `435ms`，`200 OK`，云端精确 `1` 条 |
| LOOP-06 | 自定义临时覆盖开启与提前取消 | 开启 `7.0–8.0 mmol/L` 自定义预设（`POST /api/v1/treatments` `Temporary Override`，`duration: 60`）；随后提前取消，Loop 用同一 `_id` 发 `POST` 将 `duration` 截断为 `0.996 min`，云端原地更新为 1 条 | `553–666ms`，`200 OK` |
| LOOP-07 | 编辑已有碳水并追加大剂量 | 在 Loop 历史中将 `3g` 碳水修改为 `35g`，触发 `PUT /api/v1/treatments` 原位更新 `carbs: 35`，并触发追加 `2.10 U` 大剂量 `POST /api/v1/treatments` | `718–743ms`，`200 OK` |
| LOOP-08 | 删除碳水记录云端同步 | 在 Loop 历史列表删除 `35g` 碳水，触发 `DELETE /api/v1/treatments/6b1ed2d35bab4a002db887d8` 返回 `{"ok":1,"n":1}`，查询云端确认彻底消失 | `803ms`，`200 OK` |
| LOOP-09 | 稳态挂机频率观测 | 连续挂机进入稳态后，每 5 分钟周期仅发 `3` 次普通 HTTP POST（`entries` + `treatments` + `devicestatus`），零长连接重连，全天推算仅 ~`864` 次请求（CF 免费上限 **0.86%**） | 持续 `200 OK` |

### 3.3 Loop 真机模拟实测发现并根治的缺陷
1. **即时 IOB 水位线滞后修复**（`iob-cob.ts`、`d2c8348`）：实测发现 Loop 发起大剂量瞬间上传的 `devicestatus.created_at` 与大剂量处于同一秒，但内部 `loop.iob.timestamp` 仍是 65–82 秒前旧值，导致远程端在下一轮 5 分钟闭环前短时滞后显示旧 IOB。已改为优先使用 `loop.iob.timestamp` / `openaps.iob.time` 与 `loop.cob.timestamp` 作为真实水位线；上线复测 `loop-sim-live` 租户云端 `IOB` 立刻精准呈现 **`3.20 U`**（与虚拟 iPhone 主屏 `活性胰岛素 3.20 U` 分毫不差），且下一帧到达后无缝交回不双算。
2. **泵药丸回退展示优化**（`pills.ts`、`d2c8348`）：未上报 `reservoir` 时友好回退显示 `Suspended` / `Bolusing` / 泵电池百分比。
3. **前置协议安全加固**（`563df3d`）：`/api/v1/experiments/test` 强制鉴权（无密/错密严格 `401`）、治疗回吐 `timestamp` ISO、±24h `syncIdentifier` 防重、复数 `/api/v1/profiles` 查询、`POST /api/v2/notifications/loop` 未配置 APNs 时诚实返回 `501`（绝不伪造 200）。

---

## 四、高并发医疗安全压测与 24h 亮屏低负载验证

- **自动化回归测试**：`node --check public/app.js`、`tsc --noEmit` 均 `0` 错；Vitest **9 个测试文件、28/28 项全部通过**（覆盖 Loop、Trio、xDrip4iOS、Juggluco、GlucoDataHandler、AAPS v3、实时推送、冷唤醒 SQL 预算与 CF 免费额度不变量）。
- **真实 Cloudflare 边缘高并发医疗安全压测（隔离租户）**：
  - **30 路并发混合写入风暴**（10 批 × 50 条 SGV + 10 路并发提交同一 `syncIdentifier` 2.5U 大剂量 + 5 路 `devicestatus` + 5 路 `/pebble`）：**30/30 全 `200`**，总壁钟 `820 ms`（P50 `698 ms` / P95 `825 ms`），**10 路并发大剂量库内精确 `1` 条（0 双倍注射竞态）**，500 条 SGV 零丢点；
  - **500 条 SGV 断网原样重放**：`302 ms` 返回 `200`，SQLite 额外写入 **`0` 行**；
  - **边界防御**：无过滤条件批量 `DELETE` 严格回 `400` 拒绝清空；250 字符 ReDoS 正则安全降级；畸形 JSON 立即 `400`。
- **桌面 24h 亮屏挂页低负载优化**（`22b23d2`）：
  - 改为按变增量推送（新血糖到达只推 `bgnow/delta/direction/timeago`，SQL 读行 `<= 3`；纯电量只推 `upbat`；闭环包照常满血秒推 6 项闭环指标），额度自检页加 60 秒内存缓存（二次请求 `0` 读行）；
  - Cloudflare 边缘实测：外层 Worker 平均 CPU **`0.91 ms`**（峰值 `2.95 ms`，远低于免费 10 ms 红线）；内层 DO 常规亮屏挂页推送耗时 **`0.32–6.02 ms`**。

---

## 五、测试三：官方 Trio v1.0.2（虚拟 iPhone 18 Pro + 模拟泵）实测记录

### 5.1 测试环境
- **设备端**：Xcode 27.2 + `iPhone 18 Pro`（iOS 27.2 Simulator），源码完整展开并单架构 `arm64` 原签编译官方最新版 **`Trio v1.0.2 (1)`**（`main 0b29cd5`，挂载内置 `血糖模拟器` + `泵模拟器`，开启「闭环」模式与「始终启用 SMB」，同时打开 Nightscout 上传与获取开关）。
- **网络与隔离**：因 Trio 强校验 HTTPS，在模拟器钥匙串注入本地测试 CA 并运行透明 HTTPS 多租户 X 光代理（`https://127.0.0.1:8800` → 真实 Cloudflare 边缘 `lightscout-preview`，自动注入 `x-lightscout-tenant: trio-sim-live`），100% 穿透真实线上边缘且零污染默认租户真机数据。

### 5.2 端到端实测用例与 X 光抓包证据（两轮累计 **104/104** 全部 `200 OK`，`0` 报错）

| 用例编号 | 操作场景 | 实测抓包路径与关键数据 | 耗时 / 状态 |
|---|---|---|---|
| TRIO-01 | HTTPS 连通校验与一键导入疗法配置 | 连接时发 `POST /api/v1/treatments.json`（`Trio connected`）；引导页发 `GET /api/v1/profile.json?count=1`，自动识别单位 `mmol/L`、基础率 `0.9 U/h`、ISF `2.8`、IC `12`、目标 `5.5–6.2` | `416–790ms`，`200 OK` |
| TRIO-02 | 模拟 CGM 批量回填 24h 血糖与重复重传去重 | 挂载 `血糖模拟器` 后，Trio 按 100 条/批连续 3 批上传 288 条 SGV + `Sensor Start`；后续每轮重复携带历史 SGV 时自然键精准去重（0 额外写行） | `207–658ms`，`200 OK` |
| TRIO-03 | **生死级医疗安全实测：外部碳水拉取与防回声不双算** | 预先在云端种入 1 条外部家长碳水（`15g, enteredBy: "Careportal"`）；Trio 开启「获取」后高频发出 `GET /api/v1/treatments.json?find[carbs][$exists]=true&find[$and][0][enteredBy][$ne]=Trio&...` 精准拉回 `15g`（剩余 `COB=8g`）；随后在 Trio 本地录入 `30g` 碳水（`enteredBy: "Trio"`）并经历多轮轮询，Lightscout 严格排除 Trio 自身碳水，Trio 餐食历史精确仅存 2 条（`30g` + 外部 `15g`），`COB` 稳稳停在 **`38g`**（绝不双算为 `68g`） | `229–640ms`，`200 OK`，0 回声 |
| TRIO-04 | oref1 + SMB 全自动闭环下发模拟泵 | 挂载 `泵模拟器`（200U / 100%）并切换「闭环」后，绿环亮起；oref1 结合 `8.0 mmol/L` 与 `COB=8g` 自动下发 **`SMB 0.5U`** + **`Temp Basal 2.0 U/h × 30 min`**（后续再按血糖变化自动追补 `0.5U SMB` 与 `0.45 U/h` 基础率），模拟泵储药量精准扣减至 **`198.3 U`**，`POST /api/v1/treatments.json` 与 `POST /api/v1/devicestatus.json` 全绿入库 | `241–505ms`，`200 OK` |
| TRIO-05 | 本地碳水 + 密码解锁推注手动大剂量 | 在 Trio 治疗页录入 `30g` 碳水 + 备注 + `1.2U` 大剂量，通过 iOS 密码解锁执行；分别捕获 `Carb Correction (30g)`、`Bolus (1.2U)` 与最新 `devicestatus`（含 `IOB/COB/ZT` 完整预测曲线）全绿入库 | `430–505ms`，`200 OK` |
| TRIO-06 | 临时目标（Temporary Target）创建与防自回声 | 在「调整 → 临时目标」启动 `Exercise`（`5.6 mmol/L` / `65 min`），抓包验证 `POST /api/v1/treatments.json`（`eventType: "Temporary Target"`）入库并立刻触发重算；后续 `GET find[eventType]=Temporary+Target&find[$and][0][enteredBy][$ne]=Trio...` 精准返回 `[]` 防止自回声 | `432–624ms`，`200 OK` |
| TRIO-07 | 删除本地碳水同步云端彻底清除 | 在「历史 → 餐食」左滑删除 `30g` 碳水并确认，现场抓包 Trio 发出 `DELETE /api/v1/treatments.json?find[id][$eq]=E59DE564-ACB2-4678-8FC1-D3313CC5D38C`，Lightscout 返回 `{"ok":1,"n":1}`；查询云端确认 `30g` 已清除、仅余外部 `15g`（剩余 `COB=6g`） | `691ms`，`200 OK` |
| TRIO-08 | 上线复测与 Pixel 7 真机零污染验证 | 部署修复后现场复测 `trio-sim-live` 云端 `/api/v2/properties` 与 `/pebble` 均精确对齐（`8.5 mmol/L`, `IOB=2.29U`, `COB=6g`, `Pump=198.3U`，无 `-100%` 红警）；同时查验默认租户仍纯净呈现 Pixel 7 真机 `xDrip+`（`8.7 mmol/L`, 电量 `80%`）与 `AAPS 4.0.1` | 全部通过 |
| TRIO-09 | **覆盖（Override）启停与 `DELETE` 删除重建实测** | 在「调整 → 覆盖」启动 `SickDaygg` 覆盖，抓包验证 `POST /api/v1/treatments.json`（`eventType: "Exercise", duration: 43200`）入库；随后点击「停止覆盖」确认，现场抓包 Trio 精准发出 `DELETE /api/v1/treatments.json?find[created_at][$eq]=2026-12-13T19:23:05.108Z&find[eventType][$eq]=Exercise`（返回 `{"ok":1,"n":1}`）并紧接 `POST` 重建 `duration: 1` 记录，云端查询精确仅留 1 条（无残影） | `248–526ms`，`200 OK` |
| TRIO-10 | **以 Lightscout 为纯 CGM 源（`Nightscout as CGM`）驱动闭环** | 删除 `血糖模拟器` 切换为 `Nightscout as CGM`，向隔离租户推送一条 `169 mg/dL (9.4 mmol/L, SingleUp)` 血糖；现场抓包 Trio 发出 `GET /api/v1/entries/sgv.json?count=1600&find[dateString][$gte]=...` 成功解码，Trio 主屏亮起 **`9.4 ↑ (+2.4)`** 并立刻触发绿色闭环把模拟泵从 `0 U/h` 切至 **`2.0 U/h × 30 min`**，且回传时自然键原位去重不造双点 | `238–599ms`，`200 OK` |

### 5.3 Trio 真机实测挖出并已根治的 4 项真实缺陷（commit `29b6749`，上线 `lightscout-preview` Version `5715f8be-11c0-4b8f-bb8d-97fa357b8069`）
1. **Profile 强校验 `created_at` 与 `enteredBy` 自动补全**（[generic-repo.ts](../src/store/generic-repo.ts)）：实测发现 Trio 官方 `RawFetchedProfile` Swift `Codable` 将 `created_at: String` 与 `enteredBy: String` 定义为非可选字段；若老 Nightscout 迁移来的 Profile 缺失这两个字段，Trio 引导页「导入设置」会直接解码报错。已改为在 `profileRowToDoc()` 回吐时自动补齐缺失的 `created_at`（回退 `startDate`）与 `enteredBy`（回退 `""`）。
2. **优先采信更新的 `openaps.suggested` 决策与无 `openaps.iob` 回退**（[iob-cob.ts](../src/domain/iob-cob.ts)、[pebble.ts](../src/api/pebble.ts)、[app.js](../public/app.js)）：实测发现 Trio 在手动录碳水/大剂量/改临时目标后，会先上传更新的 `openaps.suggested`（如 `COB=38`）而保留 3 分钟前的旧 `openaps.enacted`（`COB=8`），且首轮运行时 `openaps.iob` 可能为空、仅在决策对象内携带 `IOB`。已新增 `pickLatestOpenApsDecision()` 按时间戳选取较新决策，同步修复 `/api/v2/properties`、手表 `/pebble` 与前端预测曲线，消除滞后显示。
3. **屏蔽无效传感器电量（如 `-100%`）防止误红警**（[devicestatus-repo.ts](../src/store/devicestatus-repo.ts)、[pills.ts](../src/domain/pills.ts)、[pebble.ts](../src/api/pebble.ts)）：实测发现 iOS 模拟器（或未就绪电量传感器）会上报 `uploader.battery = -100`，原先会被当成低电量触发页面红色告警与手表 `"-100"` 显示。已统一校验仅采纳 `0–100` 合法区间电量。
4. **回归测试固化**：已在 [ecosystem-compat-and-stress.test.ts](../test/ecosystem-compat-and-stress.test.ts) 新增 Trio v1.0.2 专项回归用例，全量 Vitest **9 文件 28/28 在 3.28s 全绿**，总包 **256.66 KiB / gzip 55.06 KiB**（占 CF 免费 3 MiB 上限 **1.79%**）。

---

## 六、后续可选测试

- **xDrip4iOS / Shuggah（iOS 纯 CGM 客户端）**：核心接口（`POST /api/v1/entries`、`DELETE find[date][$in][]`）已通过源码审计与自动化回归测试，如有需要可进一步在虚拟 iPhone 编译实测。
