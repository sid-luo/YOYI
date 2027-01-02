# YOYI App Connection & Everyday Usage Guide

**English** | [简体中文](CONNECT_APPS.zh-CN.md)

After deploying your YOYI instance, open the site, click **Unlock** in the top-right corner with your `API_SECRET`, and open **Settings → Glucose Data Sources**. YOYI generates copy-ready connection strings tailored for each app:

![YOYI Settings: Ready-to-copy connection cards per app](../assets/screenshots/settings-connect-en.png)

> **Placeholder used below**: `https://your-yoyi.pages.dev` and `YourStrongSecret2026`. Replace them with your real URL and secret (all pre-formatted inside the `.txt` backup file you downloaded after Quick Install).

---

## 1. Ottai / Sibionics / Standard `URL + API Key` Uploaders

> **Status**: Verified directly on device with Ottai CGM; compatible with standard uploaders that ask for a separate site URL and API Secret.

**Step 1: Copy from YOYI Settings** — Unlock YOYI, go to **Settings → Glucose Data Source → Standard NS**, and copy your clean **Site URL** and **API Key / API_SECRET**:

![YOYI Settings: Standard NS connection card](../assets/screenshots/settings-app-standard-en.png)

**Step 2: Paste into your uploader app** — Do **not** append `/api/v1/` when the app has separate URL and Secret fields:

| Field | Correct Value | Common Mistake |
| --- | --- | --- |
| **Server / Nightscout URL** | `https://your-yoyi.pages.dev` | ~~`https://your-yoyi.pages.dev/api/v1/`~~ |
| **API Secret / Key** | `YourStrongSecret2026` | Extra spaces or wrong case |

---

## 2. xDrip+ (Android)

> **Status**: Both REST upload and Nightscout Follower modes verified on Android device.

### Mode A: Upload from xDrip+ to YOYI

**Step 1: Copy the pre-formatted 1-Click URL from YOYI Settings** — Unlock YOYI, open **Settings → Glucose Data Source → xDrip+**, and click **Copy** (YOYI automatically builds `https://<API_SECRET>@<host>/api/v1/` for you so you never have to hand-assemble `@` or `/api/v1/`):

![YOYI Settings: xDrip+ 1-Click Sync URL card](../assets/screenshots/settings-app-xdrip-en.png)

**Step 2: Paste into xDrip+ on Android**:
1. Open xDrip+ → Menu → **Settings → Cloud Upload → Nightscout Sync (REST-API)**;
2. Turn **Enabled** on;
3. Tap **Base URL**, paste the full URL copied from YOYI (`https://YourStrongSecret2026@your-yoyi.pages.dev/api/v1/`), and tap **OK**;
4. Keep mobile data upload / treatments / battery options enabled as desired.

### Mode B: Follow YOYI from xDrip+

1. Go to **Settings → Hardware Data Source → Nightscout Follower**;
2. Set the follower URL to `https://your-yoyi.pages.dev/` (if Private mode is enabled, append `?token=<read-only-token>` or use `https://YourStrongSecret2026@your-yoyi.pages.dev/`);
3. **Avoid upload loops**: keep **Cloud Upload → Nightscout Sync (REST-API)** turned **OFF** on any follower phone.

![xDrip+ to YOYI setup steps](../assets/guides/xdrip-setup-steps-en.png)

<details>
<summary>Watch xDrip+ Android walkthrough (GIF)</summary>
<br />
<img alt="xDrip+ setup walkthrough" src="../assets/guides/xdrip-connect-demo-en.gif" width="300" />
</details>

---

## 3. AndroidAPS (AAPS 4.0+ · NSClientV3)

> **Status**: Verified end-to-end on Pixel 7 running **AndroidAPS 4.0.2** (Nightscout `15.0.9` compatibility, Master–Client remote control with automatic `aaps-client` role/token provisioning, QR/PIN pairing, signed Ping-Pong ACK, live `food` push, and Virtual Pump + OpenAPS SMB; see [closed-loop test report](../TEST_REPORT_CLOSED_LOOP.md)).

**Step 1: Copy Nightscout URL & Access Token directly in YOYI (no extra generation step)**
1. Unlock YOYI and open **Settings → Glucose Data Source → AAPS Loop**;
2. Copy both **`Nightscout URL`** and **`Access Token (API_SECRET)`** (YOYI natively accepts your `API_SECRET` directly for NSClientV3):

![YOYI Settings: AAPS Loop connection card](../assets/screenshots/settings-app-aaps-en.png)

