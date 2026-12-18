<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-en-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-en-light.png" />
  <img alt="YOYI — Minimal, free, one-click CGM companion" src="docs/assets/banner-en-light.png" />
</picture>

# YOYI — Free, Serverless Nightscout Alternative on Cloudflare

**English** | [简体中文](README.zh-CN.md) · 🌐 [hiyoyi.com](https://hiyoyi.com) · ⚡ [10-Second Quick Installer](https://install.hiyoyi.com) · 👀 [Live Demo](https://demo.hiyoyi.com) · 📖 [Setup Guides](https://hiyoyi.com/guides/)

**YOYI** is a free, open-source, drop-in **Nightscout alternative** built natively on **Cloudflare Workers + SQLite**, designed to run permanently inside Cloudflare’s free tier with full **Nightscout protocol** compatibility (API v1 / v2 / v3, `/pebble`, WebSocket & Socket.IO).

This compatibility means you can keep using your familiar CGM uploaders, watch faces, and closed-loop apps without changing your workflow—just point them to your YOYI URL. Alongside ecosystem compatibility, YOYI focuses on everyday ease of use with a calm interface, four themes, 3-day overlay comparison, privacy controls, and multi-channel notifications.

YOYI is an independent open-source community project, not an official Nightscout release. YOYI’s backend core is under **300 KB** (**~62 KB gzip**), and its complete frontend including 10 languages is only **~572 KB** (**~175 KB gzip**), over **40× smaller** compared to Nightscout’s ~24 MB frontend asset bundle. It runs effortlessly inside your own free Cloudflare account with no separate server or database to maintain, and you don’t even need to buy a domain since Cloudflare’s free `pages.dev` and `workers.dev` addresses work right out of the box.

> [!IMPORTANT]
> **Non-Medical Disclaimer:** YOYI is an independently developed open-source project. The developer holds no medical qualifications, and this software is not certified or approved as a medical device in any jurisdiction. It provides no medical advice, diagnosis, or treatment. If you use a closed-loop system, logging carbs or temporary targets here may sync to and influence your loop app’s decisions—those actions are performed solely by your loop app; YOYI cannot control an insulin pump or deliver insulin.

---

## One-Click Deployment (Two Modes)

Configure and deploy either mode directly into your own free Cloudflare account—your data stays 100% yours:

### Mode 1: No-Git Web Quick Installer *(Recommended)*

- **Live in ~10 seconds**: once you have a free Cloudflare account, no GitHub account and no CLI are needed—just click through three guided steps
- Automatically creates a `*.pages.dev` entry URL (plus a backup `*.workers.dev` URL), revokes temporary OAuth authorization immediately, and lets you **download a local `.txt` configuration backup** with ready-to-paste app URLs
- Supports **one-click in-place upgrades** (`/upgrade/`) while preserving all glucose history, URLs, secret, and settings
- Full installer source and self-hosting guide: [installer/README.md](installer/README.md) · Step-by-step walkthrough: [Quick Deployment Guide](docs/guides/QUICK_INSTALL.md)

<details>
<summary>Preview the 3-step Quick Install flow (GIF)</summary>
<br />
<img alt="YOYI Quick Installer 3-step flow" src="docs/assets/screenshots/yoyi-installer-demo-en.gif" width="640" />
</details>

### Mode 2: Deploy to Cloudflare via GitHub

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/sid-luo/yoyi)

Click the button above to copy a private repo into your GitHub account, enter a strong `API_SECRET` (≥ 12 characters with uppercase, lowercase, and numbers), and deploy automatically via Cloudflare Builds. See [Quick Deployment Guide](docs/guides/QUICK_INSTALL.md) for illustrated steps.

---

## Interface & Themes

Four calibrated themes (`Midnight` default, `Obsidian OLED`, `E-Paper`, `White`) featuring true discrete CGM dots, 48-hour smooth drag/zoom, **3-day overlay comparison**, and 10 native languages:

![YOYI four calibrated themes with 3-day comparison](docs/assets/screenshots/themes-showcase-en.png)

