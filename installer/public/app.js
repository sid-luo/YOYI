(() => {
  const I18N = {
    zh: {
      page_title_install: "YOYI — 快速安装器",
      page_title_upgrade: "YOYI — 一键升级",
      badge_installer: "快速安装",
      badge_upgrade: "一键升级",
      nav_install: "安装",
      nav_upgrade: "升级",
      lang_toggle: "English",
      hero_title: "一键部署你的个人 YOYI 控糖看板",
      hero_sub: "无需 GitHub，无需命令行，不消耗本地上传流量——直接在 Cloudflare 边缘机房部署到你自己的免费账号。",
      release_loading: "…",
      release_ready: "v{ver}",
      step_1: "连接 Cloudflare",
      step_2: "设置密码与偏好",
      step_3: "完成并下载备份",
      connect_title: "第一步：授权连接 Cloudflare 账号",
      connect_desc: "点击下方按钮跳转到 Cloudflare 官方授权页，选择你的账号即可。部署完成后临时授权会自动立即撤销。",
      btn_connect: "连接 Cloudflare 账号",
      trust_1: "全程使用 Cloudflare 官方 OAuth，不读取你的账号密码或全局 API Key。",
      trust_2: "所有代码与数据完全存放在你自己的 Cloudflare 账号中，不经过任何第三方中转。",
      trust_3: "严格防覆盖保护：只创建全新实例，绝不覆盖账号中已有的 Worker 或 Pages 项目。",
      trust_4: "完全免费，本项目可运行于 Cloudflare 免费套餐内。",
      connected_as: "已连接：",
      btn_disconnect: "退出授权",
      label_account: "目标 Cloudflare 账号",
      label_secret: "管理员密码（API_SECRET）",
      btn_gen_secret: "随机生成强密码",
      ph_secret: "至少 12 位，含大小写字母与数字",
      btn_show: "显示",
      btn_hide: "隐藏",
      rule_len: "≥ 12 位",
      rule_upper: "含大写字母",
      rule_lower: "含小写字母",
      rule_digit: "含数字",
      hint_secret: "用于解锁 YOYI 设置、连接 xDrip+ / AAPS / Loop / 欧态等 App，部署后也可在你的 Cloudflare 后台随时查看或修改。",
      label_units: "默认血糖单位",
      label_privacy: "首页隐私模式",
      opt_private: "私密保护",
      opt_public: "公开只读",
      btn_deploy: "一键部署到我的 Cloudflare",
      prog_init: "正在创建边缘部署任务…",
      prog_assets: "Cloudflare 边缘机房直传静态资源（{done}/{total}）…",
      prog_finish: "正在写入 SQLite 数据库迁移与创建访问入口…",
      prog_revoke: "正在自动撤销临时授权…",
      done_title: "YOYI 已成功部署到你的 Cloudflare 账号",
      done_sub: "临时授权已自动撤销。你的个人控糖站点已经可以立即打开使用。",
      backup_title: "请立即下载配置备份 (.txt)",
      backup_desc: "备份文件在你的设备本地生成（不上传服务器），完整记录站点地址、管理员密码以及各控糖 App 的现成接入地址。",
      backup_saved_title: "已保存配置备份 (.txt)",
      backup_saved_desc: "请妥善保存该文本文件，后续连接新手机、新探头或忘记密码时直接查阅即可。",
      btn_download_txt: "下载配置备份 (.txt)",
      btn_download_again: "再次下载备份 (.txt)",
      res_primary_url: "推荐访问地址（Pages 入口）",
      res_worker_url: "备用地址（workers.dev）",
      res_secret: "管理员密码（API_SECRET）",
      btn_copy: "复制",
      btn_copied: "已复制",
      btn_open_site: "打开我的 YOYI",
      btn_upgrade_hint: "了解以后如何一键升级",
      foot_alt: "更偏好使用自己的 GitHub 仓库部署？",
      foot_gh_btn: "通过 GitHub 一键部署到 Cloudflare →",
      disc_label: "非医疗器械免责声明：",
      disc_body: "YOYI 为个人开发的开源软件，开发者不具备任何医疗及相关专业资质，本软件亦未在任何国家或地区申请或获得医疗器械认证，无法提供任何医疗建议、诊断或治疗手段。若你正在使用闭环系统，在本软件中录入碳水、临时目标等记录可能会同步并影响闭环软件的判断——这属于闭环软件自身行为，本软件不具备控制胰岛素泵或直接注射胰岛素的能力。",
      err_oauth_not_ready: "当前安装站尚未配置 Cloudflare OAuth 凭据，暂时无法跳转授权。",
      err_weak_secret: "请填写符合强度要求的密码（至少 12 位，同时包含大写字母、小写字母与数字）。",
      err_no_account: "当前授权账号下没有可用的 Cloudflare 账号。",
      err_leave_unsaved: "你还没有下载配置备份 (.txt)，确定现在离开页面吗？",
      upg_title: "无损升级你的 YOYI 实例",
      upg_sub: "原地更新程序代码与前端界面，完整保留原有历史血糖数据、访问地址、密码与全部自定义设置。",
      upg_connect_title: "连接原 Cloudflare 账号",
      upg_connect_desc: "仅支持通过 YOYI 快速安装器部署的实例。升级前会自动核验实例标识与数据库绑定，避免误改其他项目。",
      upg_list_label: "检测到的 YOYI 实例",
      btn_refresh: "重新检测",
      upg_scanning: "正在扫描你的 Cloudflare 账号…",
      upg_empty: "未在此账号下找到通过 YOYI 快速安装器创建的实例。",
      upg_up_to_date: "已是最新",
      upg_can_upgrade: "可升级",
      upg_ineligible: "不可升级",
      upg_confirm_text: "我确认原地升级所选实例（完整保留数据、网址、密码与设置）。",
      btn_start_upgrade: "开始无损升级",
      upg_done_title: "升级完成",
      upg_done_sub: "已更新到最新版本，原有数据、网址、密码与设置均完好保留。临时授权已自动撤销。",
      sub_title: "接收版本更新与后续产品消息",
      sub_optional: "可选",
      sub_badge_done: "已订阅",
      sub_desc: "想知道 YOYI 是否有重要更新或后续新产品推出？留下邮箱，当我们有最新消息时会第一时间告诉你。绝不发垃圾邮件，随时可退订。",
      sub_placeholder: "输入你的邮箱地址",
      sub_btn: "订阅更新",
      sub_btn_busy: "订阅中…",
      sub_done_new: "✓ 已订阅（{email}），有重要新消息时第一时间通知你。",
      sub_done_exists: "✓ 该邮箱（{email}）已在订阅列表，有新消息时第一时间通知你。",
      sub_change_email: "更换邮箱",
      sub_err_email: "请输入有效的邮箱地址。",
    },
    en: {
      page_title_install: "YOYI — Quick Installer",
      page_title_upgrade: "YOYI — One-Click Upgrade",
      badge_installer: "Quick Install",
      badge_upgrade: "Upgrade",
      nav_install: "Install",
      nav_upgrade: "Upgrade",
      lang_toggle: "中文",
      hero_title: "Deploy Your Personal YOYI CGM Companion in One Click",
      hero_sub: "No GitHub, no CLI, zero local uploads—deployed edge-to-edge straight into your own free Cloudflare account.",
      release_loading: "…",
      release_ready: "v{ver}",
      step_1: "Connect Cloudflare",
      step_2: "Set Password & Preferences",
      step_3: "Done & Save Backup",
      connect_title: "Step 1: Connect Your Cloudflare Account",
      connect_desc: "Authorize via official Cloudflare OAuth. Your temporary access token is revoked automatically right after deployment.",
      btn_connect: "Connect Cloudflare Account",
      trust_1: "Uses official Cloudflare OAuth—never asks for your password or global API key.",
      trust_2: "Your Worker and SQLite data live entirely inside your own Cloudflare account.",
      trust_3: "No-overwrite guard: creates a brand-new instance and never touches existing projects.",
      trust_4: "Completely free—runs within Cloudflare’s Free Tier.",
      connected_as: "Connected as:",
      btn_disconnect: "Disconnect",
      label_account: "Target Cloudflare Account",
      label_secret: "Admin Secret (API_SECRET)",
      btn_gen_secret: "Generate strong secret",
      ph_secret: "At least 12 chars with upper, lower & digits",
      btn_show: "Show",
      btn_hide: "Hide",
      rule_len: "≥ 12 chars",
      rule_upper: "Uppercase",
      rule_lower: "Lowercase",
      rule_digit: "Number",
      hint_secret: "Used to unlock YOYI settings and connect xDrip+, AAPS, Loop, Trio, or Ottai. Also viewable anytime in your Cloudflare dashboard.",
      label_units: "Default Glucose Units",
      label_privacy: "Dashboard Privacy",
      opt_private: "Private",
      opt_public: "Public Read-Only",
      btn_deploy: "Deploy to My Cloudflare",
      prog_init: "Initializing edge deployment…",
      prog_assets: "Streaming static assets edge-to-edge ({done}/{total})…",
      prog_finish: "Finalizing SQLite storage and creating entry URL…",
      prog_revoke: "Revoking temporary Cloudflare authorization…",
      done_title: "YOYI Is Live in Your Cloudflare Account",
      done_sub: "Temporary authorization has been revoked. Your personal CGM companion is ready to use.",
      backup_title: "Download Your Configuration Backup (.txt)",
      backup_desc: "Generated locally in your browser (never sent to any server). Contains your URLs, API_SECRET, and ready-to-paste app connection settings.",
      backup_saved_title: "Configuration Backup (.txt) Downloaded",
      backup_saved_desc: "Keep this file in a safe place for connecting new phones, sensors, or recovering your password.",
      btn_download_txt: "Download Backup (.txt)",
      btn_download_again: "Download Again (.txt)",
      res_primary_url: "Primary URL (Pages Entry)",
      res_worker_url: "Backup URL (workers.dev)",
      res_secret: "Admin Secret (API_SECRET)",
      btn_copy: "Copy",
      btn_copied: "Copied",
      btn_open_site: "Open My YOYI",
      btn_upgrade_hint: "How future upgrades work",
      foot_alt: "Prefer deploying via your own GitHub repository?",
      foot_gh_btn: "Deploy to Cloudflare via GitHub →",
      disc_label: "Non-Medical Disclaimer: ",
      disc_body: "YOYI is an independently developed open-source project. The developer holds no medical qualifications, and this software is not certified or approved as a medical device in any jurisdiction. It provides no medical advice, diagnosis, or treatment. If you use a closed-loop system, logging carbs or temporary targets here may sync to and influence your loop app’s decisions—those actions are performed solely by your loop app; YOYI cannot control an insulin pump or deliver insulin.",
      err_oauth_not_ready: "Cloudflare OAuth is not configured on this installer instance yet.",
      err_weak_secret: "API_SECRET must be at least 12 characters with uppercase, lowercase, and numbers.",
      err_no_account: "No eligible Cloudflare account was returned for this authorization.",
      err_leave_unsaved: "You have not downloaded your configuration backup (.txt) yet. Leave anyway?",
      upg_title: "Upgrade Your YOYI Instance Without Data Loss",
      upg_sub: "Updates Worker code and UI in place while keeping your SQLite glucose history, URLs, secret, and preferences intact.",
      upg_connect_title: "Connect Your Original Cloudflare Account",
      upg_connect_desc: "Supports instances created by YOYI Quick Installer. Verifies install markers and storage bindings before updating.",
      upg_list_label: "Detected YOYI Instances",
      btn_refresh: "Refresh",
      upg_scanning: "Scanning your Cloudflare account…",
      upg_empty: "No YOYI Quick Installer instances were found in this account.",
      upg_up_to_date: "Up to date",
      upg_can_upgrade: "Update available",
      upg_ineligible: "Not eligible",
      upg_confirm_text: "I confirm upgrading the selected instance in place (preserving data, URL, secret, and settings).",
      btn_start_upgrade: "Start In-Place Upgrade",
      upg_done_title: "Upgrade Complete",
      upg_done_sub: "Your instance is now on the latest release with all data, URLs, secret, and settings preserved.",
      sub_title: "Get Notified About Updates & Future Products",
      sub_optional: "Optional",
      sub_badge_done: "Subscribed",
      sub_desc: "Want to hear when YOYI ships major updates or new companion products? Leave your email and we’ll let you know. No spam, unsubscribe anytime.",
      sub_placeholder: "Enter your email address",
      sub_btn: "Subscribe",
      sub_btn_busy: "Subscribing…",
      sub_done_new: "✓ Subscribed ({email}) — we’ll email you on major releases.",
      sub_done_exists: "✓ {email} is already subscribed — we’ll keep you posted.",
      sub_change_email: "Change email",
      sub_err_email: "Please enter a valid email address.",
    },
  };

  const $ = (id) => document.getElementById(id);
  const pageMode = document.body.dataset.page || "install";

  const state = {
    lang: detectLang(),
    session: null,
    lastOAuthEmail: "",
    deploymentCount: null,
    unit: "mmol",
    privacy: "public",
    secretVisible: false,
    deployed: null,
    backupSaved: false,
    subscription: null,
    subscribing: false,
    instances: [],
    selectedProject: null,
  };

  function detectLang() {
    const param = new URLSearchParams(location.search).get("lang");
    if (param === "zh" || param === "en") return param;
    try {
      const saved = localStorage.getItem("yoyi_installer_lang");
      if (saved === "zh" || saved === "en") return saved;
    } catch {}
    const nav = (navigator.language || "en").toLowerCase();
    return nav.startsWith("zh") ? "zh" : "en";
  }

  function t(key, vars = {}) {
    const dict = I18N[state.lang] || I18N.en;
    let out = dict[key] || I18N.en[key] || key;
    for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
    return out;
  }

  function renderDeployStat() {
    const el = $("deployStat");
    const textEl = $("deployStatText");
    if (!el || !textEl) return;
    const count = state.deploymentCount;
    if (!Number.isSafeInteger(count) || count <= 0) {
      el.classList.add("hidden");
      textEl.textContent = "";
      return;
    }
    const formatted = new Intl.NumberFormat(state.lang === "zh" ? "zh-CN" : "en-US").format(count);
    const strong = document.createElement("strong");
    strong.textContent = formatted;
    textEl.textContent = "";
    if (state.lang === "zh") {
      textEl.append("已帮助 ", strong, " 位朋友成功部署 YOYI 啦！");
    } else {
      textEl.append("Helped ", strong, count === 1 ? " friend deploy YOYI!" : " friends deploy YOYI!");
    }
    el.classList.remove("hidden");
  }

  function applyLang() {
    document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
    document.title = t(pageMode === "upgrade" ? "page_title_upgrade" : "page_title_install");
    if ($("btnLang")) $("btnLang").textContent = t("lang_toggle");
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder));
    });
    if ($("btnToggleSecret")) {
      $("btnToggleSecret").textContent = t(state.secretVisible ? "btn_hide" : "btn_show");
    }
    const releaseVer = state.release?.version || state.session?.release?.version;
    if (releaseVer && $("releaseBadge")) {
      $("releaseBadge").textContent = t("release_ready", { ver: releaseVer });
    }
    if (state.deployed && state.backupSaved) {
      updateBackupBannerState();
    }
    if (pageMode === "upgrade" && state.session?.authenticated) {
      renderInstances();
    }
    renderDeployStat();
    renderSubscribeState();
  }

  function renderSubscribeState() {
    const box = $("subscribeBox");
    const form = $("subscribeForm");
    const doneRow = $("subDoneRow");
    const doneText = $("subDoneText");
    const badge = box?.querySelector(".subscribe-badge");
    const btn = $("btnSubscribe");
    if (!box || !form || !doneRow || !doneText) return;
    if (state.subscription) {
      box.classList.add("subscribed");
      form.classList.add("hidden");
      doneRow.classList.remove("hidden");
      if (badge) badge.textContent = t("sub_badge_done");
      doneText.textContent = t(
        state.subscription.alreadySubscribed ? "sub_done_exists" : "sub_done_new",
        { email: state.subscription.email },
      );
    } else {
      box.classList.remove("subscribed");
      form.classList.remove("hidden");
      doneRow.classList.add("hidden");
      if (badge) badge.textContent = t("sub_optional");
      if (btn) {
        btn.disabled = state.subscribing;
        btn.textContent = t(state.subscribing ? "sub_btn_busy" : "sub_btn");
      }
    }
  }

  function prefillSubscribeEmail() {
    const inp = $("inpSubEmail");
    if (!inp || inp.value.trim()) return;
    const candidate = (state.lastOAuthEmail || "").trim();
    if (candidate && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(candidate)) {
      inp.value = candidate;
    }
  }

  function showSubError(msg) {
    const el = $("subError");
    if (!el) return;
    if (!msg) {
      el.classList.add("hidden");
      el.textContent = "";
    } else {
      el.textContent = msg;
      el.classList.remove("hidden");
    }
  }

  async function handleSubscribe(event) {
    event.preventDefault();
    if (state.subscribing) return;
    showSubError("");
    const inp = $("inpSubEmail");
    const trap = $("inpSubTrap");
    const email = (inp?.value || "").trim().toLowerCase();
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      showSubError(t("sub_err_email"));
      inp?.focus();
      return;
    }
    state.subscribing = true;
    renderSubscribeState();
    try {
      const data = await apiJson("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          locale: state.lang,
          source: pageMode === "upgrade" ? "upgrade_done" : "install_done",
          website: trap?.value || "",
        }),
      });
      state.subscription = {
        email,
        alreadySubscribed: Boolean(data.alreadySubscribed),
      };
      showSubError("");
    } catch (err) {
      showSubError(err.message || t("sub_err_email"));
    } finally {
      state.subscribing = false;
      renderSubscribeState();
    }
  }

  function showAlert(msg) {
    const box = $("alertBox");
    if (!box) return;
    if (!msg) {
      box.classList.add("hidden");
      box.textContent = "";
    } else {
      box.textContent = msg;
      box.classList.remove("hidden");
    }
  }

  function setStep(activeStep) {
    for (let i = 1; i <= 3; i += 1) {
      const el = $(`step${i}Ind`);
      if (!el) continue;
      el.classList.remove("active", "done");
      if (i < activeStep) el.classList.add("done");
      else if (i === activeStep) el.classList.add("active");
    }
  }

  function setProgress(pct, text) {
    const wrap = $("progressWrap");
    if (!wrap) return;
    wrap.classList.remove("hidden");
    $("progressFill").style.width = `${Math.max(0, Math.min(100, pct))}%`;
    $("progressPct").textContent = `${Math.round(pct)}%`;
    $("progressText").textContent = text;
  }

  function generateStrongSecret(length = 16) {
    const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    const lower = "abcdefghijkmnopqrstuvwxyz";
    const digits = "23456789";
    const all = upper + lower + digits;
    const pick = (pool) => {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return pool[buf[0] % pool.length];
    };
    const chars = [pick(upper), pick(upper), pick(lower), pick(lower), pick(digits), pick(digits)];
    while (chars.length < length) chars.push(pick(all));
    for (let i = chars.length - 1; i > 0; i -= 1) {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      const j = buf[0] % (i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join("");
  }

  function checkSecretRules(val) {
    const lenOk = val.length >= 12 && val.length <= 128;
    const upOk = /[A-Z]/.test(val);
    const loOk = /[a-z]/.test(val);
    const digOk = /[0-9]/.test(val);
    $("ruleLen")?.classList.toggle("ok", lenOk);
    $("ruleUpper")?.classList.toggle("ok", upOk);
    $("ruleLower")?.classList.toggle("ok", loOk);
    $("ruleDigit")?.classList.toggle("ok", digOk);
    return lenOk && upOk && loOk && digOk;
  }

  function buildBackupTxt(info) {
    const host = new URL(info.pagesUrl).host;
    const isZh = state.lang === "zh";
    const lines = isZh
      ? [
          "========================================================",
          "  YOYI 个人控糖看板 · 配置备份文件",
          "========================================================",
          `生成时间：${new Date().toISOString()}`,
          `程序版本：v${info.version}`,
          "",
          "【1. 访问网址与密码】",
          `推荐主网址（Pages 入口）：${info.pagesUrl}`,
          `备用网址（workers.dev）： ${info.workerUrl}`,
          `管理员密码（API_SECRET）：${info.apiSecret}`,
          `初始单位：${info.unit === "mg" ? "mg/dL" : "mmol/L"}`,
          `初始隐私：${info.privacy === "private" ? "私密保护（需密码或家人链接查看）" : "公开只读"}`,
          `Cloudflare Worker 名：${info.scriptName}`,
          `Cloudflare Pages 名： ${info.pagesProjectName}`,
          "",
          "【2. 各主流控糖 App 现成填入信息】",
          `- xDrip+（REST API 上传单行完整地址）：`,
          `    https://${info.apiSecret}@${host}/api/v1/`,
          "",
          `- AndroidAPS（NSClientV3）：`,
          `    Nightscout 网址：${info.pagesUrl}`,
          `    访问令牌（Access Token）：部署后打开 YOYI「设置 → 血糖数据源 → AAPS 闭环」，点击「生成令牌」创建专属访问令牌`,
          "",
          `- Loop / Trio（iOS）：`,
          `    Site URL：${info.pagesUrl}`,
          `    API Secret：${info.apiSecret}`,
          "",
          `- 欧态 / 硅基 / 其他标准上传（URL + API Key 分开填）：`,
          `    网址（不要加 /api/v1/）：${info.pagesUrl}`,
          `    API 密钥：${info.apiSecret}`,
          "",
          "【3. 以后如何升级或找回密码】",
          `- 无损升级：打开 ${location.origin}/upgrade/ 连接同一个 Cloudflare 账号即可。`,
          `- 忘记密码：登录 Cloudflare Dashboard -> Workers & Pages -> ${info.scriptName} -> Settings -> Variables 查看 API_SECRET。`,
          "========================================================",
        ]
      : [
          "========================================================",
          "  YOYI Personal CGM Companion — Configuration Backup",
          "========================================================",
          `Generated: ${new Date().toISOString()}`,
          `Version:   v${info.version}`,
          "",
          "[1. URLs & Admin Secret]",
          `Primary URL (Pages):   ${info.pagesUrl}`,
          `Backup URL (Workers):  ${info.workerUrl}`,
          `Admin Secret:          ${info.apiSecret}`,
          `Default Units:         ${info.unit === "mg" ? "mg/dL" : "mmol/L"}`,
          `Initial Privacy:       ${info.privacy === "private" ? "Private" : "Public Read-Only"}`,
          `Cloudflare Worker:     ${info.scriptName}`,
          `Cloudflare Pages:      ${info.pagesProjectName}`,
          "",
          "[2. Ready-to-Use App Connection Settings]",
          `- xDrip+ (REST API Upload URL):`,
          `    https://${info.apiSecret}@${host}/api/v1/`,
          "",
          `- AndroidAPS (NSClientV3):`,
          `    Nightscout URL: ${info.pagesUrl}`,
          `    Access Token:   Open YOYI Settings -> Connect CGM Data -> AAPS Loop and click "Generate Token" to create a dedicated token`,
          "",
          `- Loop / Trio (iOS):`,
          `    Site URL:   ${info.pagesUrl}`,
          `    API Secret: ${info.apiSecret}`,
          "",
          `- Ottai / Sibionics / Standard Uploaders (separate URL + Secret):`,
          `    URL (without /api/v1/): ${info.pagesUrl}`,
          `    API Secret:             ${info.apiSecret}`,
          "",
          "[3. Upgrades & Recovery]",
          `- Upgrade anytime: ${location.origin}/upgrade/ using the same Cloudflare account.`,
          `- Recover secret:  Cloudflare Dashboard -> Workers & Pages -> ${info.scriptName} -> Settings -> Variables.`,
          "========================================================",
        ];
    return `${lines.join("\n")}\n`;
  }

  function updateBackupBannerState() {
    const banner = $("backupBanner");
    if (!banner) return;
    banner.classList.toggle("saved", state.backupSaved);
    banner.querySelector("strong").textContent = t(state.backupSaved ? "backup_saved_title" : "backup_title");
    banner.querySelector("p").textContent = t(state.backupSaved ? "backup_saved_desc" : "backup_desc");
    $("btnDownloadBackup").textContent = t(state.backupSaved ? "btn_download_again" : "btn_download_txt");
  }

  function downloadBackupTxt() {
    if (!state.deployed) return;
    const text = buildBackupTxt(state.deployed);
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `yoyi-config-backup-${state.deployed.pagesProjectName}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    state.backupSaved = true;
    updateBackupBannerState();
  }

  async function apiJson(path, init = {}) {
    const headers = new Headers(init.headers || {});
    if (state.session?.csrfToken) headers.set("X-CSRF-Token", state.session.csrfToken);
    const res = await fetch(path, { credentials: "same-origin", ...init, headers });
    const data = await res.json().catch(() => ({ ok: false, error: { message: `HTTP ${res.status}` } }));
    if (!res.ok || data.ok === false) {
      throw new Error(data?.error?.message || `HTTP ${res.status}`);
    }
    return data;
  }

  async function runEdgeTransferAndFinish(step) {
    let current = step;
    while (current.hasMore) {
      const done = current.progress.completed;
      const total = Math.max(1, current.progress.total);
      setProgress(15 + Math.round((done / total) * 60), t("prog_assets", { done: done + 1, total }));
      const headers = new Headers({
        "X-YOYI-Asset-Transfer": "server",
        "X-Deploy-Job-Token": current.jobToken,
        "X-CSRF-Token": state.session.csrfToken,
      });
      const res = await fetch("/api/deploy/assets", { method: "POST", credentials: "same-origin", headers });
      const next = await res.json().catch(() => ({ ok: false, error: { message: `HTTP ${res.status}` } }));
      if (!res.ok || next.ok === false) throw new Error(next?.error?.message || `HTTP ${res.status}`);
      current = next;
    }
    setProgress(82, t("prog_finish"));
    const finished = await apiJson("/api/deploy/finish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobToken: current.jobToken, locale: state.lang }),
    });
    if (Number.isSafeInteger(finished.deploymentCount) && finished.deploymentCount >= 0) {
      state.deploymentCount = finished.deploymentCount;
      renderDeployStat();
    }
    setProgress(95, t("prog_revoke"));
    if (!finished.tokenRevoked) {
      await apiJson("/api/logout", { method: "POST" }).catch(() => undefined);
    }
    if (state.session?.email) {
      state.lastOAuthEmail = state.session.email;
    }
    state.session = null;
    setProgress(100, t("prog_revoke"));
    return finished;
  }

  async function handleConnect() {
    showAlert("");
    if (state.session && !state.session.oauthReady) {
      showAlert(t("err_oauth_not_ready"));
      return;
    }
    $("btnConnect").disabled = true;
    try {
      const returnTo = pageMode === "upgrade" ? "/upgrade/" : "/";
      const data = await apiJson(`/oauth/start?returnTo=${encodeURIComponent(returnTo)}`, { method: "POST" });
      location.assign(data.authorizationUrl);
    } catch (err) {
      showAlert(err.message);
      $("btnConnect").disabled = false;
    }
  }

  async function handleDisconnect() {
    await apiJson("/api/logout", { method: "POST" }).catch(() => undefined);
    location.reload();
  }

  async function handleDeploy() {
    showAlert("");
    const accountId = $("selAccount").value;
    const apiSecret = $("inpSecret").value.trim();
    if (!accountId) {
      showAlert(t("err_no_account"));
      return;
    }
    if (!checkSecretRules(apiSecret)) {
      showAlert(t("err_weak_secret"));
      return;
    }
    $("btnDeploy").disabled = true;
    setProgress(8, t("prog_init"));
    try {
      const step = await apiJson("/api/deploy/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId,
          apiSecret,
          settings: { displayUnits: state.unit, privacyMode: state.privacy, customTitle: "YOYI" },
        }),
      });
      const result = await runEdgeTransferAndFinish(step);
      state.deployed = { ...result, apiSecret, unit: state.unit, privacy: state.privacy };
      state.backupSaved = false;
      $("panelConfig").classList.add("hidden");
      $("panelDone").classList.remove("hidden");
      $("resPagesUrl").textContent = result.pagesUrl;
      $("resPagesUrl").href = result.pagesUrl;
      $("resWorkerUrl").textContent = result.workerUrl;
      $("resSecret").textContent = apiSecret;
      $("btnOpenSite").href = result.pagesUrl;
      updateBackupBannerState();
      prefillSubscribeEmail();
      renderSubscribeState();
      setStep(3);
    } catch (err) {
      showAlert(err.message);
      $("btnDeploy").disabled = false;
      $("progressWrap").classList.add("hidden");
    }
  }

  async function loadUpgradeInstances() {
    const accountId = $("selAccount")?.value;
    const list = $("instanceList");
    if (!accountId || !list) return;
    list.innerHTML = `<p class="muted">${t("upg_scanning")}</p>`;
    state.selectedProject = null;
    updateUpgradeButton();
    try {
      const data = await apiJson(`/api/upgrade/instances?accountId=${encodeURIComponent(accountId)}`);
      state.instances = data.instances || [];
      let preferredHost = "";
      try { preferredHost = (sessionStorage.getItem("yoyi_upgrade_from") || "").toLowerCase(); } catch {}
      if (preferredHost) {
        const match = state.instances.find((inst) => {
          if (!inst.eligible || inst.upToDate) return false;
          try {
            const pHost = new URL(inst.pagesUrl).host.toLowerCase();
            const wHost = inst.workerUrl ? new URL(inst.workerUrl).host.toLowerCase() : "";
            return pHost === preferredHost || wHost === preferredHost || preferredHost.startsWith(`${inst.projectName}.`);
          } catch { return false; }
        });
        if (match) state.selectedProject = match.projectName;
      }
      renderInstances();
      updateUpgradeButton();
    } catch (err) {
      showAlert(err.message);
      list.innerHTML = "";
    }
  }

  function renderInstances() {
    const list = $("instanceList");
    if (!list) return;
    if (state.instances.length === 0) {
      list.innerHTML = `<p class="muted">${t("upg_empty")}</p>`;
      return;
    }
    list.innerHTML = "";
    for (const inst of state.instances) {
      const selectable = inst.eligible && !inst.upToDate;
      const card = document.createElement("div");
      card.className = `inst-card${state.selectedProject === inst.projectName ? " selected" : ""}${selectable ? "" : " disabled"}`;
      const left = document.createElement("div");
      const urlDiv = document.createElement("div");
      urlDiv.className = "inst-url mono";
      urlDiv.textContent = inst.pagesUrl;
      const metaDiv = document.createElement("div");
      metaDiv.className = "inst-meta";
      metaDiv.textContent = inst.eligible
        ? `${inst.workerName} · v${inst.currentVersion || "?"}`
        : `${inst.workerName} · ${inst.reason || ""}`;
      left.append(urlDiv, metaDiv);
      const tag = document.createElement("span");
      tag.className = "inst-tag";
      tag.textContent = !inst.eligible ? t("upg_ineligible") : inst.upToDate ? t("upg_up_to_date") : t("upg_can_upgrade");
      card.append(left, tag);
      if (selectable) {
        card.addEventListener("click", () => {
          state.selectedProject = inst.projectName;
          renderInstances();
          updateUpgradeButton();
        });
      }
      list.appendChild(card);
    }
  }

  function updateUpgradeButton() {
    const btn = $("btnUpgrade");
    if (!btn) return;
    btn.disabled = !(state.selectedProject && $("chkConfirmUpgrade")?.checked);
  }

  async function handleUpgrade() {
    showAlert("");
    const accountId = $("selAccount").value;
    const inst = state.instances.find((i) => i.projectName === state.selectedProject);
    if (!accountId || !inst || !inst.revision) return;
    $("btnUpgrade").disabled = true;
    setProgress(10, t("prog_init"));
    try {
      const step = await apiJson("/api/upgrade/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId,
          projectName: inst.projectName,
          revision: inst.revision,
          confirmUpgrade: true,
        }),
      });
      const result = await runEdgeTransferAndFinish(step);
      $("panelUpgrade").classList.add("hidden");
      $("panelUpgradeDone").classList.remove("hidden");
      $("btnOpenUpgraded").href = result.pagesUrl;
      prefillSubscribeEmail();
      renderSubscribeState();
    } catch (err) {
      showAlert(err.message);
      $("btnUpgrade").disabled = false;
      $("progressWrap").classList.add("hidden");
    }
  }

  async function init() {
    if (pageMode === "upgrade") {
      const fromHost = (new URLSearchParams(location.search).get("from") || "").trim().toLowerCase();
      if (fromHost && fromHost.length <= 253 && /^[a-z0-9.-]+$/i.test(fromHost)) {
        try { sessionStorage.setItem("yoyi_upgrade_from", fromHost); } catch {}
      }
    }
    applyLang();
    $("btnLang")?.addEventListener("click", () => {
      state.lang = state.lang === "zh" ? "en" : "zh";
      try { localStorage.setItem("yoyi_installer_lang", state.lang); } catch {}
      applyLang();
    });
    $("btnConnect")?.addEventListener("click", handleConnect);
    $("btnDisconnect")?.addEventListener("click", handleDisconnect);
    $("subscribeForm")?.addEventListener("submit", handleSubscribe);
    $("btnSubChange")?.addEventListener("click", () => {
      const prev = state.subscription?.email || "";
      state.subscription = null;
      showSubError("");
      renderSubscribeState();
      const inp = $("inpSubEmail");
      if (inp) {
        if (prev && !inp.value.trim()) inp.value = prev;
        inp.focus();
        inp.select();
      }
    });

    if (pageMode === "install") {
      $("btnGenSecret")?.addEventListener("click", () => {
        const val = generateStrongSecret(16);
        $("inpSecret").value = val;
        state.secretVisible = true;
        $("inpSecret").type = "text";
        $("btnToggleSecret").textContent = t("btn_hide");
        checkSecretRules(val);
      });
      $("btnToggleSecret")?.addEventListener("click", () => {
        state.secretVisible = !state.secretVisible;
        $("inpSecret").type = state.secretVisible ? "text" : "password";
        $("btnToggleSecret").textContent = t(state.secretVisible ? "btn_hide" : "btn_show");
      });
      $("inpSecret")?.addEventListener("input", (e) => checkSecretRules(e.target.value.trim()));
      document.querySelectorAll("[data-unit]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.unit = btn.dataset.unit;
          document.querySelectorAll("[data-unit]").forEach((b) => b.classList.toggle("active", b === btn));
        });
      });
      document.querySelectorAll("[data-privacy]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.privacy = btn.dataset.privacy;
          document.querySelectorAll("[data-privacy]").forEach((b) => b.classList.toggle("active", b === btn));
        });
      });
      $("btnDeploy")?.addEventListener("click", handleDeploy);
      $("btnDownloadBackup")?.addEventListener("click", downloadBackupTxt);
      $("btnCopyUrl")?.addEventListener("click", async () => {
        if (!state.deployed) return;
        await navigator.clipboard.writeText(state.deployed.pagesUrl).catch(() => undefined);
        $("btnCopyUrl").textContent = t("btn_copied");
        setTimeout(() => { $("btnCopyUrl").textContent = t("btn_copy"); }, 1500);
      });
      $("btnCopySecret")?.addEventListener("click", async () => {
        if (!state.deployed) return;
        await navigator.clipboard.writeText(state.deployed.apiSecret).catch(() => undefined);
        $("btnCopySecret").textContent = t("btn_copied");
        setTimeout(() => { $("btnCopySecret").textContent = t("btn_copy"); }, 1500);
      });
      window.addEventListener("beforeunload", (event) => {
        if (state.deployed && !state.backupSaved) {
          event.preventDefault();
          event.returnValue = t("err_leave_unsaved");
        }
      });
    } else {
      $("selAccount")?.addEventListener("change", loadUpgradeInstances);
      $("btnRefreshInstances")?.addEventListener("click", loadUpgradeInstances);
      $("chkConfirmUpgrade")?.addEventListener("change", updateUpgradeButton);
      $("btnUpgrade")?.addEventListener("click", handleUpgrade);
    }

    const rawAuthErr = new URLSearchParams(location.search).get("auth_error");
    if (rawAuthErr) {
      const safeErr = /^[a-z0-9_.-]{1,64}$/i.test(rawAuthErr) ? rawAuthErr : "authorization_failed";
      showAlert(`Cloudflare OAuth: ${safeErr}`);
      history.replaceState(null, "", location.pathname);
    }

    try {
      const data = await apiJson("/api/session");
      state.session = data;
      if (Number.isSafeInteger(data.deploymentCount) && data.deploymentCount >= 0) {
        state.deploymentCount = data.deploymentCount;
        renderDeployStat();
      }
      if (data.release) state.release = data.release;
      if (data.release?.version && $("releaseBadge")) {
        $("releaseBadge").textContent = t("release_ready", { ver: data.release.version });
      }
      if (data.authenticated) {
        if (data.email) state.lastOAuthEmail = data.email;
        $("panelConnect").classList.add("hidden");
        $("sessionEmail").textContent = data.email || "-";
        const sel = $("selAccount");
        sel.innerHTML = "";
        for (const acc of data.accounts || []) {
          const opt = document.createElement("option");
          opt.value = acc.id;
          opt.textContent = acc.name;
          sel.appendChild(opt);
        }
        $("accountRow").classList.toggle("hidden", (data.accounts || []).length <= 1);
        if (pageMode === "install") {
          $("panelConfig").classList.remove("hidden");
          setStep(2);
        } else {
          $("panelUpgrade").classList.remove("hidden");
          await loadUpgradeInstances();
        }
      } else {
        setStep(1);
      }
    } catch (err) {
      showAlert(err.message);
    }
  }

  init();
})();