**Step 2: Configure URL & Access Token in AndroidAPS 4.0**
1. In AndroidAPS 4.0+ → Menu → **Configuration → Communication → enable NSClientV3**;
2. Tap **Settings** under NSClientV3;
3. Tap **Nightscout URL**, enter `https://your-yoyi.pages.dev` *(no `/api/v1/`)*, and tap **OK**;
4. Tap **Nightscout access token**, paste your **`Access Token (API_SECRET)`** into **both "Enter password here" and "Confirm password"**, then tap **OK**;
5. Tap **Open plugin (NSClientV3)** to confirm **Connected** and verify YOYI displays live `IOB`, `COB`, loop status, and dashed prediction curves.

![AndroidAPS 4.0 to YOYI 4-step setup including Access Token](../assets/guides/aaps-setup-steps-en.png)

<details>
<summary>Watch AndroidAPS 4.0 full walkthrough including URL & Access Token (GIF)</summary>
<br />
<img alt="AndroidAPS setup walkthrough" src="../assets/guides/aaps-connect-demo-en.gif" width="300" />
</details>

---

## 4. Loop (iOS Closed-Loop)

> **Status**: Verified end-to-end in iOS Simulator with official Loop v3.14.15 (`MockCGM` + `MockPump`, 22/22 endpoints passing).

**Step 1: Copy from YOYI Settings** — Open **Settings → Glucose Data Source → Loop / Trio** and copy your **Site URL** and **API Key / API_SECRET** (applies to both Loop and Trio):

![YOYI Settings: Loop / Trio connection card](../assets/screenshots/settings-app-loop-en.png)

**Step 2: Enter in Loop on iPhone**:
1. Open Loop → **Settings → Services → Add Service → Nightscout**;
2. Tap **Login** and enter:
   - **Site URL**: `https://your-yoyi.pages.dev` *(no `/api/v1/`)*
   - **API Secret**: `YourStrongSecret2026`
3. Loop automatically validates authentication via `/api/v1/experiments/test` and syncs your profile, CGM readings, boluses (with retry deduplication), carbs, Temporary Overrides, and 6-hour predictions.

![Loop to YOYI setup steps](../assets/guides/loop-setup-steps-en.png)

<details>
<summary>Watch Loop simulator walkthrough (GIF)</summary>
<br />
<img alt="Loop setup walkthrough" src="../assets/guides/loop-connect-demo-en.gif" width="300" />
</details>

---

## 5. Trio (iOS Closed-Loop)

> **Status**: Verified end-to-end in iOS Simulator with official Trio v1.0.2 across all 14 Nightscout endpoints (104/104 passing, including echo-prevention carb queries, SMB, Overrides, and Nightscout-as-CGM).

1. Open Trio → **Settings → Services → Nightscout**;
2. Enter:
   - **URL**: `https://your-yoyi.pages.dev`
   - **Password / API Secret**: `YourStrongSecret2026`
3. Tap **Connect to Nightscout** and verify the connection status turns green;
4. Enable **Allow Uploads**, **Fetch Treatments**, or **Use Nightscout as CGM** as desired.

![Trio to YOYI setup steps](../assets/guides/trio-setup-steps-en.png)

<details>
<summary>Watch Trio simulator walkthrough (GIF)</summary>
<br />
<img alt="Trio setup walkthrough" src="../assets/guides/trio-connect-demo-en.gif" width="300" />
</details>

---

## 6. Smartwatches (`/pebble`), Family Sharing, Alerts & Migration

### Watches & Widgets (`/pebble`)

Point Pebble-compatible watch faces (Garmin, Apple Watch apps, desktop widgets) to:

```text
https://your-yoyi.pages.dev/pebble?units=mmol
```
*(Use `?units=mgdl` for mg/dL, and append `&token=<read-only-token>` when Private mode is enabled.)*

### Private Family View Links

Open **Settings → Privacy & Sharing**, select **Private (Recommended)**, and generate a read-only family link. When opened, YOYI stores the token in `sessionStorage` and immediately strips `?token=` from the browser address bar so screenshots stay clean.

### Alerts & Quiet Desk Displays

Configure 6 alert rules across **Bark, Telegram, WeCom, Feishu, DingTalk, Pushover, or generic Webhook** under **Settings → Alerts**. On a bedside tablet or dedicated desk phone, you can hide alert banners on that single device from the top-right **Display** menu without muting push notifications elsewhere.

### Importing History from an Old Nightscout Instance

Open **Settings → Data Migration**, enter your legacy Nightscout URL (and secret if private), and pull historical entries, treatments, profiles, and foods in resumable batches with zero-write deduplication.

### Dexcom Share & LibreLinkUp Note

Cloud-pull connectors are included under **Settings → Glucose Data Sources**, but remain in **beta (untested against live vendor accounts)**. Prefer a phone uploader whenever available.
