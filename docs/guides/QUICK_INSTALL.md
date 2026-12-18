# YOYI Quick Deployment & Upgrade Guide

**English** | [简体中文](QUICK_INSTALL.zh-CN.md)

> [!IMPORTANT]
> **Non-Medical Disclaimer:** YOYI is an independently developed open-source project. The developer holds no medical qualifications, and this software is not certified or approved as a medical device in any jurisdiction. It provides no medical advice, diagnosis, or treatment. If you use a closed-loop system, logging carbs or temporary targets here may sync to and influence your loop app’s decisions—those actions are performed solely by your loop app; YOYI cannot control an insulin pump or deliver insulin.

YOYI offers **two one-click deployment modes** (plus a CLI option for developers). Every deployment lives inside your own free Cloudflare account with zero servers or external databases to maintain.

| Feature | Mode 1: Web Quick Installer (Recommended) | Mode 2: Deploy via GitHub |
| --- | --- | --- |
| GitHub account required | **No** | Yes |
| Command line required | **No** | No |
| Typical deploy time | **~1 minute** (once your Cloudflare account is ready) | ~2–3 minutes |
| Asset transfer path | **Cloudflare edge-to-edge** (0 bytes via local network) | Cloudflare Builds clones your forked repo |
| Default entry URL | Auto-created `*.pages.dev` + backup `*.workers.dev` | `*.workers.dev` (custom domains supported) |
| Configuration backup | One-click local **`.txt` backup download** | View variables in Cloudflare Dashboard |
| Future upgrades | **In-place web upgrade** at `/upgrade/` | Sync GitHub fork to redeploy |

---

## Mode 1: No-Git Web Quick Installer (Recommended)

![YOYI Quick Installer 3-step demo](../assets/screenshots/yoyi-installer-demo-en.gif)

> The complete source code of the YOYI Quick Installer lives in [installer/](../../installer). It uses official Cloudflare OAuth and streams the Worker bundle and static assets directly inside Cloudflare’s edge network—never downloading or uploading through your local internet connection, and never overwriting existing projects.

### Prerequisites

A free [Cloudflare account](https://dash.cloudflare.com/sign-up).

### Step 1: Connect your Cloudflare account

Open the YOYI Quick Installer and click **Connect Cloudflare Account**. Sign in on Cloudflare’s official consent page and approve the 3 minimal scopes (`User Details Read`, `Workers Admin`, `Pages Write`).

![Step 1: Connect Cloudflare account](../assets/screenshots/installer-en-step1.png)

### Step 2: Set your strong secret and preferences

After returning from Cloudflare:

1. Click **Generate strong secret** (or enter your own `API_SECRET` of at least 12 characters with uppercase, lowercase, and numbers).
2. Choose your default glucose units (**`mmol/L`** or **`mg/dL`**).
3. Choose your initial privacy mode (**`Private (Recommended)`** or **`Public Read-Only`**).
4. Click **Deploy to My Cloudflare**—deployment typically finishes within 1 minute.

![Step 2: Configure secret and preferences](../assets/screenshots/installer-en-step2.png)

### Step 3: Download your configuration backup (.txt)

Once deployment finishes, the installer **automatically revokes** its temporary OAuth token and displays your new `*.pages.dev` primary URL, `*.workers.dev` backup URL, and `API_SECRET`.

> **Click "Download Backup (.txt)" right away**: generated 100% locally in your browser (never uploaded anywhere), it includes your URLs, secret, and connection settings for xDrip+, AndroidAPS, Loop, Trio, and Ottai/Sibionics.

![Step 3: Deployment complete and download backup txt](../assets/screenshots/installer-en-step3.png)

### Upgrading Later Without Losing Data

Open **`/upgrade/`** on the installer site and connect the same Cloudflare account:
1. The page automatically detects instances created by YOYI Quick Installer;
2. Confirm the in-place upgrade and click **Start In-Place Upgrade**;
3. Only the Worker bundle and static UI are updated—your **SQLite glucose history, URLs, `API_SECRET`, and settings remain untouched**.

---

## Mode 2: One-Click Deploy via GitHub

If you already use GitHub and want your own repository copy:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/sid-luo/yoyi)

1. Click **Deploy to Cloudflare** above and sign in to Cloudflare;
2. Connect your GitHub account and check **Create private Git repository**;
3. Enter a strong **API_SECRET** (**≥ 12 characters with uppercase, lowercase, and numbers**);
4. Optionally adjust `DISPLAY_UNITS` (`mmol` / `mg`) and `AUTH_DEFAULT_ROLES` (`readable` / `denied`);
5. Click **Deploy** and open your generated `*.workers.dev` URL once the build finishes.

---

## Mode 3: CLI Deployment (For Developers)

```bash
git clone https://github.com/sid-luo/yoyi.git
cd yoyi
npm install
npx wrangler login
npx wrangler secret put API_SECRET
npx wrangler deploy
```

---

## Next Step: Connect Your CGM & Closed-Loop Apps

Continue to the [App Connection & Setup Guide](CONNECT_APPS.md) to link xDrip+, AndroidAPS, Loop, Trio, or Ottai.