### Mobile & Personal Stats

| Mobile Dashboard (390×844) | Personal Stats & 24h AGP |
| :---: | :---: |
| <img alt="YOYI Mobile Dashboard" src="docs/assets/screenshots/mobile-showcase-en.png" width="420" /> | <img alt="YOYI Personal Stats & Local Export" src="docs/assets/screenshots/reports-en.png" width="480" /> |

---

## Why YOYI?

Living with diabetes already demands enough daily energy—no one should have to babysit cloud servers, renew databases, or wrestle with complex ops just to see their glucose.

We are dedicated to building an easy-to-use, reliable, free, and capable open-source cloud CGM platform.

As long-time beneficiaries of Nightscout, we owe our deepest gratitude and respect to the pioneers of the **Nightscout** open-source community. Nightscout established the open protocol foundation for the entire DIY diabetes ecosystem and has helped countless people over the years.

---

## Ecosystem Compatibility & Tutorials

Full side-by-side illustrated guides (showing both YOYI Settings and each app) plus device walkthrough GIFs: **[App Connection & Everyday Usage Guide](docs/guides/CONNECT_APPS.md)**

| App / Ecosystem | Setup Guide |
| --- | --- |
| **AndroidAPS (AAPS 4.0+ · NSClientV3)** | [Guide (YOYI Settings + URL & Access Token)](docs/guides/CONNECT_APPS.md#3-androidaps-aaps-40--nsclientv3) · [Closed-Loop Report (ZH)](docs/TEST_REPORT_CLOSED_LOOP.md) |
| **Loop (iOS Closed-Loop)** | [Guide](docs/guides/CONNECT_APPS.md#4-loop-ios-closed-loop) |
| **Trio (iOS Closed-Loop)** | [Guide](docs/guides/CONNECT_APPS.md#5-trio-ios-closed-loop) |
| **xDrip+ (Android Upload / Follower)** | [Guide (with YOYI 1-Click URL)](docs/guides/CONNECT_APPS.md#2-xdrip-android) |
| **Ottai / Sibionics (`URL + API Key`)** | [Guide](docs/guides/CONNECT_APPS.md#1-ottai--sibionics--standard-url--api-key-uploaders) |
| **xDrip4iOS / Juggluco / GlucoDataHandler & `/pebble`** | [Guide, Family Sharing, Alerts & Migration](docs/guides/CONNECT_APPS.md#6-smartwatches-pebble-family-sharing-alerts--migration) |
| **LibreLinkUp / Dexcom Share** | Beta |

---

## Safety Information

YOYI is an independently developed, unofficial open-source project and is **not** an official Nightscout release. The developer holds no medical qualifications, and this software is **not** certified, reviewed, or approved as a medical device in any jurisdiction. It provides no medical advice, diagnosis, or treatment, and comes with no warranty or guaranteed technical or medical support. If you use a closed-loop system, logging carbs or temporary targets here may sync to and influence your loop app’s decisions—those actions are performed solely by your loop app; YOYI cannot control an insulin pump or deliver insulin. Anyone who deploys or uses YOYI is solely responsible for building, configuring, securing, maintaining, and operating their own instance, and does so entirely at their own risk.

YOYI depends on internet connectivity and Cloudflare services. **Never** rely on it as your only way to check blood glucose values or trends, and **never** use it as the sole basis for diagnosis, treatment, or insulin dosing decisions. Always be prepared for unexpected outages and keep an independent method to measure your blood glucose.

These precautions follow the core principles of the [Nightscout safety guidance](https://nightscout.github.io/).

---

## License & Acknowledgments

Licensed under **`AGPL-3.0-only`** (see [LICENSE](LICENSE)).

Deep gratitude to the open-source diabetes community and the pioneers and contributors behind [Nightscout](https://github.com/nightscout/cgm-remote-monitor), [AndroidAPS](https://github.com/nightscout/AndroidAPS), [Loop](https://github.com/LoopKit/Loop), [Trio](https://github.com/nightscout/Trio), and [xDrip+](https://github.com/NightscoutFoundation/xDrip).
