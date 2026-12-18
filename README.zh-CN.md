<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-zh-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-zh-light.png" />
  <img alt="YOYI — 极简、免费、一键部署的个人控糖看板" src="docs/assets/banner-zh-light.png" />
</picture>

# YOYI — 永久免费的 Cloudflare 无服务器 Nightscout 替代方案

[English](README.md) | **简体中文** · 🌐 [官方网站](https://hiyoyi.com) · ⚡ [10 秒一键部署](https://install.hiyoyi.com) · 👀 [在线体验 Demo](https://demo.hiyoyi.com) · 📖 [连接教程](https://hiyoyi.com/guides/)

**YOYI** 是一款基于 **Cloudflare Workers + SQLite** 开发的开源免费 **Nightscout 替代方案**，永久运行在 Cloudflare 免费套餐内，全面兼容 **Nightscout 生态协议**（API v1 / v2 / v3、`/pebble`、WebSocket 与 Socket.IO）。

全面兼容意味着：你可以继续沿用熟悉的 CGM 上传工具、手表表盘与闭环系统，无需改变原有习惯，只需把连接地址指向自己的 YOYI 即可正常使用。同时，YOYI 也围绕日常体验加入了简洁的界面、四套主题、近 3 日曲线对比、隐私访问控制与多渠道通知等功能。

YOYI 是独立的开源社区项目，并非 Nightscout 官方发布。YOYI 后端核心不到 **300 KB**（压缩后约 **62 KB**），全部前端页面加上 10 国语言包也只有约 **572 KB**（压缩后约 **175 KB**），相对于原版 Nightscout 约 **24 MB** 的前端资源包缩小了 **40 倍以上**，可以轻松运行在你自己的免费 Cloudflare 账号里，无需额外租用服务器或单独维护数据库；甚至不需要为域名操心，可以直接使用 Cloudflare 免费提供的 `pages.dev` 和 `workers.dev` 地址。

> [!IMPORTANT]
> **非医疗器械免责声明**：YOYI 为个人开发的开源软件，开发者不具备任何医疗及相关专业资质，本软件亦未在任何国家或地区申请或获得医疗器械认证，无法提供任何医疗建议、诊断或治疗手段。若你正在使用闭环系统，在本软件中录入碳水、临时目标等记录可能会同步并影响闭环软件的判断——这属于闭环软件自身行为，本软件不具备控制胰岛素泵或直接注射胰岛素的能力。

---

## 一键部署（提供两种模式）

两种模式均由你自己配置并部署在个人免费的 Cloudflare 账号内，数据完全归你自己所有：

### 模式一：无 Git 网页快速安装器（推荐）

- **极速上手，约 10 秒部署上线**：只要注册好免费的 Cloudflare 账号，无需 GitHub、无需命令行，点几下即可完成部署；
- 自动生成 `*.pages.dev` 推荐访问入口与 `*.workers.dev` 备用地址，部署完成立即自动撤销临时授权，并提供 **一键本地下载 `.txt` 配置备份文件**（内含各大 App 现成填入格式）；
- 支持通过 **`/upgrade/` 网页一键无损升级**，完整保留历史血糖数据、访问地址、密码与全部自定义设置；
- 详细图文流程见 [快速部署与升级指南](docs/guides/QUICK_INSTALL.zh-CN.md)，安装器源码与自托管说明见 [installer/README.md](installer/README.md)。

<details>
<summary>查看快速安装 3 步动态演示（GIF）</summary>
<br />
<img alt="YOYI 快速安装 3 步演示" src="docs/assets/screenshots/yoyi-installer-demo.gif" width="640" />
</details>

### 模式二：通过 GitHub 一键部署到 Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/sid-luo/yoyi)

点击上方橙色按钮即可自动复制一份私有仓库到你的 GitHub 账号，按提示填入不少于 12 位（含大小写字母与数字）的 `API_SECRET` 即可自动完成构建与部署。详细图文步骤见 [快速部署与升级指南](docs/guides/QUICK_INSTALL.zh-CN.md)。

---

## 界面与四套主题

内置 **深岩（默认）/ 纯黑 OLED / 电子纸 / 纸白** 四套克制主题，回归真实 CGM 离散圆点走势，支持 48 小时丝滑拖拽缩放、**近 3 日同时刻灰线对比**与原生 10 国语言：

![YOYI 四套主题全景展示（含近 3 日灰线对比）](docs/assets/screenshots/themes-showcase.png)

### 手机竖屏与周期统计报表

| 手机竖屏实拍（390×844） | 周期数据统计与 24h AGP 图谱 |
| :---: | :---: |
| <img alt="YOYI 手机竖屏界面" src="docs/assets/screenshots/mobile-showcase.png" width="420" /> | <img alt="YOYI 周期数据统计与本地导出" src="docs/assets/screenshots/reports-zh.png" width="480" /> |

---

## 为什么做 YOYI？

和糖尿病共处本身就需要倾注太多精力，不该再花时间去为云服务器、数据库续费和繁琐运维操心。

我们致力于打造一款易用、稳定、免费且功能强大的开源云端 CGM 软件。

作为 Nightscout 的长期受益者，由衷感谢 **Nightscout** 开源社区的前辈们，并致以最诚挚的敬意。Nightscout 奠定了整个开源控糖生态的通用协议标准，多年间造福了无数糖友。

---

## 生态兼容与接入教程

所有主流控糖 App 的前后台对照图文与真机录屏教程，请查看：**[全生态控糖 App 接入与使用教程](docs/guides/CONNECT_APPS.zh-CN.md)**

| 应用 / 生态 | 接入教程 |
| --- | --- |
| **AndroidAPS（AAPS 4.0+ · NSClientV3）** | [接入教程（含 YOYI 后台与令牌步骤）](docs/guides/CONNECT_APPS.zh-CN.md#3-androidapsaaps-40--nsclientv3-闭环) · [三大闭环测试报告](docs/TEST_REPORT_CLOSED_LOOP.md) |
| **Loop（iOS 闭环）** | [接入教程](docs/guides/CONNECT_APPS.zh-CN.md#4-loopios-闭环) |
| **Trio（iOS 闭环）** | [接入教程](docs/guides/CONNECT_APPS.zh-CN.md#5-trioios-闭环) |
| **xDrip+（Android 上传 / 跟随）** | [接入教程（含 YOYI 一键地址）](docs/guides/CONNECT_APPS.zh-CN.md#2-xdripandroid) |
| **欧态（Ottai）/ 硅基等标准直传 App** | [接入教程](docs/guides/CONNECT_APPS.zh-CN.md#1-欧态ottai-硅基--其他标准直传-appurl--api-key) |
| **xDrip4iOS / Juggluco / GlucoDataHandler 与手表 `/pebble`** | [接入教程与家人分享 / 推送 / 数据迁移](docs/guides/CONNECT_APPS.zh-CN.md#6-手表--桌面小组件家人分享提醒推送与老站搬家) |
| **雅培 LibreLinkUp / Dexcom Share** | 内测中 |

---

## 安全说明

YOYI 为个人开发的独立、非官方开源软件，**不是** Nightscout 官方版本。开发者不具备任何医疗及相关专业资质，本软件亦未在任何国家或地区申请或获得医疗器械认证或审批，无法提供任何医疗建议、诊断或治疗手段，也不提供有保证的技术或医疗支持。若你正在使用闭环系统，在本软件中录入碳水、临时目标等记录可能会同步并影响闭环软件的判断——这属于闭环软件自身行为，本软件不具备控制胰岛素泵或直接注射胰岛素的能力。任何自行部署或使用本项目的个人，均需自行负责构建、配置、安全、维护与运行，并自行承担使用风险。

YOYI 的正常使用依赖网络连接与 Cloudflare 服务可用性。**请勿**将其作为了解血糖数值或趋势的唯一方式，更**不得**将其作为诊断、治疗或胰岛素剂量决策的唯一依据。请始终为网络或服务意外中断做好准备，并保留独立测糖手段。

以上安全原则沿用 [Nightscout 官方安全指引](https://nightscout.github.io/) 的核心精神。

---

## 开源协议与致谢

本项目采用 **`AGPL-3.0-only`** 协议开源（详见 [LICENSE](LICENSE)）。

衷心感谢 [Nightscout](https://github.com/nightscout/cgm-remote-monitor)、[AndroidAPS](https://github.com/nightscout/AndroidAPS)、[Loop](https://github.com/LoopKit/Loop)、[Trio](https://github.com/nightscout/Trio)、[xDrip+](https://github.com/NightscoutFoundation/xDrip) 以及整个开源糖尿病社区的所有先驱与贡献者。
