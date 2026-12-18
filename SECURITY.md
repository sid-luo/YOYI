# 安全政策 / Security Policy

## 支持的版本 / Supported Versions

YOYI 采用按日期编号的持续发布策略（例如 `v20261217`），仅对当前最新正式版本提供安全更新。你可随时前往 `https://install.hiyoyi.com/upgrade/` 无损原地升级。

Only the latest dated release (e.g. `v20261217`) receives security fixes. You can upgrade in-place anytime via `https://install.hiyoyi.com/upgrade/`.

## 如何报告安全漏洞 / Reporting a Vulnerability

**请勿在公开 GitHub Issue、讨论区或社交媒体中披露未修复的安全漏洞。**

**Please DO NOT disclose unpatched security vulnerabilities in public GitHub issues or social media.**

请通过以下私密渠道联系维护者：

1. 使用本仓库的 **GitHub Private Vulnerability Reporting（Security → Advisories → Report a vulnerability）**（首选）。
2. 若该功能暂未开启，请先通过维护者公开主页（`https://x.com/Sid_Luo`）私信取得联系。

报告时请尽量附带：
- 受影响模块（主站 Worker / 认证与令牌 / 安装站 `install.hiyoyi.com` / 数据导出与提醒）
- 复现步骤或最小 PoC
- 潜在安全影响评估（如越权读/写、认证绕过、XSS、CSRF 等）

我们通常会在 **72 小时内**确认收到，并在修复与回归验证后第一时间发布无损升级版本。

## 医疗与安全边界声明 / Non-Medical Boundary

YOYI 为个人开发的开源软件，开发者不具备任何医疗及相关专业资质，本软件亦未在任何国家或地区申请或获得医疗器械认证，无法提供任何医疗建议、诊断或治疗手段。YOYI 不具备直接控制胰岛素泵或注射胰岛素的能力；所有数据完全运行并存储于用户自己的 Cloudflare 账号中。
