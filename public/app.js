(() => {
  "use strict";

  const LOCALE_VER = "20261227b";
  const SUPPORTED_LOCALES = ["zh-CN", "zh-TW", "en", "ja", "ko", "de", "fr", "es", "pt-BR", "ru"];
  const LOCALE_CACHE = {};

  function resolveLocale(raw) {
    if (!raw) return null;
    const s = String(raw).trim().toLowerCase().replace(/_/g, "-");
    if (s === "zh" || s === "zh-cn" || s === "zh-sg" || s === "zh-hans") return "zh-CN";
    if (s === "zh-tw" || s === "zh-hk" || s === "zh-mo" || s === "zh-hant") return "zh-TW";
    if (s.startsWith("ja")) return "ja";
    if (s.startsWith("ko")) return "ko";
    if (s.startsWith("de")) return "de";
    if (s.startsWith("fr")) return "fr";
    if (s.startsWith("es")) return "es";
    if (s.startsWith("pt")) return "pt-BR";
    if (s.startsWith("ru")) return "ru";
    if (s.startsWith("en")) return "en";
    return null;
  }

  function detectInitialLocale() {
    const saved = resolveLocale(localStorage.getItem("ls_lang"));
    if (saved) return saved;
    const langs = Array.isArray(navigator.languages) && navigator.languages.length
      ? navigator.languages
      : [navigator.language || "en"];
    for (const cand of langs) {
      const hit = resolveLocale(cand);
      if (hit) return hit;
    }
    return "en";
  }

  function loadCachedLocaleSync(lang) {
    try {
      const raw = localStorage.getItem(`ls_i18n_${LOCALE_VER}_${lang}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          LOCALE_CACHE[lang] = parsed;
          return parsed;
        }
      }
    } catch {}
    return null;
  }

  async function ensureLocaleLoaded(lang) {
    const code = resolveLocale(lang) || "en";
    if (LOCALE_CACHE[code]) return LOCALE_CACHE[code];
    loadCachedLocaleSync(code);
    if (LOCALE_CACHE[code]) return LOCALE_CACHE[code];
    try {
      const res = await fetch(`/locales/${encodeURIComponent(code)}.json?v=${LOCALE_VER}`);
      if (res.ok) {
        const dict = await res.json();
        if (dict && typeof dict === "object") {
          LOCALE_CACHE[code] = dict;
          try {
            for (const k of Object.keys(localStorage)) {
              if (k.startsWith("ls_i18n_") && !k.startsWith(`ls_i18n_${LOCALE_VER}_`)) {
                localStorage.removeItem(k);
              }
            }
            localStorage.setItem(`ls_i18n_${LOCALE_VER}_${code}`, JSON.stringify(dict));
          } catch {}
          return dict;
        }
      }
    } catch {}
    return null;
  }

  const THEMES = {
    midnight: { swatch: "sw-midnight", color: "#111317", key: "theme_midnight" },
    obsidian: { swatch: "sw-obsidian", color: "#000000", key: "theme_obsidian" },
    warm:     { swatch: "sw-warm",     color: "#f2f0e9", key: "theme_warm" },
    white:    { swatch: "sw-white",    color: "#ffffff", key: "theme_white" },
  };

  const DEFAULT_METRICS = {
    clock: true,
    tir: true,
    iob: true,
    cob: true,
    aps: true,
    pump: false,
    bat: false,
    events: true,
    alerts: true,
  };

  function loadMetricsPref() {
    try {
      const raw = JSON.parse(localStorage.getItem("ls_metrics_v1") || "null");
      if (raw && typeof raw === "object") return { ...DEFAULT_METRICS, ...raw };
    } catch {}
    return { ...DEFAULT_METRICS };
  }

  function normalizeTheme(raw) {
    if (raw === "light") return "white";
    if (raw === "dark") return "obsidian";
    return THEMES[raw] ? raw : "midnight";
  }

  const DEFAULT_ALERT_MGDL = {
    urgentLow: 65,
    low: 80,
    high: 180,
    urgentHigh: 270,
    rapidDeltaMgdl: 27,
    staleWarnMins: 15,
    cooldownMins: 15,
  };

  function loadAlertSoundPref() {
    const validPresets = new Set(["medical", "classic", "soft"]);
    try {
      const raw = JSON.parse(localStorage.getItem("ls_alert_sound_v1") || "null");
      if (raw && typeof raw === "object") {
        return {
          enabled: Boolean(raw.enabled),
          preset: validPresets.has(raw.preset) ? raw.preset : "medical",
        };
      }
    } catch {}
    return { enabled: false, preset: "medical" };
  }

  function saveAlertSoundPref(pref) {
    try {
      localStorage.setItem("ls_alert_sound_v1", JSON.stringify(pref));
    } catch {}
  }

  const CHANNEL_META = {
    bark: {
      fields: ["url"],
      guideKey: "ch_bark_guide",
      urlLblKey: "ch_bark_url_lbl",
      urlPhKey: "ch_bark_url_ph",
    },
    wecom: {
      fields: ["url"],
      guideKey: "ch_wecom_guide",
      urlLblKey: "ch_wecom_url_lbl",
      urlPh: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
    },
    feishu: {
      fields: ["url"],
      guideKey: "ch_feishu_guide",
      urlLblKey: "ch_feishu_url_lbl",
      urlPh: "https://open.feishu.cn/open-apis/bot/v2/hook/...",
    },
    dingtalk: {
      fields: ["url"],
      guideKey: "ch_dingtalk_guide",
      urlLblKey: "ch_dingtalk_url_lbl",
      urlPh: "https://oapi.dingtalk.com/robot/send?access_token=...",
    },
    telegram: {
      fields: ["token", "chatId"],
      guideKey: "ch_telegram_guide",
      tokenLbl: "Bot Token",
      tokenPh: "123456:ABC-DEF...",
      chatLbl: "Chat ID",
      chatPhKey: "ch_telegram_chat_ph",
    },
    pushover: {
      fields: ["token", "chatId"],
      guideKey: "ch_pushover_guide",
      tokenLbl: "Application API Token",
      tokenPh: "a1b2c3...",
      chatLbl: "User Key",
      chatPh: "u9x8y7...",
    },
    webhook: {
      fields: ["url"],
      guideKey: "ch_webhook_guide",
      urlLblKey: "ch_webhook_url_lbl",
      urlPh: "https://your-server.example/hook",
    },
  };

  const CLOUD_REGIONS = {
    dexcom: [
      { v: "ous", key: "reg_ous" },
      { v: "us",  key: "reg_us" },
      { v: "jp",  key: "reg_jp" },
    ],
    librelinkup: [
      { v: "global", key: "reg_global" },
      { v: "ap",     key: "reg_ap" },
      { v: "eu",     key: "reg_eu" },
      { v: "eu2",    key: "reg_eu2" },
      { v: "us",     key: "reg_us" },
      { v: "jp",     key: "reg_jp" },
      { v: "au",     key: "reg_au" },
      { v: "de",     key: "reg_de" },
      { v: "fr",     key: "reg_fr" },
    ],
  };

  const rawSearchParams = new URLSearchParams(location.search);
  const urlToken = (rawSearchParams.get("token") || "").trim();
  if (urlToken) {
    try { sessionStorage.setItem("ls_view_token_session", urlToken); } catch {}
    // Strip ?token=... from address bar immediately so screenshots & browser history never leak share tokens
    try {
      rawSearchParams.delete("token");
      const cleanQs = rawSearchParams.toString();
      history.replaceState(null, "", `${location.pathname}${cleanQs ? `?${cleanQs}` : ""}${location.hash}`);
    } catch {}
  }
  const initialViewToken = urlToken || (() => {
    try { return (sessionStorage.getItem("ls_view_token_session") || "").trim(); } catch { return ""; }
  })();

  const state = {
    lang: detectInitialLocale(),
    units: localStorage.getItem("ls_units") || "mmol",
    theme: normalizeTheme(localStorage.getItem("ls_theme")),
    metrics: loadMetricsPref(),
    privacyMode: "public",
    privateLocked: false,
    secretHash: localStorage.getItem("ls_secret_sha1") || "",
    secretPlain: sessionStorage.getItem("ls_secret_session") || "",
    revealSecrets: false,
    viewToken: initialViewToken,
    hours: 3,
    panOffsetMs: 0,
    compare3d: localStorage.getItem("ls_compare_3d") === "1",
    sgvsLoadedHours: 0,
    hoverMs: null,
    activeTab: "dashboard",
    reportDays: 14,
    lastReport: null,
    lastReportDays: 0,
    thresholds: { low: 65, targetBottom: 80, targetTop: 180, high: 270 },
    sgvs: [],
    treatments: [],
    properties: {},
    activeAlerts: [],
    localAlertHideUntil: Number(localStorage.getItem("ls_alert_hide_until") || "0") || 0,
    alertSound: loadAlertSoundPref(),
    alertMasterReqSeq: 0,
    alertConfig: null,
    subjects: [],
    connectorConfig: null,
    connectorStatus: null,
    quotaData: null,
    retentionDays: 90,
    retentionReqSeq: 0,
    sugerRgbDevices: [],
    sugerRgbMaxDevices: 16,
    sugerRgbTokenInfo: null,
    sugerRgbLoaded: false,
    appVersion: null,
    latestVersion: null,
    updateState: "idle",
    settingsSection: "source",
    settingsMobileDrill: false,
    selectedSource: "xdrip",
    selectedChannelType: "bark",
    careType: "Carb Correction",
    careTimeOffset: "0",
    lastSavedTrIds: [],
    ws: null,
    pingTimer: null,
    chartPoints: [],
  };

  const $ = (id) => document.getElementById(id);
  function t(key, vars) {
    const cur = LOCALE_CACHE[state.lang];
    const fallback = LOCALE_CACHE.en;
    let str = (cur && cur[key] !== undefined)
      ? cur[key]
      : (fallback && fallback[key] !== undefined ? fallback[key] : key);
    if (vars && typeof str === "string") {
      str = str.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
    }
    return str;
  }

  function fmtBg(mgdl) {
    if (mgdl === null || mgdl === undefined || !Number.isFinite(mgdl)) return "--";
    return state.units === "mmol" ? (mgdl / 18.0182).toFixed(1) : String(Math.round(mgdl));
  }

  function fmtDelta(mgdl) {
    if (mgdl === null || mgdl === undefined || !Number.isFinite(mgdl)) return "--";
    if (state.units === "mmol") {
      const val = Number((mgdl / 18.0182).toFixed(1));
      return (val > 0 ? "+" : "") + val.toFixed(1);
    }
    const val = Math.round(mgdl);
    return (val > 0 ? "+" : "") + val;
  }

  function fmtTime(ms) {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  async function sha1Hex(text) {
    const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function authHeaders(json = true) {
    const h = {};
    if (json) h["Content-Type"] = "application/json";
    if (state.secretHash) h["api-secret"] = state.secretHash;
    else if (state.viewToken) h["Authorization"] = `Bearer ${state.viewToken}`;
    return h;
  }

  async function apiFetch(path, opts = {}) {
    const res = await fetch(path, opts);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const body = await res.json();
        if (body && body.message) msg = body.message;
      } catch {}
      throw new Error(msg);
    }
    return res.json();
  }

  function openTab(name) {
    const target = !state.secretHash && name !== "dashboard" ? "dashboard" : name;
    state.activeTab = target;
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.getAttribute("data-tab") === target));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${target}`));
    const heroEl = $("lsHero");
    if (heroEl) heroEl.classList.toggle("compact", target !== "dashboard");
    const mainEl = $("lsMain");
    if (mainEl) mainEl.classList.toggle("is-dashboard", target === "dashboard");
    document.body.classList.toggle("is-dashboard", target === "dashboard");
    if (target === "dashboard") {
      requestAnimationFrame(() => drawGlucoseChart());
    } else if (!state.appVersion) {
      loadCurrentVersion();
    }
    if (target === "reports") loadReports();
    if (target === "settings") {
      renderSettingsNav();
      loadSettingsData();
    }
  }

  function syncUnlockedChrome() {
    const unlocked = Boolean(state.secretHash);
    const tabsEl = $("lsTabs");
    const topInner = $("lsTopbarInner");
    if (tabsEl) tabsEl.classList.toggle("hidden", !unlocked);
    if (topInner) topInner.classList.toggle("tabs-hidden", !unlocked);
    if (!unlocked && state.activeTab !== "dashboard") {
      openTab("dashboard");
    }
  }

  function applyMetricsUI() {
    document.querySelectorAll("#metricToggles input[data-metric]").forEach((cb) => {
      const k = cb.getAttribute("data-metric");
      if (k) cb.checked = Boolean(state.metrics[k]);
    });
    if ($("cfgLocalBanner")) {
      $("cfgLocalBanner").checked = state.metrics.alerts !== false;
    }
  }

  function applyThemeUI() {
    const meta = THEMES[state.theme] || THEMES.midnight;
    document.documentElement.setAttribute("data-theme", state.theme);
    const tc = $("themeColorMeta");
    if (tc) tc.setAttribute("content", meta.color);
    const sw = $("themeTriggerSwatch");
    if (sw) sw.className = `theme-swatch ${meta.swatch}`;
    const lbl = $("themeTriggerLabel");
    if (lbl) lbl.textContent = t("display_btn");
    document.querySelectorAll(".theme-opt").forEach((el) => {
      el.classList.toggle("active", el.getAttribute("data-theme-pick") === state.theme);
    });
    applyMetricsUI();
  }

  function applyI18n() {
    document.documentElement.lang = state.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const k = el.getAttribute("data-i18n");
      if (k) el.textContent = t(k);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const k = el.getAttribute("data-i18n-placeholder");
      if (k) el.setAttribute("placeholder", t(k));
    });
    document.querySelectorAll("[data-i18n-title]").forEach((el) => {
      const k = el.getAttribute("data-i18n-title");
      if (k) el.setAttribute("title", t(k));
    });
    document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
      const k = el.getAttribute("data-i18n-aria");
      if (k) el.setAttribute("aria-label", t(k));
    });
    const unitLabel = state.units === "mmol" ? "mmol/L" : "mg/dL";
    const selLang = $("selLang");
    if (selLang && selLang.value !== state.lang) selLang.value = state.lang;
    $("btnUnit").textContent = unitLabel;
    $("bgUnitLabel").textContent = unitLabel;
    document.querySelectorAll(".report-unit-btn").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-unit") === state.units);
    });

    applyThemeUI();

    const authBtn = $("btnAuth");
    if (state.secretHash) {
      authBtn.classList.add("unlocked");
      authBtn.innerHTML = `<span class="auth-dot"></span><span>${escHtml(t("auth_unlocked"))}</span>`;
    } else {
      authBtn.classList.remove("unlocked");
      authBtn.innerHTML = `<span class="auth-dot"></span><span>${escHtml(t("auth_btn"))}</span>`;
    }
    syncUnlockedChrome();
    updateLiveClocks();
    syncAlertThresholdInputs();
    renderChannelEditor();
    renderChannels();
    renderSourcePanel();
    renderSharePanels();
    renderSugerRgbPanel();
    renderSettingsNav();
    syncCareportalFields();
    if (state.lastReport) renderReportView(state.lastReport);
    if (state.quotaData) renderQuotaCard(state.quotaData);
  }

  function fmtClockDate(ms) {
    const d = new Date(ms);
    try {
      return new Intl.DateTimeFormat(state.lang, {
        month: "short",
        day: "numeric",
        weekday: "short",
      }).format(d);
    } catch {
      return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    }
  }

  function updateLiveClocks() {
    const now = Date.now();
    const hm = fmtTime(now);
    const clockEl = $("heroClock");
    if (clockEl) {
      const parts = hm.split(":");
      clockEl.innerHTML = parts.length === 2
        ? `${parts[0]}<span class="clock-colon">:</span>${parts[1]}`
        : hm;
    }
    if ($("heroDate")) $("heroDate").textContent = fmtClockDate(now);
  }

  function renderTrendSvg(directionValue, fallbackEntity) {
    const d = String(directionValue || "").toLowerCase();
    const single = (deg) =>
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="transform:rotate(${deg}deg)" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="13 6 19 12 13 18"/></svg>`;
    const dbl = (deg) =>
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" style="transform:rotate(${deg}deg)" aria-hidden="true"><polyline points="7 6 13 12 7 18"/><polyline points="13 6 19 12 13 18"/></svg>`;
    if (d === "doubleup") return dbl(-90);
    if (d === "singleup") return single(-90);
    if (d === "fortyfiveup") return single(-45);
    if (d === "flat") return single(0);
    if (d === "fortyfivedown") return single(45);
    if (d === "singledown") return single(90);
    if (d === "doubledown") return dbl(90);
    if (fallbackEntity) return `<span>${escHtml(fallbackEntity)}</span>`;
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="12" x2="18" y2="12"/></svg>`;
  }

  function computeRecent24hStats() {
    const cutoff = Date.now() - 24 * 3600_000;
    let total = 0;
    let inRange = 0;
    let sum = 0;
    for (const s of state.sgvs) {
      if (typeof s.sgv === "number" && s.date >= cutoff) {
        total++;
        sum += s.sgv;
        if (s.sgv >= state.thresholds.targetBottom && s.sgv <= state.thresholds.targetTop) inRange++;
      }
    }
    if (total < 6) return { tir: null, avg: null };
    return { tir: Math.round((inRange / total) * 100), avg: sum / total };
  }

  function renderHero() {
    const p = state.properties;
    const bg = p.bgnow && p.bgnow.last;
    const arrow = (p.direction && p.direction.entity) || "";
    const dirVal = (p.direction && p.direction.value) || "";
    const deltaStr = p.delta ? fmtDelta(p.delta.absolute) : "--";
    const ta = p.timeago;
    const isStale = ta && typeof ta.mins === "number" && ta.mins >= 15;
    const m = state.metrics;

    updateLiveClocks();
    if ($("heroMain")) $("heroMain").classList.toggle("no-clock", m.clock === false);
    if ($("heroClock")) $("heroClock").classList.toggle("stale", Boolean(isStale));

    // --- YOYI Modern Hero ---
    const bgEl = $("bgValue");
    bgEl.textContent = fmtBg(bg);
    bgEl.className = "bg-number";
    const dirBadge = $("bgDirBadge");
    if (dirBadge) dirBadge.className = "bg-dir-badge";
    if (typeof bg === "number") {
      if (bg <= state.thresholds.low) {
        bgEl.classList.add("urgent-low");
        if (dirBadge) dirBadge.classList.add("urgent");
      } else if (bg < state.thresholds.targetBottom) {
        bgEl.classList.add("low");
        if (dirBadge) dirBadge.classList.add("urgent");
      } else if (bg >= state.thresholds.high) {
        bgEl.classList.add("urgent-high");
        if (dirBadge) dirBadge.classList.add("urgent");
      } else if (bg > state.thresholds.targetTop) {
        bgEl.classList.add("high");
        if (dirBadge) dirBadge.classList.add("high");
      } else {
        bgEl.classList.add("in-range");
      }
    }
    if (isStale) bgEl.classList.add("stale");
    $("bgArrow").innerHTML = renderTrendSvg(dirVal, arrow);
    $("bgDelta").textContent = deltaStr;

    const taText = ta && ta.display
      ? (ta.mins === 0 ? t("time_just_now") : t("time_ago", { display: ta.display }))
      : "--";
    const taCls = "meta-timeago" + (ta && ta.level === 2 ? " urgent" : ta && ta.level === 1 ? " warn" : "");
    for (const id of ["bgTimeago", "bgTimeagoCompact"]) {
      const el = $(id);
      if (el) {
        el.textContent = taText;
        el.className = taCls;
      }
    }
    if ($("bgClock")) $("bgClock").textContent = p.bgnow && p.bgnow.mills ? fmtTime(p.bgnow.mills) : "";

    const stats24 = computeRecent24hStats();
    const naText = t("pill_na");
    if ($("pillTirWrap")) {
      $("pillTirWrap").classList.toggle("hidden", m.tir === false);
      $("pillTir").textContent = stats24.tir !== null ? `${stats24.tir}%` : naText;
    }

    $("pillIob").textContent = p.iob ? `${p.iob.display}U` : naText;
    $("pillIob").parentElement.classList.toggle("hidden", !m.iob);
    $("pillCob").textContent = p.cob ? `${p.cob.display}g` : naText;
    $("pillCob").parentElement.classList.toggle("hidden", !m.cob);

    const batValid = Boolean(p.upbat && p.upbat.min !== null && p.upbat.min !== undefined);
    $("pillBat").textContent = batValid ? p.upbat.display : naText;
    $("pillBat").parentElement.classList.toggle("hidden", !m.bat);

    const apsDisplay = (p.openaps && p.openaps.display) || (p.loop && p.loop.display) || (p.loop && p.loop.data ? "Loop" : "");
    $("pillApsWrap").classList.toggle("hidden", !m.aps);
    $("pillAps").textContent = apsDisplay || t("pill_aps_off");

    const pumpDisplay = p.pump && p.pump.display ? p.pump.display : "";
    $("pillPumpWrap").classList.toggle("hidden", !m.pump);
    $("pillPump").textContent = pumpDisplay || t("pill_pump_none");

    // Clean trailing divider & collapse empty metric strip completely when all are unchecked
    const visiblePills = Array.from(document.querySelectorAll("#pillsBar .pill:not(.hidden)"));
    document.querySelectorAll("#pillsBar .pill").forEach((el) => {
      el.style.borderRight = "";
      el.style.marginRight = "";
      el.style.paddingRight = "";
    });
    if (visiblePills.length > 0) {
      const last = visiblePills[visiblePills.length - 1];
      last.style.borderRight = "none";
      last.style.marginRight = "0";
      last.style.paddingRight = "0";
    }
    const stripWrap = $("pillsStripWrap");
    if (stripWrap) stripWrap.classList.toggle("all-off", visiblePills.length === 0);

    const setPillLevel = (id, level) => {
      const box = $(id) && $(id).parentElement;
      if (!box) return;
      box.classList.toggle("warn", level === 1);
      box.classList.toggle("urgent", level === 2);
    };
    setPillLevel("pillBat", batValid ? p.upbat.level : 0);
    setPillLevel("pillAps", apsDisplay && p.openaps ? p.openaps.level : 0);

    renderAlertBanner();
  }

  // --- Built-in Zero-Asset Web Audio API Alarm Synthesizer ---
  const ALERT_SOUND_PRESETS = {
    medical: {
      warn: [
        [0.00, 0.16, 880, "sine", 0.30, 0.06],
        [0.22, 0.22, 1174.66, "sine", 0.32, 0.09],
      ],
      urgent: [
        [0.00, 0.13, 880, "sine", 0.40, 0.03],
        [0.15, 0.13, 1046.5, "sine", 0.43, 0.03],
        [0.30, 0.18, 1396.9, "sine", 0.46, 0.05],
        [0.64, 0.13, 880, "sine", 0.40, 0.03],
        [0.79, 0.13, 1046.5, "sine", 0.43, 0.03],
        [0.94, 0.22, 1396.9, "sine", 0.46, 0.07],
      ],
    },
    classic: {
      warn: [
        [0.00, 0.14, 880, "triangle", 0.32, 0.02],
        [0.22, 0.14, 880, "triangle", 0.32, 0.02],
      ],
      urgent: [
        [0.00, 0.15, 1174.66, "triangle", 0.44, 0.02],
        [0.17, 0.15, 880, "triangle", 0.40, 0.02],
        [0.34, 0.15, 1174.66, "triangle", 0.44, 0.02],
        [0.51, 0.15, 880, "triangle", 0.40, 0.02],
        [0.76, 0.15, 1174.66, "triangle", 0.44, 0.02],
        [0.93, 0.18, 880, "triangle", 0.40, 0.03],
      ],
    },
    soft: {
      warn: [
        [0.00, 0.28, 783.99, "sine", 0.25, 0.20],
        [0.18, 0.38, 1174.66, "sine", 0.23, 0.28],
      ],
      urgent: [
        [0.00, 0.16, 1318.5, "sine", 0.33, 0.09],
        [0.18, 0.16, 987.77, "sine", 0.29, 0.09],
        [0.38, 0.16, 1318.5, "sine", 0.33, 0.09],
        [0.56, 0.22, 987.77, "sine", 0.29, 0.14],
      ],
    },
  };

  let alertAudioCtx = null;
  let alertAudioNodes = [];
  let alertRepeatTimer = null;
  let alertActiveUrgentKey = "";
  let alertLastPlayedId = "";

  function ensureAlertAudioCtx() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!alertAudioCtx) alertAudioCtx = new AC();
    if (alertAudioCtx.state === "suspended") {
      try { alertAudioCtx.resume(); } catch {}
    }
    return alertAudioCtx;
  }

  function stopAlertAudio(clearPlayedId = false) {
    for (const node of alertAudioNodes) {
      try { node.stop(); } catch {}
      try { node.disconnect(); } catch {}
    }
    alertAudioNodes = [];
    if (alertRepeatTimer) {
      clearInterval(alertRepeatTimer);
      alertRepeatTimer = null;
    }
    alertActiveUrgentKey = "";
    if (clearPlayedId) alertLastPlayedId = "";
  }

  function playAlertSound(level = 1, presetOverride = null) {
    const ac = ensureAlertAudioCtx();
    if (!ac) return;
    for (const node of alertAudioNodes) {
      try { node.stop(); } catch {}
      try { node.disconnect(); } catch {}
    }
    alertAudioNodes = [];
    const presetKey = presetOverride || (state.alertSound && state.alertSound.preset) || "medical";
    const pack = ALERT_SOUND_PRESETS[presetKey] || ALERT_SOUND_PRESETS.medical;
    const notes = level >= 2 ? pack.urgent : pack.warn;
    const now = ac.currentTime + 0.01;
    for (const [offset, dur, freq, type, peakGain, tail] of notes) {
      try {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now + offset);
        const atk = Math.min(0.015, dur * 0.2);
        const relStart = now + offset + Math.max(atk, dur - tail);
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.linearRampToValueAtTime(peakGain, now + offset + atk);
        gain.gain.setValueAtTime(peakGain, relStart);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.start(now + offset);
        osc.stop(now + offset + dur + 0.02);
        alertAudioNodes.push(osc);
      } catch {}
    }
  }

  function syncAlertAudioForActiveAlerts() {
    if (
      !state.alertSound?.enabled ||
      Date.now() < (state.localAlertHideUntil || 0) ||
      !state.activeAlerts ||
      state.activeAlerts.length === 0
    ) {
      stopAlertAudio(true);
      return;
    }
    const top = [...state.activeAlerts].sort((a, b) => b.level - a.level)[0];
    if (!top) {
      stopAlertAudio(true);
      return;
    }
    const alertKey = top.id || `${top.group}:${top.level}`;
    if (top.level >= 2) {
      if (alertActiveUrgentKey !== alertKey) {
        stopAlertAudio(false);
        alertActiveUrgentKey = alertKey;
        alertLastPlayedId = alertKey;
        playAlertSound(2);
        alertRepeatTimer = setInterval(() => {
          if (!state.alertSound?.enabled || Date.now() < (state.localAlertHideUntil || 0)) {
            stopAlertAudio(false);
            return;
          }
          playAlertSound(2);
        }, 30_000);
      }
    } else {
      if (alertRepeatTimer) {
        clearInterval(alertRepeatTimer);
        alertRepeatTimer = null;
        alertActiveUrgentKey = "";
      }
      if (alertLastPlayedId !== alertKey) {
        alertLastPlayedId = alertKey;
        playAlertSound(1);
      }
    }
  }

  function renderAlertBanner() {
    const banner = $("alertBanner");
    syncAlertAudioForActiveAlerts();
    if (
      state.metrics.alerts === false ||
      Date.now() < (state.localAlertHideUntil || 0) ||
      !state.activeAlerts ||
      state.activeAlerts.length === 0
    ) {
      banner.classList.add("hidden");
      return;
    }
    const top = [...state.activeAlerts].sort((a, b) => b.level - a.level)[0];
    banner.classList.remove("hidden", "level-1");
    if (top.level === 1) {
      banner.classList.add("level-1");
    }
    $("alertTitle").textContent = top.title;
    $("alertMsg").textContent = top.message;
  }

  // --- YOYI Modern Chart (Borderless, Pannable & Zoomable 48h History, Zero Laser Lines) ---
  function clampPanOffset(hours) {
    const maxPan = Math.max(0, (48 - hours) * 3600_000);
    state.panOffsetMs = Math.max(0, Math.min(maxPan, state.panOffsetMs || 0));
    return state.panOffsetMs;
  }

  function fmtWindowRange(minT, maxT) {
    const startD = new Date(minT);
    const endD = new Date(maxT);
    const todayStr = new Date().toDateString();
    const sameDay = startD.toDateString() === endD.toDateString();
    const fmtDayPrefix = (d) => {
      if (d.toDateString() === todayStr) return "";
      try {
        return `${new Intl.DateTimeFormat(state.lang, { month: "numeric", day: "numeric" }).format(d)} `;
      } catch {
        return `${d.getMonth() + 1}/${d.getDate()} `;
      }
    };
    const left = `${fmtDayPrefix(startD)}${fmtTime(minT)}`;
    const right = sameDay ? fmtTime(maxT) : `${fmtDayPrefix(endD)}${fmtTime(maxT)}`;
    return `${left} – ${right}`;
  }

  function formatTrSummary(tr) {
    if (tr.carbs && tr.insulin) return `${tr.carbs}g · ${tr.insulin}U`;
    if (tr.carbs) return `${tr.carbs}g`;
    if (tr.insulin) return `${tr.insulin}U`;
    if (tr.eventType === "Temp Basal") {
      if (typeof tr.absolute === "number") return `${tr.absolute}U/h`;
      if (typeof tr.percent === "number") return `${Math.round(100 + tr.percent)}%`;
      return "Temp Basal";
    }
    if (tr.eventType === "Temporary Target") {
      return tr.duration === 0 ? t("tt_short_cancel") : t("tt_short");
    }
    if (tr.eventType === "BG Check" && typeof tr.glucose === "number") return `${tr.glucose}`;
    if (tr.eventType === "Profile Switch") return tr.profile || "Profile";
    if (tr.eventType === "Exercise" || tr.eventType === "Temporary Override") return tr.notes || "Override";
    return "";
  }

  function drawGlucoseChart() {
    const canvas = $("bgChart");
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    // Right-side Y-axis (like Dexcom & Nightscout) so latest live dot aligns directly with ticks
    const pad = { l: 10, r: 40, t: 10, b: 22 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;

    const now = Date.now();
    const panMs = clampPanOffset(state.hours);
    const isLive = panMs < 60_000;

    // Extract fresh AAPS / OpenAPS / Loop predicted BG curves only when viewing live edge
    const predCurves = [];
    if (isLive) {
      const aps = state.properties && state.properties.openaps;
      if (aps && aps.data && aps.mills && now - aps.mills <= 30 * 60_000) {
        const enacted = aps.data.enacted && typeof aps.data.enacted === "object" ? aps.data.enacted : null;
        const suggested = aps.data.suggested && typeof aps.data.suggested === "object" ? aps.data.suggested : null;
        const enactedTs = enacted ? Date.parse(enacted.timestamp || enacted.deliverAt || "") || 0 : 0;
        const suggestedTs = suggested ? Date.parse(suggested.timestamp || suggested.deliverAt || "") || 0 : 0;
        const chosen = enacted && suggested ? (suggestedTs > enactedTs ? suggested : enacted) : (enacted || suggested);
        const predObj = (chosen && chosen.predBGs) || (enacted && enacted.predBGs) || (suggested && suggested.predBGs);
        if (predObj && typeof predObj === "object") {
          const startMs = Date.parse((chosen && (chosen.timestamp || chosen.deliverAt)) || "") || aps.mills;
          const palette = { IOB: "#818cf8", COB: "#f59e0b", UAM: "#f472b6", ZT: "#38bdf8" };
          for (const key of ["IOB", "COB", "UAM", "ZT"]) {
            const arr = predObj[key];
            if (Array.isArray(arr) && arr.length > 1) {
              predCurves.push({
                label: key,
                color: palette[key],
                startMs,
                values: arr.slice(0, 18).filter((v) => typeof v === "number" && Number.isFinite(v)),
              });
            }
          }
        }
      }
      const loopObj = state.properties && state.properties.loop;
      if (predCurves.length === 0 && loopObj && loopObj.data && loopObj.mills && now - loopObj.mills <= 30 * 60_000) {
        const vals = loopObj.data.predicted && loopObj.data.predicted.values;
        if (Array.isArray(vals) && vals.length > 1) {
          const startMs = Date.parse(loopObj.data.predicted.startDate || "") || loopObj.mills;
          predCurves.push({
            label: "Loop",
            color: "#818cf8",
            startMs,
            values: vals.slice(0, 18).filter((v) => typeof v === "number" && Number.isFinite(v)),
          });
        }
      }
    }

    const maxPredSteps = predCurves.reduce((m, c) => Math.max(m, c.values.length), 0);
    const futureMs = isLive && maxPredSteps > 1 && state.hours <= 12 ? Math.min(60, (maxPredSteps - 1) * 5) * 60_000 : 0;
    const viewEnd = now - panMs;
    const minT = viewEnd - state.hours * 3600_000;
    const maxT = viewEnd + futureMs;
    state.chartView = { minT, maxT, viewEnd, futureMs, maxPredSteps, padL: pad.l, padR: pad.r, plotW, now };

    const winLbl = $("chartWindowLabel");
    if (winLbl) winLbl.textContent = fmtWindowRange(minT, viewEnd);
    const jumpBtn = $("btnJumpNow");
    if (jumpBtn) jumpBtn.classList.toggle("hidden", isLive);

    const pts = state.sgvs
      .filter((e) => typeof e.sgv === "number" && e.date >= minT - 10 * 60_000 && e.date <= maxT)
      .sort((a, b) => a.date - b.date);

    // Optional 3-day overlay (Yesterday -24h & 2 Days Ago -48h aligned onto current time window)
    const DAY_MS = 24 * 3600_000;
    const buildShiftedSeries = (daysBack) => {
      if (!state.compare3d) return [];
      const shift = daysBack * DAY_MS;
      return state.sgvs
        .filter((e) => typeof e.sgv === "number" && e.date >= minT - shift - 15 * 60_000 && e.date <= maxT - shift + 15 * 60_000)
        .map((e) => ({ date: e.date + shift, sgv: e.sgv }))
        .sort((a, b) => a.date - b.date);
    };
    const cmpD1 = buildShiftedSeries(1);
    const cmpD2 = buildShiftedSeries(2);

    // Sync 3-day comparison button & legend
    const cmpBtn = $("btnCompare3d");
    if (cmpBtn) {
      cmpBtn.classList.toggle("active", Boolean(state.compare3d));
      cmpBtn.setAttribute("aria-pressed", state.compare3d ? "true" : "false");
    }
    if ($("compareLegend")) $("compareLegend").classList.toggle("hidden", !state.compare3d);

    // Smart adaptive Y-axis:
    // - When all visible readings stay inside target (3.9–10.0), hug [~3.0, ~11.1] so the plot uses full height!
    // - Automatically expands smoothly below 3.9 or above 10.0 whenever low/high excursions occur.
    const tBot = state.thresholds.targetBottom || 70;
    const tTop = state.thresholds.targetTop || 180;
    let dataMin = Infinity;
    let dataMax = -Infinity;
    const considerVal = (v) => {
      if (typeof v === "number" && Number.isFinite(v)) {
        if (v < dataMin) dataMin = v;
        if (v > dataMax) dataMax = v;
      }
    };
    for (const p of pts) considerVal(p.sgv);
    for (const c of predCurves) for (const v of c.values) considerVal(v);
    for (const p of cmpD1) considerVal(p.sgv);
    for (const p of cmpD2) considerVal(p.sgv);

    const baseMin = Math.max(46, tBot - 16); // ~3.0 mmol/L when no lows below 3.9
    const baseMax = tTop + 18;               // ~11.0 mmol/L when no highs above 10.0
    const yMin = dataMin < tBot ? Math.max(22, Math.floor((dataMin - 10) / 9) * 9) : baseMin;
    const yMax = dataMax > tTop ? Math.min(440, Math.ceil((dataMax + 16) / 18) * 18) : baseMax;

    const xOf = (ms) => pad.l + ((ms - minT) / (maxT - minT)) * plotW;
    const yOf = (mg) => pad.t + plotH - ((Math.max(yMin, Math.min(yMax, mg)) - yMin) / (yMax - yMin)) * plotH;

    const styles = getComputedStyle(document.documentElement);
    const gridCol = styles.getPropertyValue("--chart-grid").trim() || "rgba(128,128,128,0.12)";
    const bandCol = styles.getPropertyValue("--chart-band").trim() || "rgba(22,163,74,0.055)";
    const mutedCol = styles.getPropertyValue("--muted").trim() || "#52525b";
    const greenCol = styles.getPropertyValue("--dot-ok").trim() || styles.getPropertyValue("--green").trim() || "#16a34a";
    const yellowCol = styles.getPropertyValue("--dot-warn").trim() || styles.getPropertyValue("--yellow").trim() || "#d97706";
    const redCol = styles.getPropertyValue("--dot-bad").trim() || styles.getPropertyValue("--red").trim() || "#dc2626";
    const accentCol = styles.getPropertyValue("--accent").trim() || "#d94816";
    const bgCol = styles.getPropertyValue("--bg").trim() || "#ffffff";
    const cmpD1Col = styles.getPropertyValue("--cmp-d1").trim() || mutedCol;
    const cmpD2Col = styles.getPropertyValue("--cmp-d2").trim() || mutedCol;
    const isEink = state.theme === "warm";

    ctx.clearRect(0, 0, W, H);

    // Subtle target corridor (diagonal micro-hatch in E-Ink mode, calm tint otherwise)
    const yTop = yOf(state.thresholds.targetTop);
    const yBot = yOf(state.thresholds.targetBottom);
    ctx.fillStyle = bandCol;
    ctx.fillRect(pad.l, yTop, plotW, yBot - yTop);
    if (isEink) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(pad.l, yTop, plotW, yBot - yTop);
      ctx.clip();
      ctx.strokeStyle = "rgba(20,20,19,0.065)";
      ctx.lineWidth = 1;
      for (let x = pad.l - plotH; x < pad.l + plotW + plotH; x += 10) {
        ctx.beginPath();
        ctx.moveTo(x, yBot);
        ctx.lineTo(x + (yBot - yTop), yTop);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Clean right-side adaptive Y-axis ticks (always shows target bounds 3.9 & 10.0, expands for lows/highs without overlap)
    const targetBotDisp = state.units === "mmol" ? Number((tBot / 18.0182).toFixed(1)) : Math.round(tBot);
    const targetTopDisp = state.units === "mmol" ? Number((tTop / 18.0182).toFixed(1)) : Math.round(tTop);
    const candidateTicks = state.units === "mmol"
      ? [2.5, targetBotDisp, 7.0, targetTopDisp, 13.9, 16.7, 20.0, 24.0]
      : [45, targetBotDisp, 125, targetTopDisp, 250, 300, 360, 420];
    ctx.font = "11px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const drawnTickYs = [];
    // Prioritize drawing target bounds first so they never get dropped
    const sortedTicks = [...new Set(candidateTicks)].sort((a, b) => {
      const aBound = a === targetBotDisp || a === targetTopDisp ? 0 : 1;
      const bBound = b === targetBotDisp || b === targetTopDisp ? 0 : 1;
      return aBound - bBound || a - b;
    });
    for (const tk of sortedTicks) {
      const mg = state.units === "mmol" ? tk * 18.0182 : tk;
      if (mg < yMin + 2 || mg > yMax - 2) continue;
      const y = Math.round(yOf(mg)) + 0.5;
      if (drawnTickYs.some((py) => Math.abs(py - y) < 17)) continue;
      drawnTickYs.push(y);
      const isBound = Math.abs(mg - tTop) < 3 || Math.abs(mg - tBot) < 3;
      ctx.strokeStyle = gridCol;
      ctx.lineWidth = 1;
      ctx.setLineDash(isBound ? [3, 4] : []);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(W - pad.r, y);
      ctx.stroke();
      ctx.fillStyle = mutedCol;
      ctx.fillText(String(tk), W - pad.r + 7, y);
    }
    ctx.setLineDash([]);

    // X-axis time labels
    const spanH = (maxT - minT) / 3600_000;
    const stepH = spanH <= 1.6 ? 0.25 : spanH <= 3.5 ? 0.5 : spanH <= 7 ? 1 : spanH <= 14 ? 2 : spanH <= 28 ? 4 : 6;
    const stepMs = stepH * 3600_000;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const firstTick = Math.ceil(minT / stepMs) * stepMs;
    for (let ts = firstTick; ts <= maxT; ts += stepMs) {
      const x = xOf(ts);
      if (x < pad.l + 20 || x > W - pad.r - 18) continue;
      ctx.fillStyle = mutedCol;
      ctx.fillText(fmtTime(ts), x, H - pad.b + 6);
    }

    // Helper: interpolate nearest glucose y at a given timestamp for compact marker placement
    const sgvYAt = (ms) => {
      if (!pts.length) return pad.t + plotH * 0.5;
      let best = pts[0];
      let bestDiff = Math.abs(pts[0].date - ms);
      for (let i = 1; i < pts.length; i++) {
        const d = Math.abs(pts[i].date - ms);
        if (d < bestDiff) {
          bestDiff = d;
          best = pts[i];
        }
      }
      return yOf(best.sgv);
    };

    // Clip curve + predictions to plot area so panned points stay crisp inside bounds
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, plotW, plotH);
    ctx.clip();

    // 3-Day Comparison theme-tailored reference lines (2 days ago dashed & yesterday solid underneath today's dots)
    const drawGhostLine = (arr, color, width, dashPattern) => {
      if (arr.length < 2) return;
      ctx.strokeStyle = color;
      ctx.globalAlpha = 1;
      ctx.lineWidth = width;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      if (dashPattern && dashPattern.length) ctx.setLineDash(dashPattern);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < arr.length; i++) {
        const p = arr[i];
        const x = xOf(p.date);
        const y = yOf(p.sgv);
        if (!started || (i > 0 && p.date - arr[i - 1].date > 25 * 60_000)) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      if (dashPattern && dashPattern.length) ctx.setLineDash([]);
    };
    if (state.compare3d) {
      const cmpStyleMap = {
        white: { w1: 1.3, w2: 1.15, dash: [4, 4] },
        warm: { w1: 1.35, w2: 1.15, dash: [4, 4] },
        midnight: { w1: 1.35, w2: 1.2, dash: [5, 4] },
        obsidian: { w1: 1.35, w2: 1.2, dash: [5, 4] },
      };
      const cs = cmpStyleMap[state.theme] || cmpStyleMap.white;
      drawGhostLine(cmpD2, cmpD2Col, cs.w2, cs.dash);
      drawGhostLine(cmpD1, cmpD1Col, cs.w1, null);
    }

    // NOW hairline + closed-loop predictions rendered as crisp hollow forecast dots (authentic CGM feel)
    if (futureMs > 0) {
      const xNow = Math.round(xOf(now)) + 0.5;
      ctx.strokeStyle = gridCol;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(xNow, pad.t);
      ctx.lineTo(xNow, pad.t + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      let lastLabelY = -100;
      for (const curve of predCurves) {
        const pCol = isEink ? accentCol : curve.color;
        ctx.strokeStyle = pCol;
        ctx.lineWidth = 1.3;
        ctx.globalAlpha = 0.72;
        let endX = xNow;
        let endY = yOf(curve.values[0]);
        curve.values.forEach((mg, i) => {
          if (i === 0) return;
          const ts = curve.startMs + i * 5 * 60_000;
          if (ts > maxT) return;
          const px = xOf(Math.max(minT, ts));
          const py = yOf(mg);
          ctx.beginPath();
          ctx.arc(px, py, 2.0, 0, Math.PI * 2);
          ctx.stroke();
          endX = px;
          endY = py;
        });
        ctx.globalAlpha = 1;
        if (Math.abs(endY - lastLabelY) >= 13) {
          ctx.font = "10px -apple-system, BlinkMacSystemFont, sans-serif";
          ctx.fillStyle = pCol;
          ctx.textAlign = "right";
          ctx.textBaseline = "middle";
          ctx.fillText(curve.label, Math.min(W - pad.r - 3, endX + 2), Math.max(pad.t + 9, endY - 7));
          lastLabelY = endY;
        }
      }
    }

    // Authentic CGM discrete solid dots (auto-scales for dense 1-min CGMs at 12h/24h/48h)
    const baseDotR = state.hours <= 2.2 ? 3.9 : state.hours <= 3.5 ? 3.4 : state.hours <= 7 ? 2.8 : state.hours <= 14 ? 2.2 : state.hours <= 26 ? 1.8 : 1.4;
    const dotR = pts.length > 900 ? Math.min(baseDotR, 1.25) : pts.length > 450 ? Math.min(baseDotR, 1.55) : baseDotR;
    state.chartPoints = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const x = xOf(p.date);
      const y = yOf(p.sgv);
      const isLatest = isLive && i === pts.length - 1;
      const col =
        p.sgv <= state.thresholds.low ? redCol :
        p.sgv < state.thresholds.targetBottom ? redCol :
        p.sgv >= state.thresholds.high ? redCol :
        p.sgv > state.thresholds.targetTop ? yellowCol : greenCol;
      const latestCol = isEink ? accentCol : col;

      if (x >= pad.l && x <= W - pad.r) {
        if (isLatest) {
          ctx.beginPath();
          ctx.arc(x, y, dotR + 4.2, 0, Math.PI * 2);
          ctx.fillStyle = latestCol;
          ctx.globalAlpha = 0.2;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = isLatest ? latestCol : col;
        ctx.beginPath();
        ctx.arc(x, y, isLatest ? dotR + 0.8 : dotR, 0, Math.PI * 2);
        ctx.fill();
        if (isLatest) {
          ctx.strokeStyle = bgCol;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        state.chartPoints.push({ x, y, entry: p });
      }
    }

    // Compact, non-intrusive treatment event markers (NO vertical laser lines!)
    if (state.metrics.events !== false) {
      const trs = state.treatments
        .filter((tr) => tr.mills >= minT && tr.mills <= maxT)
        .sort((a, b) => a.mills - b.mills);
      let lastLabelX = -100;
      let lastBaseX = -100;
      for (const tr of trs) {
        const x = xOf(tr.mills);
        if (x < pad.l + 4 || x > W - pad.r - 4) continue;
        const hasCarb = typeof tr.carbs === "number" && tr.carbs > 0;
        const hasIns = typeof tr.insulin === "number" && tr.insulin > 0;

        if (hasCarb || hasIns) {
          const baseY = sgvYAt(tr.mills);
          const showText = state.hours <= 12 && x - lastLabelX >= 36;
          if (hasCarb) {
            const my = Math.min(pad.t + plotH - 14, baseY + 14);
            ctx.fillStyle = yellowCol;
            ctx.beginPath();
            ctx.moveTo(x, my - 4);
            ctx.lineTo(x - 4, my + 3);
            ctx.lineTo(x + 4, my + 3);
            ctx.closePath();
            ctx.fill();
            if (showText) {
              ctx.font = "10px -apple-system, BlinkMacSystemFont, sans-serif";
              ctx.textAlign = "center";
              ctx.textBaseline = "top";
              ctx.fillText(`${tr.carbs}g`, x, my + 5);
              lastLabelX = x;
            }
          }
          if (hasIns) {
            const my = Math.max(pad.t + 14, baseY - 14);
            ctx.fillStyle = "#38bdf8";
            ctx.beginPath();
            ctx.moveTo(x, my + 4);
            ctx.lineTo(x - 4, my - 3);
            ctx.lineTo(x + 4, my - 3);
            ctx.closePath();
            ctx.fill();
            if (showText) {
              ctx.font = "10px -apple-system, BlinkMacSystemFont, sans-serif";
              ctx.textAlign = "center";
              ctx.textBaseline = "bottom";
              ctx.fillText(`${tr.insulin}U`, x, my - 5);
              lastLabelX = x;
            }
          }
        } else if (x - lastBaseX >= 10) {
          // Quiet baseline micro-diamond for basal / profile / temp target (never obstructs curve!)
          const by = pad.t + plotH - 5;
          ctx.fillStyle = mutedCol;
          ctx.globalAlpha = 0.55;
          ctx.beginPath();
          ctx.moveTo(x, by - 3);
          ctx.lineTo(x + 3, by);
          ctx.lineTo(x, by + 3);
          ctx.lineTo(x - 3, by);
          ctx.closePath();
          ctx.fill();
          ctx.globalAlpha = 1;
          lastBaseX = x;
        }
      }
    }

    // Active hover crosshair
    if (state.hoverMs !== null && state.hoverMs >= minT && state.hoverMs <= maxT) {
      const hx = Math.round(xOf(state.hoverMs)) + 0.5;
      ctx.strokeStyle = mutedCol;
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, pad.t);
      ctx.lineTo(hx, pad.t + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    ctx.restore();

    if (pts.length === 0) {
      ctx.fillStyle = mutedCol;
      ctx.textAlign = "center";
      ctx.font = "13px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText(state.privateLocked ? t("private_gate_title") : t("no_data"), W / 2, H / 2);
    }

    drawBgBrush(now, minT, viewEnd);
  }

  function drawBgBrush(nowMs, viewStartMs, viewEndMs) {
    const canvas = $("bgBrush");
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    const now = nowMs || Date.now();
    const span48 = 48 * 3600_000;
    const min48 = now - span48;

    const styles = getComputedStyle(document.documentElement);
    const okCol = styles.getPropertyValue("--dot-ok").trim() || "#16a34a";
    const warnCol = styles.getPropertyValue("--dot-warn").trim() || "#d97706";
    const badCol = styles.getPropertyValue("--dot-bad").trim() || "#dc2626";
    const borderStrong = styles.getPropertyValue("--border-strong").trim() || "rgba(128,128,128,0.35)";
    const accentCol = styles.getPropertyValue("--accent").trim() || "#18181b";

    ctx.clearRect(0, 0, W, H);
    const xOf = (ms) => ((ms - min48) / span48) * W;
    const yOf = (mg) => H - 3 - ((Math.max(40, Math.min(280, mg)) - 40) / 240) * (H - 6);

    // Plot miniature 48h discrete dots
    ctx.globalAlpha = 0.55;
    for (const s of state.sgvs) {
      if (typeof s.sgv !== "number" || s.date < min48 || s.date > now) continue;
      ctx.fillStyle =
        s.sgv <= state.thresholds.low || s.sgv < state.thresholds.targetBottom || s.sgv >= state.thresholds.high
          ? badCol
          : s.sgv > state.thresholds.targetTop
            ? warnCol
            : okCol;
      ctx.fillRect(xOf(s.date) - 0.8, yOf(s.sgv) - 0.8, 1.6, 1.6);
    }
    ctx.globalAlpha = 1;

    // Active viewport lens highlight
    const x1 = Math.max(0, xOf(viewStartMs));
    const x2 = Math.min(W, xOf(viewEndMs));
    const bw = Math.max(12, x2 - x1);
    ctx.fillStyle = accentCol;
    ctx.globalAlpha = 0.13;
    ctx.fillRect(x1, 0, bw, H);
    ctx.globalAlpha = 0.8;
    ctx.strokeStyle = state.theme === "warm" ? accentCol : borderStrong;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x1 + 0.75, 0.75, bw - 1.5, H - 1.5);
    ctx.globalAlpha = 1;
  }

  function formatTreatmentBadges(tr) {
    const badges = [];
    if (typeof tr.insulin === "number" && tr.insulin > 0) badges.push(`💉 ${tr.insulin}U`);
    if (typeof tr.carbs === "number" && tr.carbs > 0) badges.push(`🍚 ${tr.carbs}g`);
    if (tr.eventType === "Temp Basal") {
      if (tr.duration === 0) {
        badges.push(`⚙️ ${t("badge_cancel_tb")}`);
      } else if (typeof tr.absolute === "number") {
        badges.push(`⚙️ ${tr.absolute} U/h`);
      } else if (typeof tr.percent === "number") {
        const pct = Math.round(100 + tr.percent);
        badges.push(pct === 0 ? `⚙️ ${t("badge_suspend_tb")}` : `⚙️ ${pct}% (${tr.percent >= 0 ? "+" : ""}${tr.percent}%)`);
      }
    }
    if (tr.eventType === "Temporary Target") {
      if (tr.duration === 0) {
        badges.push(`🎯 ${t("badge_cancel_tt")}`);
      } else if (typeof tr.targetBottom === "number" || typeof tr.targetTop === "number") {
        const lo = typeof tr.targetBottom === "number" ? tr.targetBottom : tr.targetTop;
        const hi = typeof tr.targetTop === "number" ? tr.targetTop : lo;
        const u = tr.units === "mmol" || tr.units === "mmol/L" ? "mmol/L" : "mg/dL";
        badges.push(lo === hi ? `🎯 ${lo} ${u}` : `🎯 ${lo}-${hi} ${u}`);
      }
    }
    if (tr.eventType === "BG Check" && typeof tr.glucose === "number") {
      const u = tr.units === "mmol" || tr.units === "mmol/L" ? "mmol/L" : "mg/dL";
      badges.push(`🩸 ${tr.glucose} ${u}`);
    }
    if (tr.eventType === "Temporary Override") {
      const label = tr.reasonDisplay || tr.reason || "Override";
      badges.push(`🎛️ ${String(label).replace(/</g, "&lt;")}`);
      if (typeof tr.insulinNeedsScaleFactor === "number") {
        badges.push(`${Math.round(tr.insulinNeedsScaleFactor * 100)}%`);
      }
    }
    if (tr.eventType === "Profile Switch") {
      if (tr.profile) badges.push(`📋 ${escHtml(tr.profile)}`);
      if (typeof tr.percentage === "number" && !String(tr.profile || "").includes("%")) badges.push(`${tr.percentage}%`);
    }
    if (tr.eventType === "Note" && tr.originalCustomizedName && !tr.notes) {
      badges.push(`📋 ${escHtml(tr.originalCustomizedName)}`);
    }
    if (typeof tr.duration === "number" && tr.duration > 0) badges.push(`⏱ ${tr.duration}m`);
    if (tr.notes) badges.push(escHtml(tr.notes));
    return badges;
  }

  function renderRecentTreatments() {
    const el = $("recentTreatments");
    if (!el) return;
    if (!state.treatments.length) {
      el.innerHTML = `<div class="hint">${escHtml(t("no_data"))}</div>`;
      return;
    }
    const canDel = Boolean(state.secretHash);
    el.innerHTML = state.treatments.slice(0, 15).map((tr) => {
      const badges = formatTreatmentBadges(tr);
      const id = escHtml(tr._id || tr.identifier || "");
      const delBtn = canDel && id
        ? `<button type="button" class="btn-del-tr" data-del-tr="${id}">${escHtml(t("delete"))}</button>`
        : "";
      return `<div class="list-item">
        <div class="list-item-main">
          <strong>${escHtml(tr.eventType || "")}</strong>
          <small>${badges.join(" · ") || "—"}</small>
        </div>
        <div class="list-item-side">
          <small>${escHtml(new Date(tr.mills).toLocaleString())}</small>
          ${delBtn}
        </div>
      </div>`;
    }).join("");
  }

  function syncCareportalFields() {
    if (!$("careQuickTypes")) return;
    const unitLabel = state.units === "mmol" ? "mmol/L" : "mg/dL";
    const validTypes = new Set(["Carb Correction", "Correction Bolus", "Meal Bolus", "BG Check", "Note"]);
    const ev = validTypes.has(state.careType) ? state.careType : "Carb Correction";
    state.careType = ev;

    document.querySelectorAll("#careQuickTypes .care-mode-btn").forEach((b) => {
      const ct = b.getAttribute("data-care-type");
      b.classList.toggle("active", ct === ev);
    });
    document.querySelectorAll("#careTipList .care-tip-item").forEach((li) => {
      li.classList.toggle("active", li.getAttribute("data-care-tip") === ev);
    });

    const showCarbs = ev === "Carb Correction" || ev === "Meal Bolus";
    const showInsulin = ev === "Correction Bolus" || ev === "Meal Bolus";
    const showBg = ev === "BG Check";

    $("wrapCarbs")?.classList.toggle("hidden", !showCarbs);
    $("wrapInsulin")?.classList.toggle("hidden", !showInsulin);
    $("wrapBgCheck")?.classList.toggle("hidden", !showBg);

    if ($("trCarbs")) $("trCarbs").disabled = !showCarbs;
    if ($("trInsulin")) $("trInsulin").disabled = !showInsulin;
    if ($("trGlucose")) $("trGlucose").disabled = !showBg;

    const bgLbl = $("bgCheckLabel");
    if (bgLbl) bgLbl.textContent = t("bg_check_label_unit", { unit: unitLabel });

    const bgInput = $("trGlucose");
    if (bgInput) {
      bgInput.step = state.units === "mmol" ? "0.1" : "1";
      bgInput.min = state.units === "mmol" ? "1.0" : "20";
      bgInput.max = state.units === "mmol" ? "33.3" : "600";
      bgInput.placeholder = t("ph_example", { val: state.units === "mmol" ? "6.5" : "118" });
    }

    document.querySelectorAll("#trTimePills [data-time-offset]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-time-offset") === state.careTimeOffset);
    });
    $("trCustomTime")?.classList.toggle("hidden", state.careTimeOffset !== "custom");
  }

  function drawAgpChart(agp) {
    const canvas = $("agpChart");
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    const pad = { l: 44, r: 16, t: 14, b: 26 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;
    const yMin = 36;
    const yMax = 300;
    const xOf = (hr) => pad.l + (hr / 23) * plotW;
    const yOf = (mg) => pad.t + plotH - ((Math.max(yMin, Math.min(yMax, mg)) - yMin) / (yMax - yMin)) * plotH;

    ctx.clearRect(0, 0, W, H);
    const styles = getComputedStyle(document.documentElement);
    const borderCol = styles.getPropertyValue("--border").trim();
    const muted = styles.getPropertyValue("--muted").trim();

    const yTop = yOf(state.thresholds.targetTop);
    const yBot = yOf(state.thresholds.targetBottom);
    ctx.fillStyle = "rgba(34, 197, 94, 0.10)";
    ctx.fillRect(pad.l, yTop, plotW, yBot - yTop);

    const ticks = state.units === "mmol" ? [3.9, 5.5, 7.8, 10.0, 13.9] : [70, 100, 140, 180, 250];
    ctx.font = "11px system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const tk of ticks) {
      const mg = state.units === "mmol" ? tk * 18.0182 : tk;
      const y = yOf(mg);
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = 1;
      ctx.setLineDash(mg === state.thresholds.targetTop || mg === state.thresholds.targetBottom ? [4, 4] : []);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(W - pad.r, y);
      ctx.stroke();
      ctx.fillStyle = muted;
      ctx.fillText(String(tk), pad.l - 6, y);
    }
    ctx.setLineDash([]);

    const valid = agp.filter((b) => b.count > 0);
    if (valid.length >= 2) {
      ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
      ctx.beginPath();
      valid.forEach((b, i) => (i === 0 ? ctx.moveTo(xOf(b.hour), yOf(b.p95)) : ctx.lineTo(xOf(b.hour), yOf(b.p95))));
      for (let i = valid.length - 1; i >= 0; i--) ctx.lineTo(xOf(valid[i].hour), yOf(valid[i].p5));
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = "rgba(56, 189, 248, 0.34)";
      ctx.beginPath();
      valid.forEach((b, i) => (i === 0 ? ctx.moveTo(xOf(b.hour), yOf(b.p75)) : ctx.lineTo(xOf(b.hour), yOf(b.p75))));
      for (let i = valid.length - 1; i >= 0; i--) ctx.lineTo(xOf(valid[i].hour), yOf(valid[i].p25));
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      valid.forEach((b, i) => (i === 0 ? ctx.moveTo(xOf(b.hour), yOf(b.p50)) : ctx.lineTo(xOf(b.hour), yOf(b.p50))));
      ctx.stroke();
    }

    ctx.fillStyle = muted;
    ctx.font = "11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let h = 0; h <= 23; h += 3) {
      ctx.fillText(`${String(h).padStart(2, "0")}:00`, xOf(h), H - pad.b + 7);
    }
  }

  function renderAll() {
    renderHero();
    requestAnimationFrame(() => drawGlucoseChart());
  }

  function renderReportView(r) {
    if (!r) return;
    const unitLbl = state.units === "mmol" ? "mmol/L" : "mg/dL";
    $("kpiTir").textContent = r.readingCount ? `${r.tir.inRangePct}%` : "--%";
    $("kpiMean").textContent = r.meanMgdl !== null ? `${fmtBg(r.meanMgdl)} ${unitLbl}` : "--";
    $("kpiSd").textContent = r.sdMgdl !== null ? `SD ${fmtBg(r.sdMgdl)}` : "SD --";
    $("kpiGmi").textContent = r.gmiPct !== null ? `${r.gmiPct}%` : "--%";
    $("kpiCv").textContent = r.cvPct !== null ? `${r.cvPct}%` : "--%";
    $("kpiActive").textContent = `CGM ${r.activePct}% (${r.readingCount})`;

    const segs = [
      { cls: "tir-vlow", pct: r.tir.veryLowPct, label: `<${fmtBg(r.thresholds.veryLow)}` },
      { cls: "tir-low", pct: r.tir.lowPct, label: t("tir_low") },
      { cls: "tir-in", pct: r.tir.inRangePct, label: `TIR` },
      { cls: "tir-high", pct: r.tir.highPct, label: t("tir_high") },
      { cls: "tir-vhigh", pct: r.tir.veryHighPct, label: `>${fmtBg(r.thresholds.veryHigh)}` },
    ];
    $("tirBar").innerHTML = segs.map((s) => `<div class="tir-seg ${s.cls}" style="width:${s.pct}%"></div>`).join("");
    $("tirLegend").innerHTML = segs.map((s) => `<span>${s.label}: <strong>${s.pct}%</strong></span>`).join("");

    drawAgpChart(r.agp);

    $("dailyTbody").innerHTML = r.daily.length
      ? r.daily.map((d) => `<tr>
          <td>${d.date}</td>
          <td>${d.count ? fmtBg(d.meanMgdl) : "—"}</td>
          <td><strong>${d.tirPct}%</strong></td>
          <td>${d.lowPct}% / ${d.highPct}%</td>
          <td>${d.totalCarbs}g / ${d.totalInsulin}U</td>
        </tr>`).join("")
      : `<tr><td colspan="5" class="hint">${t("no_data")}</td></tr>`;
  }

  async function loadReports() {
    const tzOffset = -new Date().getTimezoneOffset();
    const r = await apiFetch(`/api/v2/reports/summary?days=${state.reportDays}&tzOffset=${tzOffset}`, {
      headers: authHeaders(false),
    });
    state.lastReport = r;
    state.lastReportDays = state.reportDays;
    renderReportView(r);
  }

  function escHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function mgdlToInput(mg) {
    if (!Number.isFinite(mg)) return "";
    return state.units === "mmol" ? Number((mg / 18.0182).toFixed(1)) : Math.round(mg);
  }

  function inputToMgdl(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return state.units === "mmol" ? Math.round(n * 18.0182) : Math.round(n);
  }

  function renderSoundPickerUI() {
    const enabled = Boolean(state.alertSound && state.alertSound.enabled);
    const preset = (state.alertSound && state.alertSound.preset) || "medical";
    if ($("cfgLocalSound")) $("cfgLocalSound").checked = enabled;
    if ($("soundPickerPanel")) $("soundPickerPanel").classList.toggle("hidden", !enabled);
    document.querySelectorAll("#soundPresetGroup .st-sound-chip").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-sound-preset") === preset);
    });
  }

  function syncAlertTogglePanels() {
    const masterOn = $("cfgAlertEnabled") ? $("cfgAlertEnabled").checked : true;
    const rapidOn = $("cfgRapidEnabled") ? $("cfgRapidEnabled").checked : true;
    const staleOn = $("cfgStaleEnabled") ? $("cfgStaleEnabled").checked : true;
    if ($("alertMasterBody")) $("alertMasterBody").classList.toggle("hidden", !masterOn);
    if ($("rapidThresholdRow")) $("rapidThresholdRow").classList.toggle("hidden", !rapidOn);
    if ($("staleThresholdRow")) $("staleThresholdRow").classList.toggle("hidden", !staleOn);
    renderSoundPickerUI();
  }

  function syncAlertThresholdInputs() {
    const step = state.units === "mmol" ? "0.1" : "1";
    const unitLbl = state.units === "mmol" ? "mmol/L" : "mg/dL";
    const titleEl = $("stThresholdTitle");
    if (titleEl) {
      titleEl.textContent = t("st_threshold_title", { unit: unitLbl });
    }
    const rapidLbl = $("lblRapidDelta");
    if (rapidLbl) {
      rapidLbl.textContent = t("lbl_rapid_delta", { unit: unitLbl });
    }
    const cfg = state.alertConfig || DEFAULT_ALERT_MGDL;
    const glucosePairs = [
      ["cfgUrgLow", cfg.urgentLow, DEFAULT_ALERT_MGDL.urgentLow],
      ["cfgLow", cfg.low, DEFAULT_ALERT_MGDL.low],
      ["cfgHigh", cfg.high, DEFAULT_ALERT_MGDL.high],
      ["cfgUrgHigh", cfg.urgentHigh, DEFAULT_ALERT_MGDL.urgentHigh],
      ["cfgRapidDelta", cfg.rapidDeltaMgdl, DEFAULT_ALERT_MGDL.rapidDeltaMgdl],
    ];
    for (const [id, mg, defMg] of glucosePairs) {
      const inp = $(id);
      if (!inp) continue;
      const defDisp = String(mgdlToInput(defMg));
      inp.step = step;
      inp.placeholder = defDisp;
      inp.value = String(mgdlToInput(Number.isFinite(mg) && mg > 0 ? mg : defMg));
    }
    if ($("cfgRapidDelta")) {
      $("cfgRapidDelta").min = state.units === "mmol" ? "0.3" : "5";
    }
    if ($("cfgStaleMin")) {
      $("cfgStaleMin").placeholder = String(DEFAULT_ALERT_MGDL.staleWarnMins);
      $("cfgStaleMin").value = String(
        Number.isFinite(cfg.staleWarnMins) && cfg.staleWarnMins >= 5
          ? cfg.staleWarnMins
          : DEFAULT_ALERT_MGDL.staleWarnMins,
      );
    }
    if ($("cfgCooldown")) {
      $("cfgCooldown").placeholder = String(DEFAULT_ALERT_MGDL.cooldownMins);
      $("cfgCooldown").value = String(
        Number.isFinite(cfg.cooldownMins) && cfg.cooldownMins >= 1
          ? cfg.cooldownMins
          : DEFAULT_ALERT_MGDL.cooldownMins,
      );
    }
    if ($("cfgAlertEnabled")) $("cfgAlertEnabled").checked = cfg.enabled !== false;
    if ($("cfgRapidEnabled")) $("cfgRapidEnabled").checked = cfg.rapidEnabled !== false;
    if ($("cfgStaleEnabled")) $("cfgStaleEnabled").checked = cfg.staleEnabled !== false;
    if ($("cfgLocalBanner")) $("cfgLocalBanner").checked = state.metrics.alerts !== false;
    syncAlertTogglePanels();
  }

  function renderChannelEditor() {
    const type = state.selectedChannelType || "bark";
    const meta = CHANNEL_META[type] || CHANNEL_META.bark;
    if ($("chType")) $("chType").value = type;
    document.querySelectorAll("#stChannelChips .st-ch-chip").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-ch") === type);
    });
    if ($("stChGuide")) $("stChGuide").textContent = t(meta.guideKey);
    const hasUrl = meta.fields.includes("url");
    const hasTok = meta.fields.includes("token");
    const hasChat = meta.fields.includes("chatId");
    if ($("chUrlWrap")) $("chUrlWrap").classList.toggle("hidden", !hasUrl);
    if ($("chTokenWrap")) $("chTokenWrap").classList.toggle("hidden", !hasTok);
    if ($("chChatIdWrap")) $("chChatIdWrap").classList.toggle("hidden", !hasChat);
    if (hasUrl && $("chUrlLabel") && $("chUrl")) {
      $("chUrlLabel").textContent = t(meta.urlLblKey);
      $("chUrl").placeholder = meta.urlPhKey ? t(meta.urlPhKey) : meta.urlPh;
    }
    if (hasTok && $("chTokenLabel") && $("chToken")) {
      $("chTokenLabel").textContent = meta.tokenLbl;
      $("chToken").placeholder = meta.tokenPh;
    }
    if (hasChat && $("chChatIdLabel") && $("chChatId")) {
      $("chChatIdLabel").textContent = meta.chatLbl;
      $("chChatId").placeholder = meta.chatPhKey ? t(meta.chatPhKey) : meta.chatPh;
    }
  }

  function buildXdripAuthUrl(origin, secretPart) {
    try {
      const u = new URL(origin);
      return `${u.protocol}//${secretPart}@${u.host}/api/v1/`;
    } catch {
      return `${origin.replace(/^https?:\/\//, (m) => `${m}${secretPart}@`)}/api/v1/`;
    }
  }

  function renderMaskedSecretRow(label, plainValue, maskedDisplay) {
    if (!state.secretHash) {
      return `
        <div class="st-copy-row">
          <div class="st-copy-meta">
            <div class="st-copy-label">${escHtml(label)}</div>
            <code class="st-copy-code">${escHtml(t("src_unlock_to_gen"))}</code>
          </div>
          <button class="btn btn-sm reauth-secret-btn" type="button">${escHtml(t("auth_btn"))}</button>
        </div>
      `;
    }
    if (!state.secretPlain) {
      return `
        <div class="st-copy-row">
          <div class="st-copy-meta">
            <div class="st-copy-label">${escHtml(label)}</div>
            <code class="st-copy-code">${escHtml(maskedDisplay)}</code>
          </div>
          <button class="btn btn-sm reauth-secret-btn" type="button">${escHtml(t("src_reenter_to_copy"))}</button>
        </div>
      `;
    }
    const visibleText = state.revealSecrets ? plainValue : maskedDisplay;
    const eyeLabel = state.revealSecrets ? t("src_hide") : t("src_show");
    return `
      <div class="st-copy-row highlight">
        <div class="st-copy-meta">
          <div class="st-copy-label">${escHtml(label)}</div>
          <code class="st-copy-code">${escHtml(visibleText)}</code>
        </div>
        <div class="st-copy-actions">
          <button class="secret-eye-btn" type="button" title="${escHtml(eyeLabel)}">${state.revealSecrets ? "🙈" : "👁"} ${escHtml(eyeLabel)}</button>
          <button class="btn btn-primary btn-sm copy-btn" data-copy="${escHtml(plainValue)}" type="button">${escHtml(t("copy"))}</button>
        </div>
      </div>
    `;
  }

  function renderSourcePanel() {
    const src = state.selectedSource || "xdrip";
    document.querySelectorAll("#stSourcePicker .st-app-card").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-src") === src);
    });
    const guideEl = $("stSrcGuideBlock");
    const cloudEl = $("stSrcCloudBlock");
    if (!guideEl || !cloudEl) return;

    const isCloud = src === "librelinkup" || src === "dexcom";
    guideEl.classList.toggle("hidden", isCloud);
    cloudEl.classList.toggle("hidden", !isCloud);

    const origin = location.origin;

    if (!isCloud) {
      const existingAaps = (state.subjects || []).find(
        (s) => String(s.name || "").toLowerCase() === "aaps" && Array.isArray(s.roles) && s.roles.includes("admin"),
      );
      if (src === "standard") {
        guideEl.innerHTML = `
          <div class="st-block-head">
            <strong class="st-block-title">${escHtml(t("src_std_title"))}</strong>
          </div>
          <div class="st-copy-row">
            <div class="st-copy-meta">
              <div class="st-copy-label">${escHtml(t("src_site_url_lbl"))}</div>
              <code class="st-copy-code">${escHtml(origin)}</code>
            </div>
            <button class="btn btn-primary btn-sm copy-btn" data-copy="${escHtml(origin)}" type="button">${escHtml(t("copy"))}</button>
          </div>
          ${renderMaskedSecretRow(
            t("src_secret_lbl"),
            state.secretPlain,
            "••••••••••••",
          )}
        `;
      } else if (src === "xdrip") {
        const xdripPlainUrl = state.secretPlain ? buildXdripAuthUrl(origin, state.secretPlain) : "";
        const xdripMaskedUrl = buildXdripAuthUrl(origin, "••••••••••••");
        guideEl.innerHTML = `
          <div class="st-block-head">
            <strong class="st-block-title">${escHtml(t("src_xdrip_title"))}</strong>
          </div>
          ${renderMaskedSecretRow(
            t("src_xdrip_oneclick_lbl"),
            xdripPlainUrl,
            xdripMaskedUrl,
          )}
        `;
      } else if (src === "aaps") {
        guideEl.innerHTML = `
          <div class="st-block-head">
            <strong class="st-block-title">${escHtml(t("src_aaps_title"))}</strong>
          </div>
          <div class="st-copy-row">
            <div class="st-copy-meta">
              <div class="st-copy-label">Nightscout URL</div>
              <code class="st-copy-code">${escHtml(origin)}</code>
            </div>
            <button class="chip copy-btn" data-copy="${escHtml(origin)}" type="button">${escHtml(t("copy"))}</button>
          </div>
          ${existingAaps ? `
          <div class="st-copy-row highlight">
            <div class="st-copy-meta">
              <div class="st-copy-label">Access Token (v3)</div>
              <code class="st-copy-code">${escHtml(existingAaps.accessToken)}</code>
            </div>
            <button class="btn btn-primary btn-sm copy-btn" data-copy="${escHtml(existingAaps.accessToken)}" type="button">${escHtml(t("copy"))}</button>
          </div>` : `
          <div class="st-copy-row">
            <div class="st-copy-meta">
              <div class="st-copy-label">Access Token (v3)</div>
              <div class="hint">${escHtml(t("src_aaps_token_empty"))}</div>
            </div>
            <button id="btnOneClickAaps" class="btn btn-primary btn-sm" type="button">${escHtml(t("one_click_aaps"))}</button>
          </div>`}
          <div id="maintStatus" class="status-msg"></div>
        `;
      } else {
        guideEl.innerHTML = `
          <div class="st-block-head">
            <strong class="st-block-title">${escHtml(t("src_loop_title"))}</strong>
          </div>
          <div class="st-copy-row">
            <div class="st-copy-meta">
              <div class="st-copy-label">${escHtml(t("src_site_url_lbl"))}</div>
              <code class="st-copy-code">${escHtml(origin)}</code>
            </div>
            <button class="btn btn-primary btn-sm copy-btn" data-copy="${escHtml(origin)}" type="button">${escHtml(t("copy"))}</button>
          </div>
          ${renderMaskedSecretRow(
            t("src_secret_lbl"),
            state.secretPlain,
            "••••••••••••",
          )}
        `;
      }
      return;
    }

    // Cloud CGM Connector (LibreLinkUp or Dexcom only — scoped regions!)
    const regions = CLOUD_REGIONS[src] || CLOUD_REGIONS.dexcom;
    $("connProvider").value = src;
    $("stCloudTitle").textContent = src === "librelinkup" ? t("conn_libre_title") : t("conn_dexcom_title");
    $("connUserLabel").textContent = src === "librelinkup" ? t("conn_libre_user") : t("conn_dexcom_user");
    $("connUser").placeholder = src === "librelinkup" ? "name@example.com" : t("conn_dexcom_ph");

    const curCfg = state.connectorConfig;
    const desiredRegion = (curCfg && curCfg.provider === src && curCfg.region)
      ? curCfg.region
      : (src === "librelinkup" ? "global" : "ous");

    $("connRegion").innerHTML = regions.map((r) =>
      `<option value="${r.v}"${r.v === desiredRegion ? " selected" : ""}>${escHtml(t(r.key))}</option>`
    ).join("");

    if (curCfg && curCfg.provider === src) {
      $("connUser").value = curCfg.username || "";
      $("connInterval").value = curCfg.intervalMins || 5;
      $("connEnabled").value = curCfg.enabled ? "true" : "false";
    } else {
      $("connEnabled").value = "true";
    }
  }

  function renderSharePanels() {
    const famBlock = $("familyShareBlock");
    const famEl = $("familyShareList");
    const tokEl = $("tokenList");
    const origin = location.origin;
    const subjects = Array.isArray(state.subjects) ? state.subjects : [];
    const readableList = subjects.filter((s) => Array.isArray(s.roles) && s.roles.includes("readable") && !s.roles.includes("admin"));
    const isPrivate = state.privacyMode === "private";

    document.querySelectorAll("#privacyModeGroup .privacy-opt[data-privacy]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-privacy") === state.privacyMode);
    });

    if (famBlock) {
      famBlock.classList.toggle("hidden", !isPrivate);
    }

    if (famEl && isPrivate) {
      if (!state.secretHash) {
        famEl.innerHTML = `<div class="hint">${escHtml(t("st_family_locked"))}</div>`;
      } else if (!readableList.length) {
        famEl.innerHTML = `<div class="hint">${escHtml(t("st_family_empty"))}</div>`;
      } else {
        famEl.innerHTML = readableList.map((s) => {
          const shareUrl = `${origin}/?token=${encodeURIComponent(s.accessToken)}`;
          return `<div class="st-copy-row">
            <div class="st-copy-meta">
              <div class="st-copy-label">${escHtml(s.name)} · ${escHtml(t("st_family_ro"))}</div>
              <code class="st-copy-code">${escHtml(shareUrl)}</code>
            </div>
            <div class="form-actions">
              <button class="btn btn-sm copy-btn" data-copy="${escHtml(shareUrl)}" type="button">${escHtml(t("st_copy_link"))}</button>
              <button class="btn btn-sm btn-danger rm-subj-btn" data-id="${escHtml(s.id)}" type="button">${escHtml(t("st_revoke"))}</button>
            </div>
          </div>`;
        }).join("");
      }
    }

    if (tokEl) {
      tokEl.innerHTML = subjects.length
        ? subjects.map((s) => `
            <div class="list-item">
              <div class="list-item-main">
                <strong>${escHtml(s.name)} (${escHtml((s.roles || []).join(", "))})</strong>
                <code>${escHtml(s.accessToken)}</code>
              </div>
              <div class="form-actions">
                <button class="chip copy-btn" data-copy="${escHtml(s.accessToken)}" type="button">${escHtml(t("copy"))}</button>
                <button class="btn btn-sm btn-danger rm-subj-btn" data-id="${escHtml(s.id)}" type="button">${escHtml(t("delete"))}</button>
              </div>
            </div>
          `).join("")
        : `<div class="hint">${escHtml(t("no_data"))}</div>`;
    }
  }

  function renderSettingsNav() {
    const shell = $("stShell");
    if (!shell) return;
    const sec = state.settingsSection || "source";

    if ($("stAuthBar")) $("stAuthBar").classList.toggle("hidden", Boolean(state.secretHash));
    shell.classList.toggle("mobile-drill", Boolean(state.settingsMobileDrill));

    document.querySelectorAll(".st-nav-item[data-st-sec]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-st-sec") === sec);
    });
    document.querySelectorAll(".st-pane[id^='st-pane-']").forEach((pane) => {
      pane.classList.toggle("active", pane.id === `st-pane-${sec}`);
    });
    const titleKeyMap = {
      source: "st_nav_source",
      alerts: "st_nav_alerts",
      share: "st_nav_share",
      sugerrgb: "st_nav_suger_rgb",
      migrate: "st_nav_migrate",
      quota: "st_nav_quota",
      about: "st_nav_about",
    };
    if ($("stMobileTitle")) $("stMobileTitle").textContent = t(titleKeyMap[sec] || "tab_settings");

    // Live status badges & 3-step onboarding pills
    const hasBg = state.sgvs.length > 0;
    const cloudOn = Boolean(state.connectorConfig && state.connectorConfig.enabled && state.connectorConfig.provider !== "none");
    const chCount = (state.alertConfig && Array.isArray(state.alertConfig.channels)) ? state.alertConfig.channels.length : 0;
    const famCount = (state.subjects || []).filter((s) => Array.isArray(s.roles) && s.roles.includes("readable") && !s.roles.includes("admin")).length;

    const bSrc = $("stBadgeSource");
    if (bSrc) {
      bSrc.textContent = hasBg ? t("st_badge_live") : cloudOn ? t("st_badge_cloud") : t("st_badge_setup");
      bSrc.className = "st-badge" + (hasBg || cloudOn ? " ok" : "");
    }
    const bAlt = $("stBadgeAlerts");
    if (bAlt) {
      const alertsDisabled = Boolean(state.alertConfig && state.alertConfig.enabled === false);
      if (alertsDisabled) {
        bAlt.textContent = t("st_badge_disabled");
        bAlt.className = "st-badge";
      } else {
        bAlt.textContent = chCount > 0 ? t("st_badge_ch", { count: chCount }) : t("st_badge_off");
        bAlt.className = "st-badge" + (chCount > 0 ? " ok" : "");
      }
    }
    const bSh = $("stBadgeShare");
    if (bSh) {
      const isPriv = state.privacyMode === "private";
      if (isPriv) {
        bSh.textContent = famCount > 0 ? t("st_badge_priv_n", { count: famCount }) : t("st_badge_priv");
        bSh.className = "st-badge ok";
      } else {
        bSh.textContent = t("st_badge_pub");
        bSh.className = "st-badge";
      }
    }
    const bSrgb = $("stBadgeSugerRgb");
    if (bSrgb) {
      const lamps = Array.isArray(state.sugerRgbDevices) ? state.sugerRgbDevices : [];
      const onlineCount = lamps.filter((d) => d && d.online).length;
      if (!state.secretHash || lamps.length === 0) {
        bSrgb.textContent = "--";
        bSrgb.className = "st-badge";
      } else if (onlineCount > 0) {
        bSrgb.textContent = t("srgb_count_badge", { online: onlineCount });
        bSrgb.className = "st-badge ok";
      } else {
        bSrgb.textContent = t("srgb_count_total", { total: lamps.length });
        bSrgb.className = "st-badge";
      }
    }
  }

  function openSettingsSection(sec, mobileDrill = true) {
    state.settingsSection = sec;
    state.settingsMobileDrill = mobileDrill;
    renderSettingsNav();
    if (sec === "sugerrgb") loadSugerRgbDevices();
    if (sec === "quota") loadQuotaReport();
    if (sec === "about") loadVersionInfo(false);
  }

  function srgbMinsToTime(totalMin) {
    const n = Number.isFinite(Number(totalMin)) ? Math.max(0, Math.min(1439, Math.round(Number(totalMin)))) : 0;
    const hh = String(Math.floor(n / 60)).padStart(2, "0");
    const mm = String(n % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  function srgbTimeToMins(str, fallback) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || "").trim());
    if (!m) return fallback;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return fallback;
    return hh * 60 + mm;
  }

  function srgbFormatTz(offsetMin) {
    const sign = offsetMin >= 0 ? "+" : "-";
    const abs = Math.abs(Math.round(offsetMin));
    const hh = String(Math.floor(abs / 60)).padStart(2, "0");
    const mm = String(abs % 60).padStart(2, "0");
    return `UTC${sign}${hh}:${mm}`;
  }

  function srgbBuildTzOptions(currentOffset) {
    const cur = Number.isFinite(Number(currentOffset)) ? Math.max(-720, Math.min(840, Math.round(Number(currentOffset)))) : 480;
    const vals = [];
    for (let m = -720; m <= 840; m += 30) vals.push(m);
    if (!vals.includes(cur)) {
      vals.push(cur);
      vals.sort((a, b) => a - b);
    }
    return vals
      .map((m) => `<option value="${m}"${m === cur ? " selected" : ""}>${escHtml(srgbFormatTz(m))}</option>`)
      .join("");
  }

  function renderSugerRgbPanel() {
    const lockedBox = $("srgbLockedBox");
    const controls = $("srgbTokenControls");
    const preview = $("srgbTokenPreview");
    const rotateBtn = $("btnSrgbRotateLink");
    const countEl = $("srgbDeviceCount");
    const listEl = $("srgbDeviceList");
    if (!listEl) return;

    const unlocked = Boolean(state.secretHash);
    if (lockedBox) lockedBox.classList.toggle("hidden", unlocked);
    if (controls) controls.classList.toggle("hidden", !unlocked);

    const tokInfo = unlocked ? state.sugerRgbTokenInfo : null;
    if (rotateBtn) rotateBtn.classList.toggle("hidden", !tokInfo);
    if (preview) {
      if (tokInfo && tokInfo.connectUrl) {
        preview.innerHTML = `<div class="st-copy-row highlight">
          <div class="st-copy-meta">
            <div class="st-copy-label">${escHtml(t("srgb_link_label"))}</div>
            <code class="st-copy-code">${escHtml(tokInfo.connectUrl)}</code>
          </div>
          <div class="st-copy-actions">
            <button class="btn btn-sm copy-btn" data-copy="${escHtml(tokInfo.connectUrl)}" type="button">${escHtml(t("st_copy_link"))}</button>
          </div>
        </div>`;
      } else {
        preview.innerHTML = "";
      }
    }

    const devices = unlocked && Array.isArray(state.sugerRgbDevices) ? state.sugerRgbDevices : [];
    const maxDevs = state.sugerRgbMaxDevices || 16;
    if (countEl) {
      countEl.textContent = `${devices.length} / ${maxDevs}`;
    }

    if (!unlocked) {
      listEl.innerHTML = `<div class="srgb-empty">
        <strong>${escHtml(t("st_locked_title"))}</strong>
        <p>${escHtml(t("srgb_locked_hint"))}</p>
      </div>`;
      return;
    }

    if (devices.length === 0) {
      listEl.innerHTML = `<div class="srgb-empty">
        <strong>${escHtml(t("srgb_empty_title"))}</strong>
        <p>${escHtml(t("srgb_empty_desc", { max: maxDevs }))}</p>
      </div>`;
      return;
    }

    listEl.innerHTML = devices.map((dev) => {
      const id = String(dev.deviceId || "");
      const cfg = (dev.config && typeof dev.config === "object") ? dev.config : {};
      const online = Boolean(dev.online);
      const metaParts = [id];
      if (dev.fw) metaParts.push(t("srgb_meta_fw", { fw: dev.fw }));
      metaParts.push(t("srgb_meta_rev", { rev: Number(dev.rev) || 0 }));

      const displayStyle = [0, 1, 2].includes(Number(cfg.displayStyle)) ? Number(cfg.displayStyle) : 2;
      const unitMode = [0, 1, 2].includes(Number(cfg.unitMode)) ? Number(cfg.unitMode) : 0;
      const sceneEnabled = Boolean(cfg.sceneEnabled);
      const daySnoozeMin = [10, 15, 30].includes(Number(cfg.daySnoozeMin)) ? Number(cfg.daySnoozeMin) : 15;
      const nightEnabled = cfg.nightEnabled !== false;
      const nightStartStr = srgbMinsToTime(cfg.nightStartMin !== undefined ? cfg.nightStartMin : 1350);
      const nightEndStr = srgbMinsToTime(cfg.nightEndMin !== undefined ? cfg.nightEndMin : 450);
      const nightSnoozeMin = [15, 30, 45, 60].includes(Number(cfg.nightSnoozeMin)) ? Number(cfg.nightSnoozeMin) : 30;
      const browserTz = Math.max(-720, Math.min(840, -new Date().getTimezoneOffset()));
      const tzOffsetMin =
        Number(dev.rev) > 0 && Number.isFinite(Number(cfg.tzOffsetMin))
          ? Number(cfg.tzOffsetMin)
          : browserTz;

      const configFieldsHtml = `
        <div class="srgb-section">
          <div class="srgb-grid">
            <label class="span-2">
              <span>${escHtml(t("srgb_field_name"))}</span>
              <input type="text" name="name" maxlength="48" value="${escHtml(dev.name || "")}" placeholder="${escHtml(t("srgb_field_name_ph"))}" />
            </label>
            <label>
              <span>${escHtml(t("srgb_field_style"))}</span>
              <select name="displayStyle">
                <option value="0"${displayStyle === 0 ? " selected" : ""}>${escHtml(t("srgb_style_0"))}</option>
                <option value="1"${displayStyle === 1 ? " selected" : ""}>${escHtml(t("srgb_style_1"))}</option>
                <option value="2"${displayStyle === 2 ? " selected" : ""}>${escHtml(t("srgb_style_2"))}</option>
              </select>
            </label>
            <label>
              <span>${escHtml(t("srgb_field_unit"))}</span>
              <select name="unitMode">
                <option value="0"${unitMode === 0 ? " selected" : ""}>${escHtml(t("srgb_unit_0"))}</option>
                <option value="1"${unitMode === 1 ? " selected" : ""}>${escHtml(t("srgb_unit_1"))}</option>
                <option value="2"${unitMode === 2 ? " selected" : ""}>${escHtml(t("srgb_unit_2"))}</option>
              </select>
            </label>
          </div>
        </div>
        <div class="srgb-section">
          <div class="srgb-toggle-stack">
            <div class="srgb-toggle-item">
              <div class="srgb-toggle-item-copy">
                <strong>${escHtml(t("srgb_field_scene"))}</strong>
                <small>${escHtml(t("srgb_field_scene_desc"))}</small>
              </div>
              <label class="toggle-switch">
                <input type="checkbox" name="sceneEnabled" class="srgb-dnd-toggle"${sceneEnabled ? " checked" : ""} />
                <span class="toggle-track" aria-hidden="true"></span>
              </label>
            </div>
          </div>
          <div class="srgb-sub-panel srgb-dnd-body${sceneEnabled ? "" : " hidden"}">
            <div class="srgb-grid">
              <label>
                <span>${escHtml(t("srgb_field_day_snooze"))}</span>
                <select name="daySnoozeMin">
                  ${[10, 15, 30].map((m) => `<option value="${m}"${daySnoozeMin === m ? " selected" : ""}>${escHtml(t("srgb_snooze_min", { mins: m }))}</option>`).join("")}
                </select>
              </label>
              <label>
                <span>${escHtml(t("srgb_field_tz"))}</span>
                <div class="srgb-tz-row">
                  <select name="tzOffsetMin">${srgbBuildTzOptions(tzOffsetMin)}</select>
                  <button type="button" class="chip srgb-tz-local-btn">${escHtml(t("srgb_btn_use_local_tz"))}</button>
                </div>
              </label>
            </div>
            <div class="srgb-toggle-stack">
              <div class="srgb-toggle-item">
                <div class="srgb-toggle-item-copy">
                  <strong>${escHtml(t("srgb_field_night"))}</strong>
                  <small>${escHtml(t("srgb_field_night_desc"))}</small>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" name="nightEnabled" class="srgb-night-toggle"${nightEnabled ? " checked" : ""} />
                  <span class="toggle-track" aria-hidden="true"></span>
                </label>
              </div>
            </div>
            <div class="srgb-sub-panel srgb-night-body${nightEnabled ? "" : " hidden"}">
              <div class="srgb-grid">
                <label>
                  <span>${escHtml(t("srgb_field_night_start"))}</span>
                  <input type="time" name="nightStartTime" value="${escHtml(nightStartStr)}" />
                </label>
                <label>
                  <span>${escHtml(t("srgb_field_night_end"))}</span>
                  <input type="time" name="nightEndTime" value="${escHtml(nightEndStr)}" />
                </label>
                <label class="span-2">
                  <span>${escHtml(t("srgb_field_night_snooze"))}</span>
                  <select name="nightSnoozeMin">
                    ${[15, 30, 45, 60].map((m) => `<option value="${m}"${nightSnoozeMin === m ? " selected" : ""}>${escHtml(t("srgb_snooze_min", { mins: m }))}</option>`).join("")}
                  </select>
                </label>
              </div>
            </div>
          </div>
        </div>
      `;

      return `<article class="srgb-card" data-device-id="${escHtml(id)}">
        <div class="srgb-card-head">
          <div class="srgb-card-title-wrap">
            <div class="srgb-card-title-row">
              <span class="srgb-status-pill ${online ? "online" : "offline"}"><i class="srgb-dot"></i>${escHtml(online ? t("srgb_online") : t("srgb_offline"))}</span>
              <strong class="srgb-card-name">${escHtml(dev.name || id)}</strong>
            </div>
            <div class="srgb-meta-line">${escHtml(metaParts.join(" · "))}</div>
          </div>
          <button type="button" class="btn btn-sm btn-danger srgb-del-btn" data-device-id="${escHtml(id)}" data-device-name="${escHtml(dev.name || id)}">${escHtml(t("srgb_btn_delete"))}</button>
        </div>

        <form class="srgb-form" data-device-id="${escHtml(id)}">
          ${configFieldsHtml}
          <div class="srgb-card-foot">
            <button type="submit" class="btn btn-primary btn-sm">${escHtml(t("srgb_btn_save"))}</button>
            <span class="status-msg srgb-card-status"></span>
          </div>
        </form>
      </article>`;
    }).join("");
  }

  async function loadSugerRgbDevices() {
    if (!state.secretHash) {
      state.sugerRgbDevices = [];
      state.sugerRgbTokenInfo = null;
      state.sugerRgbLoaded = false;
      renderSugerRgbPanel();
      renderSettingsNav();
      return;
    }
    const stEl = $("srgbGlobalStatus");
    if (stEl) {
      stEl.className = "status-msg";
      stEl.textContent = "";
    }
    try {
      const res = await apiFetch("/api/v1/yoyi/suger-rgb/devices", { headers: authHeaders(false) });
      state.sugerRgbDevices = Array.isArray(res.devices) ? res.devices : [];
      state.sugerRgbMaxDevices = Number(res.maxDevices) || 16;
      state.sugerRgbTokenInfo = res.tokenInfo || null;
      state.sugerRgbLoaded = true;
      renderSugerRgbPanel();
      renderSettingsNav();
    } catch (err) {
      if (stEl) {
        stEl.className = "status-msg err";
        stEl.textContent = err.message;
      }
    }
  }

  async function generateAndCopySugerRgbLink(rotate = false) {
    if (!state.secretHash) {
      openAuthModal();
      return;
    }
    if (rotate && !confirm(t("srgb_rotate_confirm"))) return;
    const stEl = $("srgbLinkStatus");
    if (stEl) {
      stEl.className = "status-msg";
      stEl.textContent = "";
    }
    try {
      const res = await apiFetch("/api/v1/yoyi/suger-rgb/token", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(rotate ? { rotate: true } : {}),
      });
      state.sugerRgbTokenInfo = {
        subjectId: res.subjectId,
        name: res.name,
        roles: res.roles,
        token: res.token,
        connectUrl: res.connectUrl,
      };
      renderSugerRgbPanel();
      try {
        if (navigator.clipboard && res.connectUrl) {
          await navigator.clipboard.writeText(res.connectUrl);
        }
      } catch {}
      if (stEl) {
        stEl.className = "status-msg";
        stEl.textContent = rotate ? t("srgb_link_rotated") : t("srgb_link_copied");
      }
      if (rotate) {
        loadSugerRgbDevices();
      }
      loadSettingsData();
    } catch (err) {
      if (stEl) {
        stEl.className = "status-msg err";
        stEl.textContent = err.message;
      }
    }
  }

  function renderConnectGuide() {
    renderSourcePanel();
    renderSharePanels();
  }

  function fmtBytes(b) {
    if (!Number.isFinite(b) || b <= 0) return "0 B";
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KiB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MiB`;
  }

  function renderQuotaCard(q) {
    if (!q || !q.storage) return;
    state.quotaData = q;
    const fillCls = (pct) => (pct >= 80 ? "urgent" : pct >= 50 ? "warn" : "");
    const barW = (pct) => `${Math.min(100, Math.max(pct > 0 ? 1.5 : 0, pct))}%`;

    const maxPct = Math.max(
      Number(q.last24h.estimatedDailyRowsWrittenPct) || 0,
      Number(q.last24h.estimatedDailyRequestsPct) || 0,
      Number(q.storage.pctOfFreeLimit) || 0,
    );
    const verdictEl = $("quotaVerdict");
    if (verdictEl) {
      verdictEl.className = "st-verdict" + (maxPct >= 80 ? " urgent" : maxPct >= 50 ? " warn" : "");
      $("quotaVerdictTitle").textContent = maxPct >= 80
        ? t("quota_verdict_high")
        : maxPct >= 50
          ? t("quota_verdict_mid")
          : t("quota_verdict_ok");
      $("quotaVerdictSub").textContent = t("quota_verdict_sub", { pct: maxPct.toFixed(1) });
      $("quotaVerdictPill").textContent = `${q.storage.dbMib.toFixed(2)} MiB / 5 GB`;
    }
    const bQ = $("stBadgeQuota");
    if (bQ) {
      bQ.textContent = `${maxPct.toFixed(1)}%`;
      bQ.className = "st-badge" + (maxPct >= 50 ? " warn" : " ok");
    }

    const meters = [
      {
        title: t("quota_m_writes"),
        val: `${q.last24h.estimatedDailyRowsWritten.toLocaleString()} / 100k`,
        pct: q.last24h.estimatedDailyRowsWrittenPct,
        sub: t("quota_m_writes_sub", {
          pct: q.last24h.estimatedDailyRowsWrittenPct,
          entries: q.last24h.entries,
          treatments: q.last24h.treatments,
          ds: q.last24h.devicestatus,
        }),
      },
      {
        title: t("quota_m_reqs"),
        val: `${q.last24h.estimatedDailyRequests.toLocaleString()} / 100k`,
        pct: q.last24h.estimatedDailyRequestsPct,
        sub: t("quota_m_reqs_sub", {
          pct: q.last24h.estimatedDailyRequestsPct,
          reqs: q.liveWindow.requests,
          alarms: q.liveWindow.alarms,
        }),
      },
      {
        title: t("quota_m_storage"),
        val: `${q.storage.dbMib.toFixed(2)} MiB / 5 GB`,
        pct: q.storage.pctOfFreeLimit,
        sub: t("quota_m_storage_sub", {
          pct: q.storage.pctOfFreeLimit,
          annual: q.last24h.projectedAnnualStorageMib,
          avg: fmtBytes(q.storage.devicestatusAvgBytes),
        }),
      },
      {
        title: t("quota_m_window"),
        val: t("quota_m_window_val", {
          writes: q.liveWindow.rowsWritten.toLocaleString(),
          reads: q.liveWindow.rowsRead.toLocaleString(),
        }),
        pct: q.liveWindow.rowsWrittenPct,
        sub: t("quota_m_window_sub", {
          wpct: q.liveWindow.rowsWrittenPct,
          rpct: q.liveWindow.rowsReadPct,
          avgw: q.liveWindow.avgWritesPerRequest,
          avgr: q.liveWindow.avgReadsPerRequest,
        }),
      },
    ];
    $("quotaMeters").innerHTML = meters.map((m) => `
      <div class="quota-item">
        <div class="quota-head"><span>${escHtml(m.title)}</span><strong>${escHtml(m.val)}</strong></div>
        <div class="quota-track"><div class="quota-fill ${fillCls(m.pct)}" style="width:${barW(m.pct)}"></div></div>
        <div class="quota-sub">${escHtml(m.sub)}</div>
      </div>
    `).join("");

    const c = q.storage.counts;
    $("quotaMeta").textContent = t("quota_totals", {
      entries: c.entries.toLocaleString(),
      treatments: c.treatments.toLocaleString(),
      ds: c.devicestatus.toLocaleString(),
    });
    renderRetentionControls(q.maintenance && (q.maintenance.config || q.maintenance));
  }

  function renderRetentionEstimate(days) {
    const headEl = $("retCalcHeadline");
    const pctEl = $("retCalcPct");
    const fillEl = $("retCalcFill");
    const detailEl = $("retCalcDetail");
    if (!headEl || !pctEl || !fillEl || !detailEl) return;

    // Closed-loop (AAPS / Loop / Trio) realistic cadence: 288 devicestatus/day (every 5 min)
    // Use user's real observed avg bytes when already running a closed-loop (>= 2.5 KB/row),
    // otherwise use realistic 4.5 KB/row (JSON + SQLite index overhead).
    const observedAvg = state.quotaData && state.quotaData.storage && state.quotaData.storage.devicestatusAvgBytes;
    const perRowBytes = Number.isFinite(observedAvg) && observedAvg >= 2500 ? Math.round(observedAvg * 1.15) : 4608;
    const freeLimitBytes = 5 * 1024 * 1024 * 1024; // 5 GB
    const rowsPerDay = 288;

    if (days === 0) {
      const yearlyRows = rowsPerDay * 365;
      const yearlyBytes = yearlyRows * perRowBytes;
      const yearlyMib = yearlyBytes / (1024 * 1024);
      const yearlyPct = (yearlyBytes / freeLimitBytes) * 100;
      const yearsToFull = freeLimitBytes / yearlyBytes;
      headEl.textContent = t("ret_calc_never_head", {
        rows: yearlyRows.toLocaleString(),
        mb: yearlyMib.toFixed(0),
      });
      pctEl.textContent = t("ret_calc_never_pct", {
        pct: yearlyPct.toFixed(1),
      });
      fillEl.style.width = `${Math.min(100, Math.max(2, yearlyPct)).toFixed(1)}%`;
      detailEl.textContent = t("ret_calc_never_detail", {
        years: yearsToFull.toFixed(1),
      });
    } else {
      const totalRows = rowsPerDay * days;
      const totalBytes = totalRows * perRowBytes;
      const totalMib = totalBytes / (1024 * 1024);
      const pct = (totalBytes / freeLimitBytes) * 100;
      headEl.textContent = t("ret_calc_days_head", {
        days,
        rows: totalRows.toLocaleString(),
        mb: totalMib.toFixed(1),
      });
      pctEl.textContent = t("ret_calc_days_pct", {
        pct: pct < 0.1 ? "<0.1" : pct.toFixed(2),
      });
      fillEl.style.width = `${Math.min(100, Math.max(1.2, pct)).toFixed(1)}%`;
      detailEl.textContent = t("ret_calc_days_detail", { days });
    }
  }

  function applyRetentionSelection(days) {
    state.retentionDays = days;
    const group = $("retentionOptGroup");
    if (group) {
      const activeVal = String(days);
      group.querySelectorAll(".retention-opt[data-retention]").forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-retention") === activeVal);
      });
    }
    renderRetentionEstimate(days);
  }

  function renderRetentionControls(cfg) {
    const isOff = cfg && cfg.devicestatusAutoPrune === false;
    const days = isOff ? 0 : Number((cfg && cfg.devicestatusRetentionDays) || 90);
    applyRetentionSelection(days);
  }

  function formatVersionLabel(ver) {
    if (!ver) return "--";
    const clean = String(ver).trim();
    if (!clean) return "--";
    return clean.startsWith("v") ? clean : `v${clean}`;
  }

  function isNewerVersion(latest, current) {
    if (!latest || !current) return false;
    const a = String(latest).replace(/^v/i, "").trim();
    const b = String(current).replace(/^v/i, "").trim();
    if (!a || !b || a === b) return false;
    if (/^\d{8}$/.test(a) && /^\d{8}$/.test(b)) return Number(a) > Number(b);
    const pa = a.split(/[.-]/).map((x) => Number(x));
    const pb = b.split(/[.-]/).map((x) => Number(x));
    if (pa.every(Number.isFinite) && pb.every(Number.isFinite)) {
      const len = Math.max(pa.length, pb.length);
      for (let i = 0; i < len; i += 1) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff !== 0) return diff > 0;
      }
      return false;
    }
    return a !== b;
  }

  function renderVersionPanel() {
    const curEl = $("aboutCurrentVer");
    const latEl = $("aboutLatestVer");
    const stEl = $("aboutUpdateStatus");
    const btnEl = $("btnGoUpgrade");
    const badgeEl = $("stBadgeVersion");

    const verText = formatVersionLabel(state.appVersion);
    if (curEl) curEl.textContent = verText;
    if (state.appVersion) {
      document.querySelectorAll("[data-app-ver]").forEach((el) => {
        el.textContent = verText;
      });
    }
    if (latEl) {
      latEl.textContent = state.updateState === "checking"
        ? t("about_checking_short")
        : formatVersionLabel(state.latestVersion);
    }
    if (badgeEl) {
      if (state.updateState === "available" && state.latestVersion) {
        badgeEl.textContent = t("st_badge_update");
        badgeEl.className = "st-badge ok";
      } else {
        badgeEl.textContent = state.appVersion ? formatVersionLabel(state.appVersion) : "--";
        badgeEl.className = "st-badge";
      }
    }
    if (btnEl) {
      btnEl.href = `https://install.hiyoyi.com/upgrade/?from=${encodeURIComponent(location.host)}`;
      btnEl.className = state.updateState === "available" ? "btn btn-primary btn-sm" : "btn btn-sm";
    }
    if (stEl) {
      stEl.className = "status-msg about-status";
      if (state.updateState === "checking") {
        stEl.textContent = t("about_status_checking");
      } else if (state.updateState === "available") {
        stEl.textContent = t("about_status_avail", { ver: formatVersionLabel(state.latestVersion) });
      } else if (state.updateState === "latest") {
        stEl.textContent = t("about_status_latest");
      } else if (state.updateState === "error") {
        stEl.className = "status-msg about-status err";
        stEl.textContent = t("about_status_err");
      } else {
        stEl.textContent = "";
      }
    }
  }

  async function loadCurrentVersion() {
    if (state.appVersion) {
      renderVersionPanel();
      return;
    }
    try {
      const res = await fetch("/healthz", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data.version === "string" && data.version.trim()) {
          state.appVersion = data.version.trim();
        }
      }
    } catch {}
    renderVersionPanel();
  }

  async function loadVersionInfo(forceCheck = false) {
    await loadCurrentVersion();
    if (!forceCheck && state.latestVersion && (state.updateState === "latest" || state.updateState === "available")) {
      renderVersionPanel();
      return;
    }
    state.updateState = "checking";
    renderVersionPanel();
    try {
      const res = await fetch("https://install.hiyoyi.com/healthz", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const latest = data && typeof data.releaseVersion === "string" ? data.releaseVersion.trim() : "";
      if (!latest) throw new Error("empty releaseVersion");
      state.latestVersion = latest;
      state.updateState = isNewerVersion(latest, state.appVersion) ? "available" : "latest";
    } catch {
      state.updateState = "error";
    }
    renderVersionPanel();
  }

  async function loadQuotaReport() {
    if (!state.secretHash) return;
    try {
      const q = await apiFetch("/api/v2/system/quota", { headers: authHeaders(false) });
      renderQuotaCard(q);
    } catch {}
  }

  function renderChannels() {
    const el = $("channelList");
    if (!el) return;
    const list = (state.alertConfig && state.alertConfig.channels) || [];
    const hasChannels = list.length > 0;
    if ($("btnTestPush")) $("btnTestPush").classList.toggle("hidden", !hasChannels);
    if (!hasChannels && $("channelTestStatus")) $("channelTestStatus").textContent = "";
    if (!hasChannels) {
      el.innerHTML = `<div class="hint">${escHtml(t("ch_none"))}</div>`;
      renderSettingsNav();
      return;
    }
    el.innerHTML = list.map((ch, idx) => {
      return `<div class="list-item">
        <div class="list-item-main">
          <strong>${escHtml(ch.name)} <small>(${escHtml(ch.type)})</small></strong>
          <small>${escHtml(ch.url || ch.chatId || "")}</small>
        </div>
        <button class="btn btn-sm btn-danger rm-ch-btn" data-idx="${idx}" type="button">${escHtml(t("delete"))}</button>
      </div>`;
    }).join("");
    renderSettingsNav();
  }

  function readGlucoseInputOrDefault(id, defaultMgdl, minMgdl = 1) {
    const raw = ($(id) && $(id).value || "").trim();
    if (!raw) return defaultMgdl;
    const mg = inputToMgdl(raw);
    return Number.isFinite(mg) && mg >= minMgdl ? mg : defaultMgdl;
  }

  function readIntInputOrDefault(id, defaultVal, minVal = 1) {
    const raw = ($(id) && $(id).value || "").trim();
    if (!raw) return defaultVal;
    const n = Math.round(Number(raw));
    return Number.isFinite(n) && n >= minVal ? n : defaultVal;
  }

  async function saveAlertConfigNow(customOkMsg) {
    const st = $("alertCfgStatus");
    if (st) st.className = "status-msg";
    const enabled = $("cfgAlertEnabled") ? $("cfgAlertEnabled").checked : true;
    const rapidEnabled = $("cfgRapidEnabled") ? $("cfgRapidEnabled").checked : true;
    const staleEnabled = $("cfgStaleEnabled") ? $("cfgStaleEnabled").checked : true;
    state.alertConfig = await apiFetch("/api/v2/notifications/config", {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({
        enabled,
        rapidEnabled,
        staleEnabled,
        urgentLow: readGlucoseInputOrDefault("cfgUrgLow", DEFAULT_ALERT_MGDL.urgentLow, 20),
        low: readGlucoseInputOrDefault("cfgLow", DEFAULT_ALERT_MGDL.low, 30),
        high: readGlucoseInputOrDefault("cfgHigh", DEFAULT_ALERT_MGDL.high, 80),
        urgentHigh: readGlucoseInputOrDefault("cfgUrgHigh", DEFAULT_ALERT_MGDL.urgentHigh, 100),
        rapidDeltaMgdl: readGlucoseInputOrDefault("cfgRapidDelta", DEFAULT_ALERT_MGDL.rapidDeltaMgdl, 5),
        staleWarnMins: readIntInputOrDefault("cfgStaleMin", DEFAULT_ALERT_MGDL.staleWarnMins, 5),
        cooldownMins: readIntInputOrDefault("cfgCooldown", DEFAULT_ALERT_MGDL.cooldownMins, 1),
        channels: (state.alertConfig && state.alertConfig.channels) || [],
      }),
    });
    if (!enabled) {
      state.activeAlerts = [];
      renderAlertBanner();
    }
    syncAlertThresholdInputs();
    renderChannels();
    if (st) st.textContent = customOkMsg || t("saved");
  }

  async function loadSettingsData() {
    renderSourcePanel();
    renderChannelEditor();
    renderSharePanels();
    renderSugerRgbPanel();
    renderSettingsNav();
    applyRetentionSelection(state.retentionDays);
    loadCurrentVersion();
    loadQuotaReport();
    if (!state.secretHash) return;
    try {
      const [alertCfg, subjects, conn, srgb] = await Promise.all([
        apiFetch("/api/v2/notifications/config", { headers: authHeaders(false) }),
        apiFetch("/api/v2/authorization/subjects", { headers: authHeaders(false) }),
        apiFetch("/api/v2/connectors/config", { headers: authHeaders(false) }),
        apiFetch("/api/v1/yoyi/suger-rgb/devices", { headers: authHeaders(false) }).catch(() => null),
      ]);
      state.alertConfig = alertCfg;
      syncAlertThresholdInputs();
      renderChannels();

      state.subjects = Array.isArray(subjects) ? subjects : [];
      if (conn && conn.config) {
        state.connectorConfig = conn.config;
        state.connectorStatus = conn.status || {};
        const st = state.connectorStatus;
        if ($("connStatus")) {
          $("connStatus").textContent = st.lastError
            ? t("conn_last_err", { err: st.lastError })
            : st.lastSuccessAt
              ? t("conn_last_ok", { time: fmtTime(st.lastSuccessAt), total: st.totalImported || 0 })
              : "";
        }
      }
      if (srgb && Array.isArray(srgb.devices)) {
        state.sugerRgbDevices = srgb.devices;
        state.sugerRgbMaxDevices = Number(srgb.maxDevices) || 16;
        state.sugerRgbTokenInfo = srgb.tokenInfo || null;
        state.sugerRgbLoaded = true;
      }
      renderSourcePanel();
      renderSharePanels();
      renderSugerRgbPanel();
      renderSettingsNav();
    } catch {}
  }

  async function loadDashboard(retriedAfterClear = false) {
    try {
      const status = await apiFetch("/api/v1/status.json", { headers: authHeaders(false) });
      if (status.settings) {
        if (status.settings.customTitle) {
          const title = String(status.settings.customTitle).trim();
          $("siteTitle").textContent = title;
          document.title = title;
          const useCustomSvg = /^yoyi$/i.test(title);
          if ($("brandWordmarkSvg")) $("brandWordmarkSvg").classList.toggle("hidden", !useCustomSvg);
          $("siteTitle").classList.toggle("hidden", useCustomSvg);
        }
        if (status.settings.privacyMode === "private" || status.settings.privacyMode === "public") {
          state.privacyMode = status.settings.privacyMode;
        } else if (status.settings.authDefaultRoles === "denied") {
          state.privacyMode = "private";
        } else {
          state.privacyMode = "public";
        }
        if (status.settings.units && !localStorage.getItem("ls_units")) {
          const srvUnits = String(status.settings.units).toLowerCase().startsWith("mg") ? "mgdl" : "mmol";
          if (state.units !== srvUnits) {
            state.units = srvUnits;
            applyI18n();
          }
        }
        if (status.settings.thresholds) {
          state.thresholds = {
            low: status.settings.thresholds.bgLow || 55,
            targetBottom: status.settings.thresholds.bgTargetBottom || 80,
            targetTop: status.settings.thresholds.bgTargetTop || 180,
            high: status.settings.thresholds.bgHigh || 260,
          };
        }
      }
      renderSharePanels();
      const fetchHours = state.compare3d ? 72 : 48;
      const sinceMs = Date.now() - fetchHours * 3600_000;
      // Supports both 5-min (576/864) and 1-min CGMs (2880/4320) without truncation
      const maxSgvs = state.compare3d ? 4600 : 3100;
      const [props, sgvs, trs, notifs] = await Promise.all([
        apiFetch("/api/v2/properties", { headers: authHeaders(false) }),
        apiFetch(`/api/v1/entries/sgv.json?count=${maxSgvs}&find[date][$gte]=${sinceMs}`, { headers: authHeaders(false) }),
        apiFetch(`/api/v1/treatments.json?count=150&find[mills][$gte]=${Date.now() - 48 * 3600_000}`, { headers: authHeaders(false) }),
        apiFetch(`/api/v2/notifications`, { headers: authHeaders(false) }),
      ]);
      state.privateLocked = false;
      const gate = $("privateGateBanner");
      if (gate) gate.classList.add("hidden");
      state.properties = props;
      state.sgvs = Array.isArray(sgvs) ? sgvs : [];
      state.sgvsLoadedHours = fetchHours;
      state.treatments = Array.isArray(trs) ? trs : [];
      state.activeAlerts = (notifs && notifs.active) || [];
      renderAll();
    } catch (err) {
      const msg = String((err && err.message) || "");
      // Self-heal stale/mismatched cached API_SECRET instead of getting stuck with 401 & fake green lock
      if (!retriedAfterClear && state.secretHash && /invalid api-secret|401/i.test(msg)) {
        state.secretHash = "";
        state.secretPlain = "";
        localStorage.removeItem("ls_secret_sha1");
        sessionStorage.removeItem("ls_secret_session");
        applyI18n();
        connectWebSocket();
        return loadDashboard(true);
      }
      if (state.privacyMode === "private" || /401|403|unauth|denied|permission/i.test(msg)) {
        state.privateLocked = true;
        state.properties = {};
        state.sgvs = [];
        state.treatments = [];
        const gate = $("privateGateBanner");
        if (gate) gate.classList.remove("hidden");
        renderAll();
      } else {
        console.error("Dashboard load error:", err);
      }
    }
  }

  function setWsDot(cls) {
    const el = $("wsDot");
    if (el) el.setAttribute("class", `brand-dot ${cls}`);
  }

  async function connectWebSocket() {
    if (state.ws) {
      try { state.ws.close(); } catch {}
    }
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    let tokenForWs = state.viewToken;
    if (!tokenForWs && state.secretHash) {
      try {
        // Exchange JWT via header (never puts admin API_SECRET hash in URL logs!)
        const jwtRes = await apiFetch("/api/v2/authorization/request", {
          headers: { "api-secret": state.secretHash },
        });
        if (jwtRes && jwtRes.token) tokenForWs = jwtRes.token;
      } catch {}
    }
    const wsQ = tokenForWs ? `?token=${encodeURIComponent(tokenForWs)}` : "";
    const ws = new WebSocket(`${proto}//${location.host}/ws${wsQ}`);
    state.ws = ws;
    ws.onopen = () => {
      setWsDot("dot-ok");
      clearInterval(state.pingTimer);
      state.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send("ping");
      }, 25_000);
    };
    ws.onmessage = (ev) => {
      if (ev.data === "pong") return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "update") {
          if (msg.properties) state.properties = { ...state.properties, ...msg.properties };
          if (msg.collection === "entries" && Array.isArray(msg.items)) {
            const ids = new Set(msg.items.map((x) => x._id));
            const maxKeep = state.compare3d ? 4600 : 3100;
            state.sgvs = [...msg.items.filter((x) => x.type === "sgv"), ...state.sgvs.filter((x) => !ids.has(x._id))].slice(0, maxKeep);
          } else if (msg.collection === "treatments" && Array.isArray(msg.items)) {
            const ids = new Set(msg.items.map((x) => x._id));
            state.treatments = [...msg.items, ...state.treatments.filter((x) => !ids.has(x._id))].slice(0, 100);
          }
          renderAll();
        } else if (msg.type === "delete") {
          if (msg.properties) state.properties = { ...state.properties, ...msg.properties };
          if (msg.collection === "treatments" && Array.isArray(msg.ids)) {
            const delIds = new Set(msg.ids);
            state.treatments = state.treatments.filter((x) => !delIds.has(x._id) && !delIds.has(x.identifier));
          } else if (msg.collection === "entries" && Array.isArray(msg.ids)) {
            const delIds = new Set(msg.ids);
            state.sgvs = state.sgvs.filter((x) => !delIds.has(x._id) && !delIds.has(x.identifier));
          }
          renderAll();
        } else if (msg.type === "alert" && msg.alert) {
          state.activeAlerts = [msg.alert, ...state.activeAlerts.filter((a) => a.group !== msg.alert.group)];
          renderAlertBanner();
        } else if (msg.type === "alert_cleared") {
          state.activeAlerts = state.activeAlerts.filter((a) => a.group !== msg.group);
          renderAlertBanner();
        }
      } catch {}
    };
    ws.onclose = () => {
      setWsDot("dot-err");
      clearInterval(state.pingTimer);
      setTimeout(connectWebSocket, 5000);
    };
  }

  async function snoozeAll() {
    // Always hide banner & silence audio locally for 30m (works even when locked on desk iPad/phone!)
    state.localAlertHideUntil = Date.now() + 30 * 60_000;
    try { localStorage.setItem("ls_alert_hide_until", String(state.localAlertHideUntil)); } catch {}
    stopAlertAudio(true);
    renderAlertBanner();
    // If unlocked as admin, also sync server-side push snooze silently
    if (state.secretHash) {
      try {
        await apiFetch("/api/v2/notifications/ack", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ group: "all", minutes: 30 }),
        });
        state.activeAlerts = [];
        renderAlertBanner();
      } catch {}
    }
  }

  let toastTimer = null;
  let toastActionHandler = null;
  function showToast(msg, opts = {}) {
    const el = $("lsToast");
    const msgEl = $("lsToastMsg");
    const actBtn = $("lsToastAction");
    if (!el || !msgEl || !actBtn) return;
    if (toastTimer) clearTimeout(toastTimer);
    msgEl.textContent = msg;
    if (opts.actionText && typeof opts.onAction === "function") {
      actBtn.textContent = opts.actionText;
      actBtn.classList.remove("hidden");
      toastActionHandler = opts.onAction;
    } else {
      actBtn.classList.add("hidden");
      toastActionHandler = null;
    }
    el.classList.remove("hidden");
    toastTimer = setTimeout(() => {
      el.classList.add("hidden");
      toastActionHandler = null;
    }, opts.durationMs || 5500);
  }

  function disableAlertBannerOnThisDevice() {
    state.metrics.alerts = false;
    try { localStorage.setItem("ls_metrics_v1", JSON.stringify(state.metrics)); } catch {}
    stopAlertAudio(true);
    applyMetricsUI();
    renderAlertBanner();
    showToast(t("alert_muted_toast"), {
      actionText: t("undo"),
      durationMs: 6500,
      onAction: () => {
        state.metrics.alerts = true;
        state.localAlertHideUntil = 0;
        try {
          localStorage.setItem("ls_metrics_v1", JSON.stringify(state.metrics));
          localStorage.removeItem("ls_alert_hide_until");
        } catch {}
        applyMetricsUI();
        renderAlertBanner();
      },
    });
  }

  function openAuthModal() {
    $("authModalStatus").textContent = "";
    $("secretInput").value = "";
    $("authModal").classList.remove("hidden");
    $("secretInput").focus();
  }

  function syncHourButtons() {
    document.querySelectorAll(".range-btn").forEach((b) =>
      b.classList.toggle("active", Math.abs(Number(b.getAttribute("data-hours")) - state.hours) < 0.08),
    );
  }

  async function setLanguage(nextLang) {
    const code = resolveLocale(nextLang) || "en";
    state.lang = code;
    localStorage.setItem("ls_lang", code);
    await ensureLocaleLoaded(code);
    if (code !== "en" && !LOCALE_CACHE.en) {
      ensureLocaleLoaded("en").catch(() => {});
    }
    applyI18n();
    renderAll();
    renderVersionPanel();
    renderRetentionEstimate(state.retentionDays);
    if (state.activeTab === "reports") loadReports();
  }

  document.addEventListener("DOMContentLoaded", () => {
    // 0ms instant hydration from localStorage cache when available, then async fetch if cold
    const cachedHit = Boolean(loadCachedLocaleSync(state.lang));
    loadCachedLocaleSync("en");
    if (cachedHit) {
      applyI18n();
    }
    ensureLocaleLoaded(state.lang).then(() => {
      if (state.lang !== "en" && !LOCALE_CACHE.en) {
        ensureLocaleLoaded("en").catch(() => {});
      }
      applyI18n();
      renderHero();
      drawGlucoseChart();
    });
    syncHourButtons();
    loadDashboard();
    connectWebSocket();

    // Live desk clock update every 5s
    updateLiveClocks();
    setInterval(updateLiveClocks, 5_000);

    $("btnRefreshQuota").addEventListener("click", loadQuotaReport);
    $("btnRefreshSugerRgb")?.addEventListener("click", loadSugerRgbDevices);
    $("btnSrgbUnlock")?.addEventListener("click", openAuthModal);
    $("btnSrgbOneClickLink")?.addEventListener("click", () => generateAndCopySugerRgbLink(false));
    $("btnSrgbRotateLink")?.addEventListener("click", () => generateAndCopySugerRgbLink(true));

    $("st-pane-sugerrgb")?.addEventListener("click", async (e) => {
      const tzBtn = e.target.closest(".srgb-tz-local-btn");
      if (tzBtn) {
        const sel = tzBtn.closest(".srgb-tz-row")?.querySelector("select[name='tzOffsetMin']");
        if (sel) {
          const localOffset = -new Date().getTimezoneOffset();
          if (!Array.from(sel.options).some((o) => Number(o.value) === localOffset)) {
            const opt = document.createElement("option");
            opt.value = String(localOffset);
            opt.textContent = srgbFormatTz(localOffset);
            sel.appendChild(opt);
          }
          sel.value = String(localOffset);
        }
        return;
      }

      const delBtn = e.target.closest(".srgb-del-btn[data-device-id]");
      if (delBtn) {
        if (!state.secretHash) {
          openAuthModal();
          return;
        }
        const deviceId = delBtn.getAttribute("data-device-id") || "";
        const name = delBtn.getAttribute("data-device-name") || deviceId;
        if (!confirm(t("srgb_delete_confirm", { name }))) return;
        delBtn.disabled = true;
        try {
          await apiFetch(`/api/v1/yoyi/suger-rgb/devices/${encodeURIComponent(deviceId)}`, {
            method: "DELETE",
            headers: authHeaders(false),
          });
          state.sugerRgbDevices = (state.sugerRgbDevices || []).filter((d) => d.deviceId !== deviceId);
          renderSugerRgbPanel();
          renderSettingsNav();
          const gSt = $("srgbGlobalStatus");
          if (gSt) {
            gSt.className = "status-msg";
            gSt.textContent = t("srgb_deleted_ok");
          }
        } catch (err) {
          delBtn.disabled = false;
          const gSt = $("srgbGlobalStatus");
          if (gSt) {
            gSt.className = "status-msg err";
            gSt.textContent = err.message;
          }
        }
      }
    });

    $("st-pane-sugerrgb")?.addEventListener("change", (e) => {
      const dndToggle = e.target.closest(".srgb-dnd-toggle");
      if (dndToggle) {
        const body = dndToggle.closest(".srgb-section")?.querySelector(".srgb-dnd-body");
        if (body) body.classList.toggle("hidden", !dndToggle.checked);
        return;
      }
      const nightToggle = e.target.closest(".srgb-night-toggle");
      if (nightToggle) {
        const body = nightToggle.closest(".srgb-dnd-body")?.querySelector(".srgb-night-body");
        if (body) body.classList.toggle("hidden", !nightToggle.checked);
      }
    });

    $("st-pane-sugerrgb")?.addEventListener("submit", async (e) => {
      const form = e.target.closest(".srgb-form");
      if (!form) return;
      e.preventDefault();
      if (!state.secretHash) {
        openAuthModal();
        return;
      }
      const deviceId = form.getAttribute("data-device-id") || "";
      const stEl = form.querySelector(".srgb-card-status");
      const saveBtn = form.querySelector("button[type='submit']");
      const nameVal = (form.querySelector("input[name='name']")?.value || "").trim();
      const browserTz = Math.max(-720, Math.min(840, -new Date().getTimezoneOffset()));

      const config = {
        displayStyle: Number(form.querySelector("select[name='displayStyle']")?.value || 2),
        unitMode: Number(form.querySelector("select[name='unitMode']")?.value || 0),
        sceneEnabled: Boolean(form.querySelector("input[name='sceneEnabled']")?.checked),
        dayAlertOnly: true,
        daySnoozeMin: Number(form.querySelector("select[name='daySnoozeMin']")?.value || 15),
        nightEnabled: Boolean(form.querySelector("input[name='nightEnabled']")?.checked),
        nightStartMin: srgbTimeToMins(form.querySelector("input[name='nightStartTime']")?.value, 1350),
        nightEndMin: srgbTimeToMins(form.querySelector("input[name='nightEndTime']")?.value, 450),
        nightBehavior: 1,
        nightSnoozeMin: Number(form.querySelector("select[name='nightSnoozeMin']")?.value || 30),
        tzOffsetMin: Number(form.querySelector("select[name='tzOffsetMin']")?.value ?? browserTz),
      };

      if (saveBtn) saveBtn.disabled = true;
      if (stEl) {
        stEl.className = "status-msg srgb-card-status";
        stEl.textContent = "";
      }
      try {
        const res = await apiFetch(`/api/v1/yoyi/suger-rgb/devices/${encodeURIComponent(deviceId)}`, {
          method: "PUT",
          headers: authHeaders(),
          body: JSON.stringify({ name: nameVal, config }),
        });
        if (res.device) {
          state.sugerRgbDevices = (state.sugerRgbDevices || []).map((d) =>
            d.deviceId === deviceId ? res.device : d,
          );
          renderSugerRgbPanel();
          renderSettingsNav();
          const freshCard = document.querySelector(`.srgb-card[data-device-id="${deviceId}"] .srgb-card-status`);
          if (freshCard) {
            freshCard.className = "status-msg srgb-card-status";
            if (!res.configChanged) {
              freshCard.textContent = t("srgb_saved_name");
            } else if (res.pushed) {
              freshCard.textContent = t("srgb_saved_pushed", { rev: res.device.rev });
            } else {
              freshCard.textContent = t("srgb_saved_pending", { rev: res.device.rev });
            }
          }
        }
      } catch (err) {
        if (stEl) {
          stEl.className = "status-msg err srgb-card-status";
          stEl.textContent = err.message;
        }
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    });

    $("btnCheckUpdate")?.addEventListener("click", () => loadVersionInfo(true));
    $("retentionOptGroup")?.addEventListener("click", async (e) => {
      const btn = e.target.closest(".retention-opt[data-retention]");
      if (!btn) return;
      const days = Number(btn.getAttribute("data-retention"));
      if (!Number.isFinite(days) || days < 0) return;
      if (days === state.retentionDays && state.secretHash) return;
      if (!state.secretHash) {
        applyRetentionSelection(days);
        openAuthModal();
        return;
      }
      const prevDays = state.retentionDays;
      // 0ms optimistic UI feedback: instant active state + live storage estimator
      applyRetentionSelection(days);
      const seq = ++state.retentionReqSeq;
      const stEl = $("retentionStatusMsg");
      if (stEl) {
        stEl.className = "status-msg";
        stEl.textContent = days === 0 ? t("quota_ret_saved_never") : t("quota_ret_saved_days", { days });
      }
      try {
        const body = days === 0
          ? { devicestatusAutoPrune: false }
          : { devicestatusAutoPrune: true, devicestatusRetentionDays: days };
        const res = await apiFetch("/api/v2/system/maintenance", {
          method: "PUT",
          headers: authHeaders(),
          body: JSON.stringify(body),
        });
        if (seq !== state.retentionReqSeq) return;
        const confirmed = res && (res.config || res);
        if (confirmed) renderRetentionControls(confirmed);
        setTimeout(() => {
          if (seq === state.retentionReqSeq && stEl) stEl.textContent = "";
        }, 2400);
      } catch (err) {
        if (seq !== state.retentionReqSeq) return;
        applyRetentionSelection(prevDays);
        if (stEl) {
          stEl.className = "status-msg err";
          stEl.textContent = err.message;
        }
      }
    });
    $("btnAckAlert").addEventListener("click", snoozeAll);
    $("btnMuteBannerForever")?.addEventListener("click", disableAlertBannerOnThisDevice);
    $("cfgLocalBanner")?.addEventListener("change", (e) => {
      const checked = Boolean(e.target.checked);
      state.metrics.alerts = checked;
      try {
        localStorage.setItem("ls_metrics_v1", JSON.stringify(state.metrics));
        if (checked) {
          state.localAlertHideUntil = 0;
          localStorage.removeItem("ls_alert_hide_until");
        }
      } catch {}
      applyMetricsUI();
      renderAlertBanner();
    });
    $("cfgAlertEnabled")?.addEventListener("change", async (e) => {
      const nextEnabled = Boolean(e.target.checked);
      syncAlertTogglePanels();
      state.alertConfig = { ...(state.alertConfig || { ...DEFAULT_ALERT_MGDL, channels: [] }), enabled: nextEnabled };
      if (!nextEnabled) {
        state.activeAlerts = [];
        stopAlertAudio(true);
        renderAlertBanner();
      }
      renderSettingsNav();
      if (!state.secretHash) return;
      const reqSeq = ++state.alertMasterReqSeq;
      const mst = $("alertMasterStatus");
      if (mst) {
        mst.className = "status-msg";
        mst.textContent = "";
      }
      try {
        const updated = await apiFetch("/api/v2/notifications/config", {
          method: "PUT",
          headers: authHeaders(),
          body: JSON.stringify({ enabled: nextEnabled }),
        });
        if (reqSeq !== state.alertMasterReqSeq) return;
        state.alertConfig = updated;
        renderSettingsNav();
        if (mst) mst.textContent = t("saved");
      } catch (err) {
        if (reqSeq !== state.alertMasterReqSeq) return;
        if ($("cfgAlertEnabled")) $("cfgAlertEnabled").checked = !nextEnabled;
        state.alertConfig = { ...(state.alertConfig || { ...DEFAULT_ALERT_MGDL, channels: [] }), enabled: !nextEnabled };
        syncAlertTogglePanels();
        renderSettingsNav();
        if (mst) {
          mst.className = "status-msg err";
          mst.textContent = err.message;
        }
      }
    });
    $("cfgRapidEnabled")?.addEventListener("change", (e) => {
      const on = Boolean(e.target.checked);
      if (on && $("cfgRapidDelta") && !$("cfgRapidDelta").value.trim()) {
        $("cfgRapidDelta").value = String(mgdlToInput(DEFAULT_ALERT_MGDL.rapidDeltaMgdl));
      }
      syncAlertTogglePanels();
    });
    $("cfgStaleEnabled")?.addEventListener("change", (e) => {
      const on = Boolean(e.target.checked);
      if (on && $("cfgStaleMin") && !$("cfgStaleMin").value.trim()) {
        $("cfgStaleMin").value = String(DEFAULT_ALERT_MGDL.staleWarnMins);
      }
      syncAlertTogglePanels();
    });
    $("cfgLocalSound")?.addEventListener("change", (e) => {
      const on = Boolean(e.target.checked);
      state.alertSound = { ...(state.alertSound || { preset: "medical" }), enabled: on };
      saveAlertSoundPref(state.alertSound);
      renderSoundPickerUI();
      if (on) {
        playAlertSound(1);
      } else {
        stopAlertAudio(true);
      }
    });
    $("soundPresetGroup")?.addEventListener("click", (e) => {
      const chip = e.target.closest(".st-sound-chip[data-sound-preset]");
      if (!chip) return;
      const preset = chip.getAttribute("data-sound-preset") || "medical";
      state.alertSound = { ...(state.alertSound || { enabled: true }), preset };
      saveAlertSoundPref(state.alertSound);
      renderSoundPickerUI();
      playAlertSound(1, preset);
    });
    $("btnTestSoundWarn")?.addEventListener("click", () => {
      playAlertSound(1);
    });
    $("btnTestSoundUrgent")?.addEventListener("click", () => {
      playAlertSound(2);
    });
    const resumeSuspendedAudio = () => {
      if (alertAudioCtx && alertAudioCtx.state === "suspended" && state.alertSound?.enabled) {
        try { alertAudioCtx.resume(); } catch {}
      }
    };
    window.addEventListener("pointerdown", resumeSuspendedAudio, { passive: true });
    window.addEventListener("keydown", resumeSuspendedAudio, { passive: true });
    $("lsToastAction")?.addEventListener("click", () => {
      const fn = toastActionHandler;
      if (toastTimer) clearTimeout(toastTimer);
      $("lsToast")?.classList.add("hidden");
      toastActionHandler = null;
      if (fn) fn();
    });

    // Settings center navigation (Desktop Left Dir + Mobile iOS Drill)
    $("btnStUnlock").addEventListener("click", openAuthModal);
    $("btnStMobileBack").addEventListener("click", () => {
      state.settingsMobileDrill = false;
      renderSettingsNav();
    });
    document.querySelectorAll(".st-nav-item[data-st-sec]").forEach((btn) => {
      btn.addEventListener("click", () => openSettingsSection(btn.getAttribute("data-st-sec"), true));
    });
    $("stSourcePicker").addEventListener("click", (e) => {
      const card = e.target.closest(".st-app-card[data-src]");
      if (!card) return;
      state.selectedSource = card.getAttribute("data-src") || "xdrip";
      renderSourcePanel();
    });
    $("stChannelChips").addEventListener("click", (e) => {
      const chip = e.target.closest(".st-ch-chip[data-ch]");
      if (!chip) return;
      state.selectedChannelType = chip.getAttribute("data-ch") || "bark";
      renderChannelEditor();
    });

    // Toolbar controls
    const setUnits = (nextUnit) => {
      const normalized = nextUnit === "mgdl" ? "mgdl" : "mmol";
      if (state.units === normalized) return;
      state.units = normalized;
      localStorage.setItem("ls_units", state.units);
      applyI18n();
      renderAll();
    };
    $("btnUnit").addEventListener("click", () => {
      setUnits(state.units === "mmol" ? "mgdl" : "mmol");
    });
    $("reportUnitGroup")?.addEventListener("click", (e) => {
      const btn = e.target.closest(".report-unit-btn");
      if (!btn) return;
      setUnits(btn.getAttribute("data-unit"));
    });
    $("selLang")?.addEventListener("change", (e) => {
      setLanguage(e.target.value);
    });
    // Display & Appearance popover (Metric toggles + Neutral themes + Unit/Lang/Skin)
    const themeMenu = $("themeMenu");
    const closeThemeMenu = () => {
      if (themeMenu) themeMenu.classList.add("hidden");
      $("btnTheme").setAttribute("aria-expanded", "false");
    };
    const toggleThemeMenu = (e) => {
      if (e) e.stopPropagation();
      const willOpen = themeMenu.classList.contains("hidden");
      themeMenu.classList.toggle("hidden", !willOpen);
      $("btnTheme").setAttribute("aria-expanded", String(willOpen));
    };
    $("btnTheme").addEventListener("click", toggleThemeMenu);
    $("metricToggles")?.addEventListener("change", (e) => {
      const cb = e.target.closest("input[data-metric]");
      if (!cb) return;
      const key = cb.getAttribute("data-metric");
      if (!key) return;
      state.metrics[key] = cb.checked;
      localStorage.setItem("ls_metrics_v1", JSON.stringify(state.metrics));
      if (key === "alerts" && cb.checked) {
        state.localAlertHideUntil = 0;
        try { localStorage.removeItem("ls_alert_hide_until"); } catch {}
      }
      renderHero();
      if (key === "events") drawGlucoseChart();
    });
    themeMenu.addEventListener("click", (e) => {
      const opt = e.target.closest(".theme-opt[data-theme-pick]");
      if (!opt) return;
      state.theme = normalizeTheme(opt.getAttribute("data-theme-pick"));
      localStorage.setItem("ls_theme", state.theme);
      applyThemeUI();
      drawGlucoseChart();
    });
    document.addEventListener("click", (e) => {
      if (!$("themePicker").contains(e.target)) closeThemeMenu();
    });
    $("btnAuth").addEventListener("click", openAuthModal);
    $("btnPrivateUnlock")?.addEventListener("click", openAuthModal);

    // Site Privacy Mode toggle (Public Read-Only <-> Private)
    $("privacyModeGroup")?.addEventListener("click", async (e) => {
      const btn = e.target.closest(".privacy-opt[data-privacy]");
      if (!btn) return;
      const nextMode = btn.getAttribute("data-privacy");
      if (!nextMode || nextMode === state.privacyMode) return;
      if (!state.secretHash) {
        openAuthModal();
        return;
      }
      const stEl = $("privacyStatusMsg");
      try {
        const res = await apiFetch("/api/v2/system/privacy", {
          method: "PUT",
          headers: authHeaders(),
          body: JSON.stringify({ mode: nextMode }),
        });
        state.privacyMode = res.mode === "private" ? "private" : "public";
        renderSharePanels();
        renderSettingsNav();
        if (stEl) {
          stEl.className = "status-msg";
          stEl.textContent = state.privacyMode === "private"
            ? t("privacy_switched_private")
            : t("privacy_switched_public");
          setTimeout(() => { if (stEl) stEl.textContent = ""; }, 2500);
        }
      } catch (err) {
        if (stEl) {
          stEl.className = "status-msg err";
          stEl.textContent = err.message;
        }
      }
    });

    $("brandHomeLink")?.addEventListener("click", (e) => {
      e.preventDefault();
      state.settingsMobileDrill = false;
      openTab("dashboard");
      if (state.panOffsetMs) {
        state.panOffsetMs = 0;
        drawGlucoseChart();
      }
      try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch {}
    });

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.getAttribute("data-tab");
        if (tab === "settings") state.settingsMobileDrill = false;
        openTab(tab);
      });
    });

    $("rangeGroup").addEventListener("click", (e) => {
      const btn = e.target.closest(".range-btn");
      if (!btn) return;
      const newHours = Number(btn.getAttribute("data-hours")) || 3;
      const oldHours = state.hours;
      // Preserve viewport center when inspecting history; keep anchored to now when live
      if ((state.panOffsetMs || 0) >= 60_000) {
        const oldCenterPan = state.panOffsetMs + (oldHours * 3600_000) / 2;
        state.panOffsetMs = oldCenterPan - (newHours * 3600_000) / 2;
      }
      state.hours = newHours;
      clampPanOffset(state.hours);
      syncHourButtons();
      drawGlucoseChart();
    });
    $("btnJumpNow")?.addEventListener("click", () => {
      state.panOffsetMs = 0;
      drawGlucoseChart();
    });
    $("btnCompare3d")?.addEventListener("click", async () => {
      state.compare3d = !state.compare3d;
      localStorage.setItem("ls_compare_3d", state.compare3d ? "1" : "0");
      if (state.compare3d && state.sgvsLoadedHours < 72 && !state.privateLocked) {
        try {
          const since72 = Date.now() - 72 * 3600_000;
          const sgvs72 = await apiFetch(`/api/v1/entries/sgv.json?count=4600&find[date][$gte]=${since72}`, {
            headers: authHeaders(false),
          });
          if (Array.isArray(sgvs72) && sgvs72.length) {
            state.sgvs = sgvs72;
            state.sgvsLoadedHours = 72;
          }
        } catch {}
      }
      drawGlucoseChart();
    });

    // Interactive horizontal drag-to-pan (48h) + wheel zoom + unified crosshair tooltip on bgChart
    (() => {
      const canvas = $("bgChart");
      const wrap = canvas && canvas.parentElement;
      const tip = $("chartTooltip");
      if (!canvas || !wrap || !tip) return;
      let dragging = false;
      let moved = false;
      let startX = 0;
      let startPan = 0;

      const updateHover = (clientX) => {
        const rect = canvas.getBoundingClientRect();
        const mx = clientX - rect.left;
        let nearest = null;
        let bestDx = 28;
        for (const p of state.chartPoints) {
          const dx = Math.abs(p.x - mx);
          if (dx < bestDx) {
            bestDx = dx;
            nearest = p;
          }
        }
        if (!nearest) {
          if (state.hoverMs !== null) {
            state.hoverMs = null;
            drawGlucoseChart();
          }
          tip.classList.add("hidden");
          return;
        }
        state.hoverMs = nearest.entry.date;
        drawGlucoseChart();
        const nearTrs = state.treatments
          .filter((tr) => Math.abs(tr.mills - nearest.entry.date) <= 10 * 60_000)
          .map(formatTrSummary)
          .filter(Boolean)
          .slice(0, 2);
        const bgTxt = `${fmtBg(nearest.entry.sgv)} ${state.units === "mmol" ? "mmol/L" : "mg/dL"} · ${fmtTime(nearest.entry.date)}`;
        let line1 = nearTrs.length ? `${bgTxt}  (${nearTrs.join(", ")})` : bgTxt;
        if (state.compare3d) {
          const findNearDay = (daysBack) => {
            const target = nearest.entry.date - daysBack * 24 * 3600_000;
            let best = null;
            let bestDiff = 10 * 60_000;
            for (const s of state.sgvs) {
              if (typeof s.sgv !== "number") continue;
              const d = Math.abs(s.date - target);
              if (d < bestDiff) { bestDiff = d; best = s; }
            }
            return best ? fmtBg(best.sgv) : null;
          };
          const d1 = findNearDay(1);
          const d2 = findNearDay(2);
          const parts = [];
          if (d1) parts.push(`${t("cmp_d1")} ${d1}`);
          if (d2) parts.push(`${t("cmp_d2")} ${d2}`);
          if (parts.length) line1 += `  |  ${parts.join(" · ")}`;
        }
        tip.textContent = line1;
        tip.classList.remove("hidden");
        const tipW = tip.offsetWidth || 160;
        tip.style.left = `${Math.min(rect.width - tipW - 8, Math.max(8, nearest.x - tipW / 2))}px`;
        tip.style.top = `${Math.max(6, nearest.y - 38)}px`;
      };

      canvas.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 && ev.pointerType === "mouse") return;
        dragging = true;
        moved = false;
        startX = ev.clientX;
        startPan = state.panOffsetMs;
        canvas.setPointerCapture(ev.pointerId);
      });
      canvas.addEventListener("pointermove", (ev) => {
        if (dragging) {
          const dx = ev.clientX - startX;
          if (!moved && Math.abs(dx) > 5) {
            moved = true;
            wrap.classList.add("panning");
            state.hoverMs = null;
            tip.classList.add("hidden");
          }
          if (moved) {
            const plotW = Math.max(120, canvas.getBoundingClientRect().width - 50);
            const msPerPx = (state.hours * 3600_000) / plotW;
            state.panOffsetMs = startPan + dx * msPerPx;
            clampPanOffset(state.hours);
            drawGlucoseChart();
          }
          return;
        }
        if (ev.pointerType === "mouse") updateHover(ev.clientX);
      });
      const endDrag = (ev) => {
        if (!dragging) return;
        const wasMoved = moved;
        dragging = false;
        moved = false;
        wrap.classList.remove("panning");
        try { canvas.releasePointerCapture(ev.pointerId); } catch {}
        if (!wasMoved) updateHover(ev.clientX);
      };
      canvas.addEventListener("pointerup", endDrag);
      canvas.addEventListener("pointercancel", endDrag);
      canvas.addEventListener("pointerleave", () => {
        if (dragging) return;
        if (state.hoverMs !== null) {
          state.hoverMs = null;
          drawGlucoseChart();
        }
        tip.classList.add("hidden");
      });
      canvas.addEventListener("wheel", (ev) => {
        const rect = canvas.getBoundingClientRect();
        const v = state.chartView || {
          minT: Date.now() - (state.panOffsetMs || 0) - state.hours * 3600_000,
          maxT: Date.now() - (state.panOffsetMs || 0),
          maxPredSteps: 0,
          padL: 10,
          padR: 40,
          plotW: Math.max(120, rect.width - 50),
          now: Date.now(),
        };
        if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) {
          ev.preventDefault();
          const msPerPx = (v.maxT - v.minT) / Math.max(1, v.plotW);
          state.panOffsetMs -= ev.deltaX * msPerPx;
          clampPanOffset(state.hours);
          drawGlucoseChart();
          updateHover(ev.clientX);
          return;
        }
        ev.preventDefault();
        // Pointer-anchored continuous zoom (keeps timestamp under mouse cursor fixed in place)
        const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left - v.padL) / Math.max(1, v.plotW)));
        const anchorMs = v.minT + frac * (v.maxT - v.minT);
        const rawDy = ev.deltaMode === 1 ? ev.deltaY * 24 : ev.deltaMode === 2 ? ev.deltaY * 120 : ev.deltaY;
        const clampedDy = Math.max(-180, Math.min(180, rawDy));
        const factor = Math.exp(clampedDy * 0.0025);
        const newHours = Math.max(1, Math.min(48, state.hours * factor));
        const newSpanMs = newHours * 3600_000;
        const now = Date.now();

        let nextPan = now - (anchorMs + (1 - frac) * newSpanMs);
        const nextFutureMs = v.maxPredSteps > 1 && newHours <= 12
          ? Math.min(60, (v.maxPredSteps - 1) * 5) * 60_000
          : 0;
        if (nextPan < 60_000 && nextFutureMs > 0) {
          const panLive = now - (anchorMs - frac * (newSpanMs + nextFutureMs) + newSpanMs);
          if (panLive < 60_000) nextPan = panLive;
        }

        state.hours = newHours;
        state.panOffsetMs = nextPan;
        clampPanOffset(state.hours);
        syncHourButtons();
        drawGlucoseChart();
        updateHover(ev.clientX);
      }, { passive: false });

      // Interactive 48h bottom scrub rail (click or drag anywhere to jump/pan across 48h)
      const brush = $("bgBrush");
      if (brush) {
        let bDrag = false;
        const scrubTo = (clientX) => {
          const r = brush.getBoundingClientRect();
          if (!r.width) return;
          const frac = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
          const span48 = 48 * 3600_000;
          const now = Date.now();
          const targetCenter = now - span48 + frac * span48;
          const halfView = (state.hours * 3600_000) / 2;
          state.panOffsetMs = now - (targetCenter + halfView);
          clampPanOffset(state.hours);
          drawGlucoseChart();
        };
        brush.addEventListener("pointerdown", (ev) => {
          if (ev.button !== 0 && ev.pointerType === "mouse") return;
          bDrag = true;
          brush.setPointerCapture(ev.pointerId);
          scrubTo(ev.clientX);
        });
        brush.addEventListener("pointermove", (ev) => {
          if (bDrag) scrubTo(ev.clientX);
        });
        const stopBrush = (ev) => {
          if (!bDrag) return;
          bDrag = false;
          try { brush.releasePointerCapture(ev.pointerId); } catch {}
        };
        brush.addEventListener("pointerup", stopBrush);
        brush.addEventListener("pointercancel", stopBrush);
      }
    })();

    const fmtLocalDateInput = (ms) => {
      const d = new Date(ms);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    };

    const syncExportDatesFromDays = (days) => {
      const now = Date.now();
      const startEl = $("exportStartDate");
      const endEl = $("exportEndDate");
      if (endEl) endEl.value = fmtLocalDateInput(now);
      if (startEl) startEl.value = fmtLocalDateInput(now - Math.max(1, days - 1) * 86_400_000);
    };

    const EXPORT_WARN_DAYS = 180;
    const EXPORT_MAX_DAYS = 366;
    const EXPORT_ENTRY_BATCH = 3000;
    const EXPORT_ENTRY_MAX_PAGES = 180; // up to 540,000 rows (covers 1-min CGM for 366 days)
    const EXPORT_TR_BATCH = 2000;
    const EXPORT_TR_MAX_PAGES = 50; // up to 100,000 treatment rows

    const resolveExportRange = () => {
      const startVal = $("exportStartDate")?.value;
      const endVal = $("exportEndDate")?.value;
      if (!startVal || !endVal) {
        const endMs = Date.now();
        const startMs = endMs - state.reportDays * 86_400_000;
        return {
          startMs,
          endMs,
          startVal: fmtLocalDateInput(startMs),
          endVal: fmtLocalDateInput(endMs),
          tag: `${state.reportDays}d`,
          days: state.reportDays,
        };
      }
      const startDate = new Date(`${startVal}T00:00:00`);
      const endDate = new Date(`${endVal}T23:59:59.999`);
      const startMs = startDate.getTime();
      const endMs = endDate.getTime();
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
        throw new Error(t("export_err_range"));
      }
      const days = Math.max(1, Math.round((endMs - startMs) / 86_400_000));
      if (days > EXPORT_MAX_DAYS) {
        throw new Error(t("export_err_max_year", { max: EXPORT_MAX_DAYS }));
      }
      return { startMs, endMs, startVal, endVal, tag: `${startVal}_to_${endVal}`, days };
    };

    syncExportDatesFromDays(state.reportDays);

    $("reportDaysGroup").addEventListener("click", (e) => {
      const btn = e.target.closest(".report-days-btn");
      if (!btn) return;
      state.reportDays = Number(btn.getAttribute("data-days")) || 14;
      document.querySelectorAll(".report-days-btn").forEach((b) => b.classList.toggle("active", b === btn));
      syncExportDatesFromDays(state.reportDays);
      loadReports();
    });

    const csvCell = (v) => {
      if (v === undefined || v === null) return "";
      let s = String(v);
      if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const triggerDownload = (parts, filename, mime) => {
      const blob = new Blob(Array.isArray(parts) ? parts : [parts], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        a.remove();
      }, 1500);
    };

    const fmtInt = (n) => {
      try {
        return new Intl.NumberFormat(state.lang || "en").format(Math.round(Number(n) || 0));
      } catch {
        return String(Math.round(Number(n) || 0));
      }
    };

    const fmtPct = (v) => {
      const n = Number(v) || 0;
      if (n > 0 && n < 0.01) return "<0.01";
      return n < 1 ? n.toFixed(2) : n.toFixed(1);
    };

    const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

    const fetchEntriesPaginated = async (sinceMs, untilMs, onProgress) => {
      const all = [];
      const seen = new Set();
      let cursorBefore = Math.min(untilMs, Date.now()) + 1;
      for (let page = 1; page <= EXPORT_ENTRY_MAX_PAGES; page += 1) {
        const batch = await apiFetch(
          `/api/v1/entries/sgv.json?count=${EXPORT_ENTRY_BATCH}&find[date][$gte]=${sinceMs}&find[date][$lt]=${cursorBefore}`,
          { headers: authHeaders(false) },
        );
        if (!Array.isArray(batch) || batch.length === 0) break;
        for (const item of batch) {
          const key = item._id || `${item.date}:${item.sgv ?? ""}`;
          if (!seen.has(key)) {
            seen.add(key);
            all.push(item);
          }
        }
        onProgress?.(page, all.length);
        if (batch.length < EXPORT_ENTRY_BATCH) break;
        const oldest = Number(batch[batch.length - 1]?.date);
        if (!Number.isFinite(oldest) || oldest >= cursorBefore) break;
        cursorBefore = oldest;
        await sleepMs(25);
      }
      return all;
    };

    const fetchTreatmentsPaginated = async (sinceMs, untilMs, onProgress, baseBatches = 0, baseCount = 0) => {
      const all = [];
      const seen = new Set();
      let cursorMax = Math.min(untilMs, Date.now());
      for (let page = 1; page <= EXPORT_TR_MAX_PAGES; page += 1) {
        const batch = await apiFetch(
          `/api/v1/treatments.json?count=${EXPORT_TR_BATCH}&find[mills][$gte]=${sinceMs}&find[mills][$lte]=${cursorMax}`,
          { headers: authHeaders(false) },
        );
        if (!Array.isArray(batch) || batch.length === 0) break;
        let added = 0;
        let oldest = Infinity;
        for (const item of batch) {
          const key = item._id || `${item.mills ?? item.created_at ?? ""}:${item.eventType ?? ""}:${item.insulin ?? ""}:${item.carbs ?? ""}`;
          if (!seen.has(key)) {
            seen.add(key);
            all.push(item);
            added += 1;
          }
          const ms = Number(item.mills ?? Date.parse(item.created_at || ""));
          if (Number.isFinite(ms) && ms < oldest) oldest = ms;
        }
        onProgress?.(baseBatches + page, baseCount + all.length);
        if (batch.length < EXPORT_TR_BATCH) break;
        if (!Number.isFinite(oldest)) break;
        cursorMax = (oldest < cursorMax && added > 0) ? oldest : oldest - 1;
        if (cursorMax < sinceMs) break;
        await sleepMs(25);
      }
      return all;
    };

    const setExportBusy = (busy, msg = "", isErr = false) => {
      for (const id of ["btnExportPdf", "btnExportCsv", "btnExportJson"]) {
        const b = $(id);
        if (b) b.disabled = busy;
      }
      const st = $("reportExportStatus");
      if (st) {
        st.className = isErr ? "status-msg export-status err" : "status-msg export-status";
        st.textContent = msg;
      }
    };

    const pctile = (sorted, p) => {
      if (!sorted.length) return 0;
      const idx = (sorted.length - 1) * p;
      const lo = Math.floor(idx);
      const hi = Math.ceil(idx);
      return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
    };

    const computeLocalAttdReport = (entries, treatments, fromMs, toMs, tzOffsetMin) => {
      const round1 = (n) => Math.round(n * 10) / 10;
      const round2 = (n) => Math.round(n * 100) / 100;
      const tzMs = tzOffsetMin * 60_000;
      const spanDays = Math.max(1, Math.round((toMs - fromMs) / 86_400_000));
      const th = { veryLow: 54, low: 70, high: 180, veryHigh: 250 };
      const sgvs = [];
      let sum = 0;
      let vLow = 0; let low = 0; let inR = 0; let high = 0; let vHigh = 0;
      const buckets5m = new Set();
      const hourly = Array.from({ length: 24 }, () => []);
      const dayMap = new Map();

      const getDay = (dateKey) => {
        let d = dayMap.get(dateKey);
        if (!d) {
          d = { date: dateKey, count: 0, sum: 0, inR: 0, low: 0, high: 0, carbs: 0, ins: 0 };
          dayMap.set(dateKey, d);
        }
        return d;
      };

      for (const e of entries) {
        const v = Number(e.sgv);
        const ms = Number(e.date);
        if (!Number.isFinite(v) || v <= 0 || !Number.isFinite(ms)) continue;
        sgvs.push(v);
        sum += v;
        if (v < th.veryLow) vLow += 1;
        else if (v < th.low) low += 1;
        else if (v <= th.high) inR += 1;
        else if (v <= th.veryHigh) high += 1;
        else vHigh += 1;

        buckets5m.add(Math.floor(ms / 300_000));
        const local = new Date(ms + tzMs);
        hourly[local.getUTCHours()].push(v);
        const dk = local.toISOString().slice(0, 10);
        const d = getDay(dk);
        d.count += 1;
        d.sum += v;
        if (v < th.low) d.low += 1;
        else if (v <= th.high) d.inR += 1;
        else d.high += 1;
      }

      for (const tr of treatments) {
        const ms = Number(tr.mills ?? Date.parse(tr.created_at || ""));
        if (!Number.isFinite(ms)) continue;
        const dk = new Date(ms + tzMs).toISOString().slice(0, 10);
        const d = getDay(dk);
        const c = Number(tr.carbs);
        const ins = Number(tr.insulin);
        if (Number.isFinite(c) && c > 0) d.carbs += c;
        if (Number.isFinite(ins) && ins > 0) d.ins += ins;
      }

      const n = sgvs.length;
      const meanMgdl = n ? round1(sum / n) : null;
      let variance = 0;
      if (n && meanMgdl !== null) {
        for (const v of sgvs) variance += (v - meanMgdl) * (v - meanMgdl);
      }
      const sdMgdl = n > 1 ? round1(Math.sqrt(variance / n)) : (n === 1 ? 0 : null);
      const cvPct = meanMgdl && sdMgdl !== null ? round1((sdMgdl / meanMgdl) * 100) : null;
      const gmiPct = meanMgdl !== null ? round2(3.31 + 0.02392 * meanMgdl) : null;
      const activePct = Math.min(100, round1((buckets5m.size / (spanDays * 288)) * 100));
      const agp = hourly.map((arr, hour) => {
        arr.sort((a, b) => a - b);
        return {
          hour,
          count: arr.length,
          p5: Math.round(pctile(arr, 0.05)),
          p25: Math.round(pctile(arr, 0.25)),
          p50: Math.round(pctile(arr, 0.5)),
          p75: Math.round(pctile(arr, 0.75)),
          p95: Math.round(pctile(arr, 0.95)),
        };
      });
      const daily = [...dayMap.values()]
        .sort((a, b) => (a.date < b.date ? 1 : -1))
        .map((d) => ({
          date: d.date,
          count: d.count,
          meanMgdl: d.count ? round1(d.sum / d.count) : 0,
          tirPct: d.count ? round1((d.inR / d.count) * 100) : 0,
          lowPct: d.count ? round1((d.low / d.count) * 100) : 0,
          highPct: d.count ? round1((d.high / d.count) * 100) : 0,
          totalCarbs: Math.round(d.carbs),
          totalInsulin: round1(d.ins),
        }));

      return {
        fromMs,
        toMs,
        days: spanDays,
        readingCount: n,
        activePct,
        meanMgdl,
        sdMgdl,
        cvPct,
        gmiPct,
        thresholds: th,
        tir: n
          ? {
              veryLowPct: round1((vLow / n) * 100),
              lowPct: round1((low / n) * 100),
              inRangePct: round1((inR / n) * 100),
              highPct: round1((high / n) * 100),
              veryHighPct: round1((vHigh / n) * 100),
            }
          : { veryLowPct: 0, lowPct: 0, inRangePct: 0, highPct: 0, veryHighPct: 0 },
        agp,
        daily,
      };
    };

    const dataUrlToBytes = (dataUrl) => {
      const b64 = dataUrl.split(",")[1] || "";
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
      return out;
    };

    // Zero-dependency standard PDF 1.4 assembler (200 DPI A4 JPEG pages with exact byte xref offsets)
    const buildPdfFromJpegPages = (jpegPages, imgW, imgH) => {
      const enc = new TextEncoder();
      const chunks = [];
      let offset = 0;
      const pushBytes = (u8) => {
        chunks.push(u8);
        offset += u8.length;
      };
      const pushStr = (s) => pushBytes(enc.encode(s));

      const pageCount = jpegPages.length;
      const totalObjs = 2 + pageCount * 3;
      const offsets = new Array(totalObjs + 1).fill(0);
      const pageW = 595.28;
      const pageH = 841.89;

      pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

      offsets[1] = offset;
      pushStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

      const kids = [];
      for (let i = 0; i < pageCount; i += 1) kids.push(`${3 + i * 3} 0 R`);
      offsets[2] = offset;
      pushStr(`2 0 obj\n<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>\nendobj\n`);

      for (let i = 0; i < pageCount; i += 1) {
        const pObj = 3 + i * 3;
        const imObj = pObj + 1;
        const cObj = pObj + 2;
        const img = jpegPages[i];
        const streamCmd = `q ${pageW.toFixed(2)} 0 0 ${pageH.toFixed(2)} 0 0 cm /Im0 Do Q\n`;

        offsets[pObj] = offset;
        pushStr(
          `${pObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] ` +
          `/Resources << /XObject << /Im0 ${imObj} 0 R >> >> /Contents ${cObj} 0 R >>\nendobj\n`,
        );

        offsets[imObj] = offset;
        pushStr(
          `${imObj} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`,
        );
        pushBytes(img);
        pushStr("\nendstream\nendobj\n");

        offsets[cObj] = offset;
        pushStr(`${cObj} 0 obj\n<< /Length ${streamCmd.length} >>\nstream\n${streamCmd}endstream\nendobj\n`);
      }

      const xrefOffset = offset;
      pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
      for (let id = 1; id <= totalObjs; id += 1) {
        pushStr(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
      }
      pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

      const pdf = new Uint8Array(offset);
      let pos = 0;
      for (const c of chunks) {
        pdf.set(c, pos);
        pos += c.length;
      }
      return pdf;
    };

    const drawRoundedRect = (ctx, x, y, w, h, r) => {
      const rr = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.arcTo(x + w, y, x + w, y + h, rr);
      ctx.arcTo(x + w, y + h, x, y + h, rr);
      ctx.arcTo(x, y + h, x, y, rr);
      ctx.arcTo(x, y, x + w, y, rr);
      ctx.closePath();
    };

    const drawYoyiBrandOnCanvas = (ctx, x, y, scale = 1) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale, scale);
      // Icon (viewBox 11 9 42 50 -> width 42, height 50)
      ctx.fillStyle = "#16a34a";
      ctx.beginPath();
      ctx.arc(21, 9.5, 7.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#111113";
      ctx.lineWidth = 8.2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(21, 9.5, 16, 0, Math.PI, false);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(21, 25.5);
      ctx.lineTo(21, 43.5);
      ctx.stroke();

      // Custom rounded-arc wordmark YOYi (viewBox 4 4 132 37, shifted right)
      ctx.translate(60, 7);
      ctx.strokeStyle = "#111113";
      ctx.lineWidth = 6.8;
      ctx.lineCap = "round";
      // Y
      ctx.beginPath();
      ctx.arc(16.5, 4.8, 12.5, 0, Math.PI, false);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(16.5, 17.3);
      ctx.lineTo(16.5, 32.2);
      ctx.stroke();
      // O
      ctx.beginPath();
      ctx.arc(58, 18.5, 13.7, 0, Math.PI * 2);
      ctx.stroke();
      // Y
      ctx.beginPath();
      ctx.arc(99.5, 4.8, 12.5, 0, Math.PI, false);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(99.5, 17.3);
      ctx.lineTo(99.5, 32.2);
      ctx.stroke();
      // i
      ctx.fillStyle = "#16a34a";
      ctx.beginPath();
      ctx.arc(127.3, 5.1, 3.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(127.3, 16.3);
      ctx.lineTo(127.3, 32.2);
      ctx.stroke();
      ctx.restore();
    };

    const renderClinicalReportPdf = (report, range) => {
      const W = 1654; // 200 DPI A4
      const H = 2339;
      const M = 104;
      const CW = W - M * 2;
      const FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Segoe UI", sans-serif';
      const NUM_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif';
      const daily = Array.isArray(report.daily) ? report.daily : [];
      const firstPageMaxRows = 17;
      const contPageMaxRows = 35;
      const extraRows = Math.max(0, daily.length - firstPageMaxRows);
      const totalPages = 1 + (extraRows > 0 ? Math.ceil(extraRows / contPageMaxRows) : 0);
      const nowMs = Date.now();
      const nowStr = `${fmtLocalDateInput(nowMs)} ${fmtTime(nowMs)}`;
      const unitLabel = state.units === "mmol" ? "mmol/L" : "mg/dL";
      const rangeLine = `${range.startVal} — ${range.endVal}  ·  ${range.days}d  ·  ${unitLabel}`;
      const colXs = [M + 26, M + 360, M + 650, M + 930, M + CW - 26];
      const colAligns = ["left", "left", "left", "left", "right"];

      const drawFooter = (ctx, pageNum) => {
        const fy = H - 72;
        ctx.strokeStyle = "#e4e4e7";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(M, fy - 24);
        ctx.lineTo(W - M, fy - 24);
        ctx.stroke();
        ctx.font = `400 20px ${FONT}`;
        ctx.fillStyle = "#71717a";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(t("pdf_disclaimer"), M, fy);
        ctx.textAlign = "right";
        ctx.font = `600 21px ${NUM_FONT}`;
        ctx.fillText(`${pageNum} / ${totalPages}`, W - M, fy);
      };

      const drawDailyTableHeader = (ctx, y) => {
        drawRoundedRect(ctx, M, y, CW, 56, 10);
        ctx.fillStyle = "#f4f4f6";
        ctx.fill();
        const headers = [t("col_date"), t("col_mean"), "TIR", t("col_low_high"), t("col_carbs_ins")];
        ctx.font = `600 22px ${FONT}`;
        ctx.fillStyle = "#52525b";
        ctx.textBaseline = "middle";
        headers.forEach((lbl, idx) => {
          ctx.textAlign = colAligns[idx];
          ctx.fillText(lbl, colXs[idx], y + 29);
        });
        return y + 58;
      };

      const drawDailyRows = (ctx, rows, startY) => {
        let y = startY;
        const rowH = 54;
        if (!rows.length) {
          ctx.font = `400 24px ${FONT}`;
          ctx.fillStyle = "#71717a";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(t("no_data"), W / 2, y + 48);
          return y + 96;
        }
        rows.forEach((d, idx) => {
          if (idx % 2 === 1) {
            ctx.fillStyle = "#fafafa";
            ctx.fillRect(M, y, CW, rowH);
          }
          ctx.strokeStyle = "#ececef";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(M, y + rowH);
          ctx.lineTo(W - M, y + rowH);
          ctx.stroke();

          const cy = y + rowH / 2 + 1;
          ctx.textBaseline = "middle";
          ctx.font = `500 23px ${NUM_FONT}`;
          ctx.fillStyle = "#18181b";
          ctx.textAlign = "left";
          ctx.fillText(String(d.date || ""), colXs[0], cy);
          ctx.fillText(d.count ? `${fmtBg(d.meanMgdl)}` : "—", colXs[1], cy);

          ctx.font = `700 23px ${NUM_FONT}`;
          ctx.fillStyle = d.tirPct >= 70 ? "#15803d" : d.tirPct >= 50 ? "#b45309" : "#b91c1c";
          ctx.fillText(`${d.tirPct}%`, colXs[2], cy);

          ctx.font = `500 23px ${NUM_FONT}`;
          ctx.fillStyle = "#3f3f46";
          ctx.fillText(`${d.lowPct}% / ${d.highPct}%`, colXs[3], cy);

          ctx.textAlign = "right";
          ctx.fillText(`${d.totalCarbs}g / ${d.totalInsulin}U`, colXs[4], cy);
          y += rowH;
        });
        return y;
      };

      const jpegPages = [];

      // --- Page 1: Full clinical header + KPI + TIR bar + AGP + first daily rows ---
      const c1 = document.createElement("canvas");
      c1.width = W;
      c1.height = H;
      const ctx = c1.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, W, H);

      // Header
      drawYoyiBrandOnCanvas(ctx, M, 84, 1.05);
      ctx.strokeStyle = "#d4d4d8";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(M + 236, 90);
      ctx.lineTo(M + 236, 134);
      ctx.stroke();

      ctx.font = `700 32px ${FONT}`;
      ctx.fillStyle = "#111113";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(t("report_title"), M + 260, 112);

      ctx.textAlign = "right";
      ctx.font = `600 23px ${NUM_FONT}`;
      ctx.fillStyle = "#18181b";
      ctx.fillText(rangeLine, W - M, 98);
      ctx.font = `400 20px ${FONT}`;
      ctx.fillStyle = "#71717a";
      ctx.fillText(t("pdf_generated", { time: nowStr }), W - M, 128);

      ctx.strokeStyle = "#e4e4e7";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(M, 166);
      ctx.lineTo(W - M, 166);
      ctx.stroke();

      // 4 KPI Cards
      const kpiY = 198;
      const kpiH = 166;
      const kpiGap = 24;
      const kpiW = (CW - kpiGap * 3) / 4;
      const kpis = [
        {
          k: t("kpi_tir"),
          v: report.readingCount ? `${report.tir.inRangePct}%` : "--%",
          s: t("kpi_tir_target"),
          accent: report.readingCount && report.tir.inRangePct >= 70 ? "#15803d" : "#111113",
        },
        {
          k: t("kpi_mean"),
          v: report.meanMgdl !== null ? `${fmtBg(report.meanMgdl)} ${unitLabel}` : "--",
          s: report.sdMgdl !== null ? `SD ${fmtBg(report.sdMgdl)}` : "SD --",
          accent: "#111113",
        },
        {
          k: t("kpi_gmi"),
          v: report.gmiPct !== null ? `${report.gmiPct}%` : "--%",
          s: t("kpi_gmi_sub"),
          accent: "#111113",
        },
        {
          k: t("kpi_cv"),
          v: report.cvPct !== null ? `${report.cvPct}%` : "--%",
          s: `CGM ${report.activePct}% (${fmtInt(report.readingCount)})`,
          accent: "#111113",
        },
      ];
      kpis.forEach((card, i) => {
        const cx = M + i * (kpiW + kpiGap);
        drawRoundedRect(ctx, cx, kpiY, kpiW, kpiH, 16);
        ctx.fillStyle = "#f9fafb";
        ctx.fill();
        ctx.strokeStyle = "#e4e4e7";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.font = `500 22px ${FONT}`;
        ctx.fillStyle = "#52525b";
        ctx.fillText(card.k, cx + 26, kpiY + 24);

        ctx.font = `700 46px ${NUM_FONT}`;
        ctx.fillStyle = card.accent;
        ctx.fillText(card.v, cx + 26, kpiY + 62);

        ctx.font = `500 21px ${FONT}`;
        ctx.fillStyle = "#71717a";
        ctx.fillText(card.s, cx + 26, kpiY + 124);
      });

      // ATTD 5-color TIR bar & legend
      const barY = 398;
      const barH = 32;
      const segs = [
        { color: "#dc2626", pct: report.tir.veryLowPct, label: `<${fmtBg(report.thresholds.veryLow)}` },
        { color: "#f87171", pct: report.tir.lowPct, label: t("tir_low") },
        { color: "#16a34a", pct: report.tir.inRangePct, label: "TIR" },
        { color: "#eab308", pct: report.tir.highPct, label: t("tir_high") },
        { color: "#ea580c", pct: report.tir.veryHighPct, label: `>${fmtBg(report.thresholds.veryHigh)}` },
      ];
      ctx.save();
      drawRoundedRect(ctx, M, barY, CW, barH, 16);
      ctx.clip();
      ctx.fillStyle = "#e4e4e7";
      ctx.fillRect(M, barY, CW, barH);
      let bx = M;
      for (const s of segs) {
        const sw = (Math.max(0, Number(s.pct) || 0) / 100) * CW;
        if (sw > 0.2) {
          ctx.fillStyle = s.color;
          ctx.fillRect(bx, barY, sw + 0.5, barH);
          bx += sw;
        }
      }
      ctx.restore();

      const legY = barY + 58;
      let lx = M;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      for (const s of segs) {
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(lx + 8, legY, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = `500 22px ${FONT}`;
        ctx.fillStyle = "#52525b";
        const headTxt = `${s.label}: `;
        ctx.fillText(headTxt, lx + 22, legY);
        const w1 = ctx.measureText(headTxt).width;
        ctx.font = `700 22px ${NUM_FONT}`;
        ctx.fillStyle = "#111113";
        const valTxt = `${s.pct}%`;
        ctx.fillText(valTxt, lx + 22 + w1, legY);
        const w2 = ctx.measureText(valTxt).width;
        lx += 22 + w1 + w2 + 34;
      }

      // 24-Hour AGP Chart (200 DPI white-paper clinical render)
      const agpTitleY = 516;
      ctx.font = `700 26px ${FONT}`;
      ctx.fillStyle = "#111113";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(t("agp_title"), M, agpTitleY);

      const agpBoxY = agpTitleY + 46;
      const agpBoxH = 540;
      drawRoundedRect(ctx, M, agpBoxY, CW, agpBoxH, 16);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.strokeStyle = "#e4e4e7";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const pad = { l: 84, r: 34, t: 36, b: 56 };
      const pX = M + pad.l;
      const pY = agpBoxY + pad.t;
      const pW = CW - pad.l - pad.r;
      const pH = agpBoxH - pad.t - pad.b;
      const yMin = 40;
      const yMax = 300;
      const xOfH = (h) => pX + (h / 23) * pW;
      const yOfMg = (mg) => pY + pH - ((Math.max(yMin, Math.min(yMax, mg)) - yMin) / (yMax - yMin)) * pH;

      // Target corridor 70–180 mg/dL
      ctx.fillStyle = "rgba(22, 163, 74, 0.085)";
      ctx.fillRect(pX, yOfMg(180), pW, yOfMg(70) - yOfMg(180));

      const yTicks = state.units === "mmol" ? [3.9, 5.5, 7.8, 10.0, 13.9] : [70, 100, 140, 180, 250];
      ctx.font = `500 20px ${NUM_FONT}`;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (const tk of yTicks) {
        const mg = state.units === "mmol" ? tk * 18.0182 : tk;
        const yy = yOfMg(mg);
        const isBound = Math.abs(mg - 70) < 3 || Math.abs(mg - 180) < 3;
        ctx.strokeStyle = isBound ? "rgba(21, 128, 61, 0.35)" : "#ececef";
        ctx.lineWidth = isBound ? 1.8 : 1.2;
        ctx.setLineDash(isBound ? [7, 6] : []);
        ctx.beginPath();
        ctx.moveTo(pX, yy);
        ctx.lineTo(pX + pW, yy);
        ctx.stroke();
        ctx.fillStyle = isBound ? "#15803d" : "#71717a";
        ctx.fillText(String(tk), pX - 14, yy);
      }
      ctx.setLineDash([]);

      const agpPts = (report.agp || []).filter((b) => b.count > 0);
      if (agpPts.length >= 2) {
        const fillBand = (hiKey, loKey, color) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          agpPts.forEach((b, i) => {
            const x = xOfH(b.hour);
            const y = yOfMg(b[hiKey]);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          for (let i = agpPts.length - 1; i >= 0; i -= 1) {
            ctx.lineTo(xOfH(agpPts[i].hour), yOfMg(agpPts[i][loKey]));
          }
          ctx.closePath();
          ctx.fill();
        };
        fillBand("p95", "p5", "rgba(2, 132, 199, 0.14)");
        fillBand("p75", "p25", "rgba(2, 132, 199, 0.30)");

        ctx.strokeStyle = "#0369a1";
        ctx.lineWidth = 4.2;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.beginPath();
        agpPts.forEach((b, i) => {
          const x = xOfH(b.hour);
          const y = yOfMg(b.p50);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }

      ctx.font = `500 20px ${NUM_FONT}`;
      ctx.fillStyle = "#71717a";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      for (let h = 0; h <= 23; h += 3) {
        ctx.fillText(`${String(h).padStart(2, "0")}:00`, xOfH(h), pY + pH + 14);
      }

      // Daily Summary section on Page 1
      const tblTitleY = agpBoxY + agpBoxH + 46;
      ctx.font = `700 26px ${FONT}`;
      ctx.fillStyle = "#111113";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(t("daily_table"), M, tblTitleY);

      const p1RowsStart = drawDailyTableHeader(ctx, tblTitleY + 46);
      drawDailyRows(ctx, daily.slice(0, firstPageMaxRows), p1RowsStart);
      drawFooter(ctx, 1);
      jpegPages.push(dataUrlToBytes(c1.toDataURL("image/jpeg", 0.92)));

      // --- Continuation Pages for remaining daily rows ---
      for (let pIdx = 1; pIdx < totalPages; pIdx += 1) {
        const cp = document.createElement("canvas");
        cp.width = W;
        cp.height = H;
        const cctx = cp.getContext("2d");
        cctx.fillStyle = "#ffffff";
        cctx.fillRect(0, 0, W, H);

        drawYoyiBrandOnCanvas(cctx, M, 84, 0.85);
        cctx.font = `600 26px ${FONT}`;
        cctx.fillStyle = "#111113";
        cctx.textAlign = "left";
        cctx.textBaseline = "middle";
        cctx.fillText(t("pdf_cont"), M + 210, 108);

        cctx.textAlign = "right";
        cctx.font = `500 21px ${NUM_FONT}`;
        cctx.fillStyle = "#71717a";
        cctx.fillText(rangeLine, W - M, 108);

        cctx.strokeStyle = "#e4e4e7";
        cctx.lineWidth = 1.5;
        cctx.beginPath();
        cctx.moveTo(M, 146);
        cctx.lineTo(W - M, 146);
        cctx.stroke();

        const sliceStart = firstPageMaxRows + (pIdx - 1) * contPageMaxRows;
        const rowsStart = drawDailyTableHeader(cctx, 176);
        drawDailyRows(cctx, daily.slice(sliceStart, sliceStart + contPageMaxRows), rowsStart);
        drawFooter(cctx, pIdx + 1);
        jpegPages.push(dataUrlToBytes(cp.toDataURL("image/jpeg", 0.92)));
      }

      return { pdfBytes: buildPdfFromJpegPages(jpegPages, W, H), pages: totalPages };
    };

    const isDefaultReportRange = (range) => {
      if (!state.lastReport || state.lastReportDays !== state.reportDays) return false;
      const todayStr = fmtLocalDateInput(Date.now());
      const expectedStart = fmtLocalDateInput(Date.now() - Math.max(1, state.reportDays - 1) * 86_400_000);
      return range.endVal === todayStr && range.startVal === expectedStart;
    };

    $("btnExportPdf")?.addEventListener("click", async () => {
      let range;
      try {
        range = resolveExportRange();
      } catch (err) {
        setExportBusy(false, err.message, true);
        return;
      }
      const ok = await confirmLargeExportIfNeeded(range, "json");
      if (!ok) return;

      setExportBusy(true, t("exporting_pdf"));
      try {
        const tzOffset = -new Date().getTimezoneOffset();
        let reportData;
        if (isDefaultReportRange(range)) {
          reportData = state.lastReport;
        } else if (range.days <= 90) {
          reportData = await apiFetch(
            `/api/v2/reports/summary?from=${range.startMs}&to=${range.endMs}&tzOffset=${tzOffset}`,
            { headers: authHeaders(false) },
          );
        } else {
          let lastBatch = 0;
          const entries = await fetchEntriesPaginated(range.startMs, range.endMs, (batch, count) => {
            lastBatch = batch;
            setExportBusy(true, t("exporting_batch", { batch, count: fmtInt(count) }));
          });
          const treatments = await fetchTreatmentsPaginated(
            range.startMs,
            range.endMs,
            (batch, count) => {
              setExportBusy(true, t("exporting_batch", { batch, count: fmtInt(count) }));
            },
            lastBatch,
            entries.length,
          );
          setExportBusy(true, t("exporting_pdf"));
          reportData = computeLocalAttdReport(entries, treatments, range.startMs, range.endMs, tzOffset);
        }
        const { pdfBytes, pages } = renderClinicalReportPdf(reportData, range);
        triggerDownload([pdfBytes], `yoyi-report-${range.tag}.pdf`, "application/pdf");
        setExportBusy(false, t("export_pdf_done", { pages }));
      } catch (err) {
        setExportBusy(false, err.message, true);
      }
    });

    const openExportConfirmModal = (range, kind, quota) => new Promise((resolve) => {
      const modal = $("exportConfirmModal");
      if (!modal) {
        resolve(true);
        return;
      }
      const dailyEntries = (quota?.last24h?.entries && quota.last24h.entries >= 24) ? quota.last24h.entries : 288;
      const dailyTr = (quota?.last24h?.treatments && quota.last24h.treatments > 0) ? quota.last24h.treatments : 12;
      let estEntries = range.days * dailyEntries;
      const dbEntriesTotal = Number(quota?.storage?.counts?.entries);
      if (Number.isFinite(dbEntriesTotal) && dbEntriesTotal > 0) {
        estEntries = Math.min(estEntries, dbEntriesTotal);
      }
      let estTr = kind === "json" ? range.days * dailyTr : 0;
      const dbTrTotal = Number(quota?.storage?.counts?.treatments);
      if (kind === "json" && Number.isFinite(dbTrTotal) && dbTrTotal > 0) {
        estTr = Math.min(estTr, dbTrTotal);
      }
      const estTotal = Math.max(1, Math.round(estEntries + estTr));
      const estBatches = Math.max(
        1,
        Math.ceil(estEntries / EXPORT_ENTRY_BATCH) + (kind === "json" ? Math.ceil(Math.max(1, estTr) / EXPORT_TR_BATCH) + 1 : 0),
      );
      const estReadPct = (estTotal / 5_000_000) * 100;

      const summaryEl = $("exportConfirmSummary");
      if (summaryEl) {
        summaryEl.textContent = t("export_warn_summary", {
          from: range.startVal,
          to: range.endVal,
          days: range.days,
        });
      }

      const gridEl = $("exportQuotaGrid");
      if (gridEl) {
        const limitSub = quota?.storage
          ? t("export_quota_limit_sub_live", {
              dbMib: quota.storage.dbMib,
              readRows: fmtInt(quota.liveWindow?.rowsRead ?? 0),
              readPct: fmtPct(quota.liveWindow?.rowsReadPct ?? 0),
            })
          : t("export_quota_limit_sub_base");

        gridEl.innerHTML = [
          `<div class="export-quota-card">`,
          `<span class="export-quota-label">${escHtml(t("export_quota_est_label"))}</span>`,
          `<span class="export-quota-val">${escHtml(t("export_quota_est_val", { rows: fmtInt(estTotal), batches: estBatches }))}</span>`,
          `<span class="export-quota-sub">${escHtml(t("export_quota_est_sub", { pct: fmtPct(estReadPct) }))}</span>`,
          `</div>`,
          `<div class="export-quota-card">`,
          `<span class="export-quota-label">${escHtml(t("export_quota_limit_label"))}</span>`,
          `<span class="export-quota-val">${escHtml(t("export_quota_limit_val"))}</span>`,
          `<span class="export-quota-sub">${escHtml(limitSub)}</span>`,
          `</div>`,
        ].join("");
      }

      const listEl = $("exportConfirmList");
      if (listEl) {
        const quotaPath = `${t("tab_settings")} → ${t("st_nav_quota")}`;
        const pathHtml = state.secretHash
          ? `<button type="button" class="inline-link-btn" id="btnExportGoQuota">${escHtml(quotaPath)}</button>`
          : `<strong>${escHtml(quotaPath)}</strong>`;
        const settingsBullet = escHtml(t("export_warn_bullet_settings", { path: "__QUOTA_PATH__" }))
          .replace("__QUOTA_PATH__", pathHtml);
        listEl.innerHTML = [
          `<li>${escHtml(t("export_warn_bullet_split"))}</li>`,
          `<li>${escHtml(t("export_warn_bullet_quota", { max: EXPORT_MAX_DAYS }))}</li>`,
          `<li>${settingsBullet}</li>`,
        ].join("");
      }

      modal.classList.remove("hidden");
      const btnCancel = $("btnExportCancel");
      const btnProceed = $("btnExportProceed");
      const btnGoQuota = $("btnExportGoQuota");
      const cleanup = (ok) => {
        modal.classList.add("hidden");
        btnCancel?.removeEventListener("click", onCancel);
        btnProceed?.removeEventListener("click", onProceed);
        btnGoQuota?.removeEventListener("click", onGoQuota);
        modal.removeEventListener("click", onBackdrop);
        document.removeEventListener("keydown", onKey);
        resolve(ok);
      };
      const onCancel = () => cleanup(false);
      const onProceed = () => cleanup(true);
      const onGoQuota = () => {
        cleanup(false);
        openTab("settings");
        openSettingsSection("quota", true);
      };
      const onBackdrop = (ev) => {
        if (ev.target === modal) cleanup(false);
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") cleanup(false);
      };
      btnCancel?.addEventListener("click", onCancel);
      btnProceed?.addEventListener("click", onProceed);
      btnGoQuota?.addEventListener("click", onGoQuota);
      modal.addEventListener("click", onBackdrop);
      document.addEventListener("keydown", onKey);
      btnCancel?.focus();
    });

    const confirmLargeExportIfNeeded = async (range, kind) => {
      if (range.days <= EXPORT_WARN_DAYS) return true;
      let quota = null;
      if (state.secretHash) {
        try {
          quota = await apiFetch("/api/v2/system/quota", { headers: authHeaders(false) });
        } catch {}
      }
      return openExportConfirmModal(range, kind, quota);
    };

    $("btnExportCsv").addEventListener("click", async () => {
      let range;
      try {
        range = resolveExportRange();
      } catch (err) {
        setExportBusy(false, err.message, true);
        return;
      }
      const ok = await confirmLargeExportIfNeeded(range, "csv");
      if (!ok) return;

      setExportBusy(true, t("exporting"));
      try {
        const rows = await fetchEntriesPaginated(range.startMs, range.endMs, (batch, count) => {
          setExportBusy(true, t("exporting_batch", { batch, count: fmtInt(count) }));
        });
        const header = "dateString,date,sgv_mgdl,sgv_mmol,direction,type,device";
        const chunks = [`\uFEFF${header}`];
        const CHUNK_LINES = 2000;
        for (let i = 0; i < rows.length; i += CHUNK_LINES) {
          const end = Math.min(i + CHUNK_LINES, rows.length);
          const lines = new Array(end - i);
          for (let j = i; j < end; j += 1) {
            const e = rows[j];
            const mg = e.sgv ?? e.mbg ?? "";
            const mmol = Number.isFinite(Number(mg)) && mg !== "" ? (Number(mg) / 18.0182).toFixed(1) : "";
            lines[j - i] = [e.dateString ?? "", e.date ?? "", mg, mmol, e.direction ?? "", e.type ?? "sgv", e.device ?? ""]
              .map(csvCell)
              .join(",");
          }
          chunks.push(`\r\n${lines.join("\r\n")}`);
        }
        triggerDownload(chunks, `yoyi-glucose-${range.tag}.csv`, "text/csv;charset=utf-8");
        setExportBusy(false, t("export_done", { count: fmtInt(rows.length) }));
      } catch (err) {
        setExportBusy(false, err.message, true);
      }
    });

    $("btnExportJson")?.addEventListener("click", async () => {
      let range;
      try {
        range = resolveExportRange();
      } catch (err) {
        setExportBusy(false, err.message, true);
        return;
      }
      const ok = await confirmLargeExportIfNeeded(range, "json");
      if (!ok) return;

      setExportBusy(true, t("exporting"));
      try {
        let lastBatch = 0;
        const entries = await fetchEntriesPaginated(range.startMs, range.endMs, (batch, count) => {
          lastBatch = batch;
          setExportBusy(true, t("exporting_batch", { batch, count: fmtInt(count) }));
        });
        const treatments = await fetchTreatmentsPaginated(
          range.startMs,
          range.endMs,
          (batch, count) => {
            setExportBusy(true, t("exporting_batch", { batch, count: fmtInt(count) }));
          },
          lastBatch,
          entries.length,
        );
        const profiles = await apiFetch(`/api/v1/profile.json?count=10`, { headers: authHeaders(false) });
        const profList = Array.isArray(profiles) ? profiles : [];
        const totalCount = entries.length + treatments.length;
        const meta = {
          source: "YOYI",
          format: "nightscout-v1-compatible",
          exportedAt: new Date().toISOString(),
          range: { from: new Date(range.startMs).toISOString(), to: new Date(range.endMs).toISOString(), days: range.days },
        };
        let parts;
        if (totalCount <= 10_000) {
          parts = [JSON.stringify({ ...meta, entries, treatments, profiles: profList }, null, 2)];
        } else {
          // Streamed chunk assembly keeps browser RAM low for 1-year backups while producing one valid JSON file
          const head = JSON.stringify(meta).slice(0, -1);
          parts = [`${head},"entries":[`];
          for (let i = 0; i < entries.length; i += 1000) {
            const slice = entries.slice(i, i + 1000).map((item) => JSON.stringify(item)).join(",");
            parts.push(i === 0 ? slice : `,${slice}`);
          }
          parts.push(`],"treatments":[`);
          for (let i = 0; i < treatments.length; i += 1000) {
            const slice = treatments.slice(i, i + 1000).map((item) => JSON.stringify(item)).join(",");
            parts.push(i === 0 ? slice : `,${slice}`);
          }
          parts.push(`],"profiles":${JSON.stringify(profList)}}`);
        }
        triggerDownload(parts, `yoyi-backup-${range.tag}.json`, "application/json;charset=utf-8");
        setExportBusy(false, t("export_done", { count: fmtInt(totalCount) }));
      } catch (err) {
        setExportBusy(false, err.message, true);
      }
    });

    $("btnRefresh")?.addEventListener("click", loadDashboard);

    // Careportal dynamic selectors, presets & form submit
    $("careQuickTypes")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-care-type]");
      if (!btn) return;
      state.careType = btn.getAttribute("data-care-type") || "Carb Correction";
      if ($("trStatus")) {
        $("trStatus").className = "status-msg";
        $("trStatus").textContent = "";
      }
      syncCareportalFields();
    });

    $("trTimePills")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-time-offset]");
      if (!btn) return;
      state.careTimeOffset = btn.getAttribute("data-time-offset");
      if (state.careTimeOffset === "custom" && $("trCustomTime") && !$("trCustomTime").value) {
        const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000);
        $("trCustomTime").value = d.toISOString().slice(0, 16);
      }
      syncCareportalFields();
    });

    $("tab-careportal")?.addEventListener("click", (e) => {
      const preset = e.target.closest(".care-preset");
      if (preset) {
        const target = $(preset.getAttribute("data-target"));
        if (target) target.value = preset.getAttribute("data-val");
      }
    });

    $("btnUndoTr")?.addEventListener("click", async () => {
      const ids = [...state.lastSavedTrIds];
      if (!ids.length) return;
      const statusEl = $("trStatus");
      try {
        for (const id of ids) {
          await apiFetch(`/api/v1/treatments/${encodeURIComponent(id)}`, {
            method: "DELETE",
            headers: authHeaders(false),
          });
        }
        state.lastSavedTrIds = [];
        $("btnUndoTr").classList.add("hidden");
        statusEl.className = "status-msg";
        statusEl.textContent = t("undone_msg");
        loadDashboard();
      } catch (err) {
        statusEl.className = "status-msg err";
        statusEl.textContent = err.message;
      }
    });

    function describeCareEventTime(eventMs, nowMs) {
      const ageMin = (nowMs - eventMs) / 60_000;
      const time = fmtTime(eventMs);
      if (Math.abs(ageMin) <= 2) return t("time_desc_now", { time });
      if (ageMin > 2 && ageMin < 60) return t("time_desc_min_ago", { mins: Math.round(ageMin), time });
      if (ageMin >= 60) {
        const hrs = (ageMin / 60).toFixed(1).replace(/\.0$/, "");
        return t("time_desc_hr_ago", { hrs, time });
      }
      return t("time_desc_future", { mins: Math.round(-ageMin), time });
    }

    function assessCareSafetyWarning(ev, payloads, eventMs) {
      const nowMs = Date.now();
      const ageMin = (nowMs - eventMs) / 60_000;
      const timeDesc = describeCareEventTime(eventMs, nowMs);
      const hasActiveOpenAps = Boolean(state.properties?.openaps?.mills && nowMs - state.properties.openaps.mills <= 60 * 60_000);
      const carbDoc = payloads.find((p) => typeof p.carbs === "number" && p.carbs > 0);
      const insDoc = payloads.find((p) => typeof p.insulin === "number" && p.insulin > 0);

      // 1. Active carbs (< 5h ago or future) -> can trigger AAPS / Trio closed-loop automatic insulin dosing!
      if (carbDoc && ageMin < 300) {
        const carbs = carbDoc.carbs;
        const summary = insDoc
          ? t("safety_carbs_summary_meal", { insulin: insDoc.insulin, carbs, time: timeDesc })
          : t("safety_carbs_summary", { carbs, time: timeDesc });
        const bullets = [
          {
            risk: true,
            lead: hasActiveOpenAps ? t("safety_loop_detected") : t("safety_loop_if"),
            text: t("safety_carbs_b1", { carbs }),
          },
          {
            risk: true,
            lead: t("safety_carbs_b2_lead"),
            text: t("safety_carbs_b2_text"),
          },
          ...(insDoc
            ? [{
                risk: false,
                lead: t("safety_carbs_b3_ins_lead", { insulin: insDoc.insulin }),
                text: t("safety_carbs_b3_ins_text"),
              }]
            : [{
                risk: false,
                lead: t("safety_carbs_b3_old_lead"),
                text: t("safety_carbs_b3_old_text"),
              }]),
        ];
        return {
          level: "danger",
          badge: t("safety_carbs_badge"),
          title: t("safety_carbs_title"),
          summary,
          bullets,
          cancelLabel: t("safety_cancel"),
          confirmLabel: t("safety_carbs_confirm"),
        };
      }

      // 2. Recent pure insulin log (< 6h ago or future): clarify it does NOT dose the pump, and warn fake logs suppress loop!
      if (insDoc && ageMin < 360) {
        return {
          level: "warn",
          badge: t("safety_ins_badge"),
          title: t("safety_ins_title"),
          summary: ev === "Meal Bolus"
            ? t("safety_ins_summary_meal", { insulin: insDoc.insulin, time: timeDesc })
            : t("safety_ins_summary", { insulin: insDoc.insulin, time: timeDesc }),
          bullets: [
            {
              risk: false,
              lead: t("safety_ins_b1_lead"),
              text: t("safety_ins_b1_text", { insulin: insDoc.insulin }),
            },
            {
              risk: true,
              lead: t("safety_ins_b2_lead"),
              text: t("safety_ins_b2_text"),
            },
          ],
          cancelLabel: t("safety_cancel"),
          confirmLabel: t("safety_ins_confirm"),
        };
      }

      return null;
    }

    function askCareSafetyConfirm(warning) {
      return new Promise((resolve) => {
        const modal = $("careConfirmModal");
        const badgeEl = $("careConfirmBadge");
        const titleEl = $("careConfirmTitle");
        const summaryEl = $("careConfirmSummary");
        const listEl = $("careConfirmList");
        const btnCancel = $("btnCareCancel");
        const btnProceed = $("btnCareProceed");
        if (!modal || !badgeEl || !titleEl || !summaryEl || !listEl || !btnCancel || !btnProceed) {
          resolve(true);
          return;
        }

        badgeEl.textContent = warning.badge;
        badgeEl.className = `safety-badge ${warning.level === "danger" ? "danger" : "warn"}`;
        titleEl.textContent = warning.title;
        summaryEl.textContent = warning.summary;
        listEl.innerHTML = "";
        for (const item of warning.bullets) {
          const li = document.createElement("li");
          if (item.risk) li.className = "is-risk";
          const strong = document.createElement("strong");
          strong.textContent = item.lead;
          li.appendChild(strong);
          li.appendChild(document.createTextNode(item.text));
          listEl.appendChild(li);
        }
        btnCancel.textContent = warning.cancelLabel;
        btnProceed.textContent = warning.confirmLabel;
        btnProceed.className = `btn ${warning.level === "danger" ? "btn-danger-solid" : "btn-warn-solid"}`;

        let settled = false;
        const cleanup = (accepted) => {
          if (settled) return;
          settled = true;
          modal.classList.add("hidden");
          btnCancel.removeEventListener("click", onCancel);
          btnProceed.removeEventListener("click", onProceed);
          modal.removeEventListener("click", onBackdrop);
          document.removeEventListener("keydown", onKey);
          resolve(accepted);
        };
        const onCancel = () => cleanup(false);
        const onProceed = () => cleanup(true);
        const onBackdrop = (ev) => { if (ev.target === modal) cleanup(false); };
        const onKey = (ev) => { if (ev.key === "Escape") cleanup(false); };

        btnCancel.addEventListener("click", onCancel);
        btnProceed.addEventListener("click", onProceed);
        modal.addEventListener("click", onBackdrop);
        document.addEventListener("keydown", onKey);

        modal.classList.remove("hidden");
        // Focus Cancel by default so accidental Enter key never commits a loop-affecting record!
        btnCancel.focus();
      });
    }

    $("treatmentForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const statusEl = $("trStatus");
      const undoBtn = $("btnUndoTr");
      statusEl.className = "status-msg";
      undoBtn?.classList.add("hidden");

      if (!state.secretHash) {
        statusEl.className = "status-msg err";
        statusEl.textContent = t("err_unlock_first");
        return;
      }

      const ev = state.careType;
      let eventMs = Date.now();
      if (state.careTimeOffset === "custom" && $("trCustomTime")?.value) {
        const parsed = new Date($("trCustomTime").value).getTime();
        if (Number.isFinite(parsed)) eventMs = parsed;
      } else {
        const offMin = Number(state.careTimeOffset) || 0;
        if (offMin > 0) eventMs -= offMin * 60_000;
      }
      const notes = $("trNotes").value.trim();
      const baseDoc = {
        created_at: new Date(eventMs).toISOString(),
        enteredBy: "YOYI Web",
        ...(notes ? { notes } : {}),
      };

      const payloads = [];
      if (ev === "Carb Correction") {
        const carbs = Number($("trCarbs").value);
        if (!Number.isFinite(carbs) || carbs <= 0) {
          statusEl.className = "status-msg err";
          statusEl.textContent = t("err_carbs_gt0");
          return;
        }
        payloads.push({ ...baseDoc, eventType: "Carb Correction", carbs });
      } else if (ev === "Correction Bolus") {
        const insulin = Number($("trInsulin").value);
        if (!Number.isFinite(insulin) || insulin <= 0) {
          statusEl.className = "status-msg err";
          statusEl.textContent = t("err_insulin_gt0");
          return;
        }
        payloads.push({ ...baseDoc, eventType: "Correction Bolus", insulin });
      } else if (ev === "Meal Bolus") {
        const insulin = Number($("trInsulin").value);
        const carbs = Number($("trCarbs").value);
        const hasIns = Number.isFinite(insulin) && insulin > 0;
        const hasCarb = Number.isFinite(carbs) && carbs > 0;
        if (!hasIns && !hasCarb) {
          statusEl.className = "status-msg err";
          statusEl.textContent = t("err_ins_or_carbs");
          return;
        }
        // AAPS 4.0.1 TreatmentMapper checks `insulin > 0` exclusively before `carbs`,
        // so split combined Meal Bolus into paired Bolus + Carb Correction docs (1ms apart)
        // so both insulin AND carbs sync losslessly to AAPS, Nightscout & YOYI!
        if (hasIns && hasCarb) {
          payloads.push({ ...baseDoc, eventType: "Meal Bolus", insulin });
          payloads.push({ ...baseDoc, created_at: new Date(eventMs + 1).toISOString(), eventType: "Carb Correction", carbs });
        } else if (hasIns) {
          payloads.push({ ...baseDoc, eventType: "Meal Bolus", insulin });
        } else {
          payloads.push({ ...baseDoc, eventType: "Carb Correction", carbs });
        }
      } else if (ev === "BG Check") {
        const glucose = Number($("trGlucose").value);
        if (!Number.isFinite(glucose) || glucose <= 0) {
          statusEl.className = "status-msg err";
          statusEl.textContent = t("err_valid_bg");
          return;
        }
        const units = state.units === "mmol" ? "mmol" : "mg/dl";
        payloads.push({ ...baseDoc, eventType: "BG Check", glucose, units, glucoseType: "Finger" });
      } else {
        if (!notes) {
          statusEl.className = "status-msg err";
          statusEl.textContent = t("err_note_empty");
          return;
        }
        payloads.push({ ...baseDoc, eventType: "Note" });
      }

      const safetyWarn = assessCareSafetyWarning(ev, payloads, eventMs);
      if (safetyWarn) {
        const confirmed = await askCareSafetyConfirm(safetyWarn);
        if (!confirmed) {
          statusEl.className = "status-msg";
          statusEl.textContent = t("save_canceled");
          return;
        }
      }

      try {
        const saved = await apiFetch("/api/v1/treatments.json", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify(payloads),
        });
        const arr = Array.isArray(saved) ? saved : [saved];
        state.lastSavedTrIds = arr.map((x) => x && (x._id || x.identifier)).filter(Boolean);
        const summary = arr.map((x) => formatTreatmentBadges(x).join(" ")).filter(Boolean).join(" + ");
        statusEl.textContent = summary ? `${t("saved")}: ${summary}` : t("saved");
        if (state.lastSavedTrIds.length > 0 && undoBtn) {
          undoBtn.textContent = t("undo_saved");
          undoBtn.classList.remove("hidden");
        }
        $("trInsulin").value = "";
        $("trCarbs").value = "";
        $("trNotes").value = "";
        $("trGlucose").value = "";
        state.careTimeOffset = "0";
        syncCareportalFields();
        loadDashboard();
      } catch (err) {
        statusEl.className = "status-msg err";
        statusEl.textContent = err.message;
      }
    });

    // Alert channels & config (auto-converts mmol/L <-> mg/dL, auto-saves channel add/remove when unlocked)
    $("btnAddChannel").addEventListener("click", async () => {
      const type = $("chType").value;
      const meta = CHANNEL_META[type] || CHANNEL_META.bark;
      const urlVal = $("chUrl").value.trim();
      const tokVal = $("chToken").value.trim();
      const chatVal = $("chChatId").value.trim();
      const st = $("alertCfgStatus");
      if (meta.fields.includes("url") && !urlVal) {
        st.className = "status-msg err";
        st.textContent = t("ch_err_url");
        return;
      }
      if (meta.fields.includes("token") && (!tokVal || !chatVal)) {
        st.className = "status-msg err";
        st.textContent = t("ch_err_token");
        return;
      }
      if (!state.alertConfig) state.alertConfig = { ...ALERT_PRESETS_MGDL.adult, channels: [] };
      if (!Array.isArray(state.alertConfig.channels)) state.alertConfig.channels = [];
      state.alertConfig.channels.push({
        id: "ch-" + Math.random().toString(36).slice(2, 8),
        type,
        name: $("chName").value.trim() || type,
        enabled: true,
        url: meta.fields.includes("url") ? urlVal : undefined,
        token: meta.fields.includes("token") ? tokVal : undefined,
        chatId: meta.fields.includes("chatId") ? chatVal : undefined,
      });
      $("chName").value = "";
      $("chUrl").value = "";
      $("chToken").value = "";
      $("chChatId").value = "";
      renderChannels();
      if (state.secretHash) {
        try {
          await saveAlertConfigNow(t("ch_added_saved"));
        } catch (err) {
          st.className = "status-msg err";
          st.textContent = err.message;
        }
      } else if (st) {
        st.className = "status-msg";
        st.textContent = t("ch_added_pending");
      }
    });

    $("alertConfigForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const st = $("alertCfgStatus");
      if (!state.secretHash) {
        openAuthModal();
        return;
      }
      try {
        await saveAlertConfigNow();
      } catch (err) {
        st.className = "status-msg err";
        st.textContent = err.message;
      }
    });

    $("btnTestPush")?.addEventListener("click", async () => {
      const st = $("channelTestStatus") || $("alertCfgStatus");
      if (st) st.className = "status-msg";
      if (!state.secretHash) {
        openAuthModal();
        return;
      }
      try {
        const res = await apiFetch("/api/v2/notifications/test", { method: "POST", headers: authHeaders() });
        const summary = (res.results || []).map((r) => `${r.name}: ${r.ok ? "OK" : r.error}`).join(", ");
        if (st) st.textContent = summary || t("ch_no_enabled");
      } catch (err) {
        if (st) {
          st.className = "status-msg err";
          st.textContent = err.message;
        }
      }
    });

    // 1-Click Family Read-Only Share Link
    $("btnQuickFamily").addEventListener("click", async () => {
      if (!state.secretHash) {
        openAuthModal();
        return;
      }
      const name = $("familyShareName").value.trim() || t("st_family_default");
      try {
        const created = await apiFetch("/api/v2/authorization/subjects", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ name, roles: ["readable"] }),
        });
        $("familyShareName").value = "";
        if (created && created.accessToken) {
          const shareUrl = `${location.origin}/?token=${encodeURIComponent(created.accessToken)}`;
          try { await navigator.clipboard.writeText(shareUrl); } catch {}
        }
        loadSettingsData();
      } catch (err) {
        alert(err.message);
      }
    });

    // Advanced access token creation
    $("btnCreateToken").addEventListener("click", async () => {
      if (!state.secretHash) {
        openAuthModal();
        return;
      }
      const name = $("subjName").value.trim();
      if (!name) return;
      try {
        await apiFetch("/api/v2/authorization/subjects", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ name, roles: [$("subjRole").value] }),
        });
        $("subjName").value = "";
        loadSettingsData();
      } catch (err) {
        alert(err.message);
      }
    });

    // One-click AAPS Loop setup (generates dedicated NSClientV3 Access Token only)
    const runOneClickAaps = async () => {
      if (!state.secretHash) {
        state.pendingOneClickAaps = true;
        openAuthModal();
        return;
      }
      const st = $("maintStatus");
      if (st) {
        st.className = "status-msg";
        st.textContent = t("src_aaps_provisioning");
      }
      try {
        const subjects = await apiFetch("/api/v2/authorization/subjects", { headers: authHeaders(false) });
        let aapsSubj = (Array.isArray(subjects) ? subjects : []).find(
          (s) => String(s.name || "").toLowerCase() === "aaps" && Array.isArray(s.roles) && s.roles.includes("admin"),
        );
        if (!aapsSubj) {
          aapsSubj = await apiFetch("/api/v2/authorization/subjects", {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ name: "AAPS", roles: ["admin"], notes: "AAPS NSClientV3 Access Token" }),
          });
        }
        try { await navigator.clipboard.writeText(aapsSubj.accessToken); } catch {}
        await loadSettingsData();
        const stAfter = $("maintStatus");
        if (stAfter) stAfter.textContent = t("src_aaps_done");
      } catch (err) {
        const stErr = $("maintStatus");
        if (stErr) {
          stErr.className = "status-msg err";
          stErr.textContent = err.message;
        }
      }
    };

    // Cloud CGM Connector form & manual sync
    $("connectorForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.secretHash) {
        openAuthModal();
        return;
      }
      const st = $("connStatus");
      st.className = "status-msg";
      try {
        const body = {
          provider: $("connProvider").value,
          region: $("connRegion").value,
          username: $("connUser").value.trim(),
          intervalMins: Number($("connInterval").value) || 5,
          enabled: $("connEnabled").value === "true",
        };
        if ($("connPass").value) body.password = $("connPass").value;
        await apiFetch("/api/v2/connectors/config", {
          method: "PUT",
          headers: authHeaders(),
          body: JSON.stringify(body),
        });
        $("connPass").value = "";
        st.textContent = t("saved");
        loadSettingsData();
      } catch (err) {
        st.className = "status-msg err";
        st.textContent = err.message;
      }
    });

    $("btnConnSync").addEventListener("click", async () => {
      if (!state.secretHash) {
        openAuthModal();
        return;
      }
      const st = $("connStatus");
      st.className = "status-msg";
      st.textContent = t("conn_syncing");
      try {
        const res = await apiFetch("/api/v2/connectors/sync", { method: "POST", headers: authHeaders() });
        st.textContent = t("conn_sync_ok", { fetched: res.fetched, inserted: res.inserted });
        loadDashboard();
      } catch (err) {
        st.className = "status-msg err";
        st.textContent = err.message;
      }
    });

    // Standalone 3-Step One-Click Migration Engine UI
    const setMigStepState = (step) => {
      [1, 2, 3].forEach((n) => {
        const el = $(`migStep${n}`);
        if (!el) return;
        el.className = "st-mig-step" + (n < step ? " done" : n === step ? " active" : "");
      });
    };
    let migrationAborted = false;
    $("btnMigProbe").addEventListener("click", async () => {
      if (!state.secretHash) {
        openAuthModal();
        return;
      }
      const st = $("migStatus");
      const sourceUrl = $("migUrl").value.trim();
      const sourceSecret = $("migSecret").value.trim();
      if (!sourceUrl) {
        setMigStepState(1);
        st.className = "status-msg err";
        st.textContent = t("mig_err_url");
        return;
      }
      if (!sourceSecret) {
        setMigStepState(1);
        st.className = "status-msg err";
        st.textContent = t("mig_err_secret");
        return;
      }
      st.className = "status-msg";
      st.textContent = t("mig_probing");
      setMigStepState(2);
      try {
        const res = await apiFetch("/api/v2/migration/probe", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
            sourceUrl,
            sourceSecret,
          }),
        });
        setMigStepState(3);
        st.textContent = t("mig_probe_ok", { name: res.name, version: res.version, units: res.units });
      } catch (err) {
        setMigStepState(1);
        st.className = "status-msg err";
        st.textContent = err.message;
      }
    });

    $("btnMigStop").addEventListener("click", () => {
      migrationAborted = true;
    });

    $("btnMigStart").addEventListener("click", async () => {
      if (!state.secretHash) {
        openAuthModal();
        return;
      }
      const sourceUrl = $("migUrl").value.trim();
      const sourceSecret = $("migSecret").value.trim();
      const maxDocs = Math.min(25000, Math.max(500, Number($("migMaxDocs").value) || 15000));
      const st = $("migStatus");
      const logEl = $("migLog");
      if (!sourceUrl) {
        st.className = "status-msg err";
        st.textContent = t("mig_err_url");
        return;
      }
      if (!sourceSecret) {
        setMigStepState(1);
        st.className = "status-msg err";
        st.textContent = t("mig_err_secret");
        return;
      }
      migrationAborted = false;
      setMigStepState(3);
      $("btnMigStop").classList.remove("hidden");
      logEl.innerHTML = "";
      st.className = "status-msg";

      // Only migrate valuable clinical/config collections; skip noisy historical devicestatus logs
      const collections = ["profile", "treatments", "entries"];
      const colLabelMap = {
        profile: t("mig_col_profile"),
        treatments: t("mig_col_treatments"),
        entries: t("mig_col_entries"),
      };
      let totalInserted = 0;
      let totalFetched = 0;

      try {
        for (const col of collections) {
          let beforeMs = undefined;
          let colInserted = 0;
          let colDedup = 0;
          const colLabel = colLabelMap[col] || col;
          while (!migrationAborted && totalInserted < maxDocs) {
            st.textContent = t("mig_progress", { col: colLabel, inserted: totalInserted, cap: maxDocs });
            const res = await apiFetch("/api/v2/migration/pull-batch", {
              method: "POST",
              headers: authHeaders(),
              body: JSON.stringify({ sourceUrl, sourceSecret, collection: col, beforeMs, batchSize: 500 }),
            });
            totalFetched += res.fetched;
            totalInserted += res.inserted;
            colInserted += res.inserted;
            colDedup += res.deduplicated;
            if (res.done || !res.nextBeforeMs) break;
            beforeMs = res.nextBeforeMs;
          }
          logEl.innerHTML += `<div class="list-item"><strong>${escHtml(colLabel)}</strong><small>${escHtml(t("mig_col_log", { inserted: colInserted, dedup: colDedup }))}</small></div>`;
          if (migrationAborted || totalInserted >= maxDocs) break;
        }
        if (!migrationAborted && totalInserted < maxDocs) setMigStepState(4);
        st.textContent = migrationAborted
          ? t("mig_paused", { fetched: totalFetched, inserted: totalInserted })
          : totalInserted >= maxDocs
            ? t("mig_capped", { cap: maxDocs })
            : t("mig_done", { fetched: totalFetched, inserted: totalInserted });
        loadDashboard();
      } catch (err) {
        st.className = "status-msg err";
        st.textContent = err.message;
      } finally {
        $("btnMigStop").classList.add("hidden");
      }
    });

    const positionTip = (wrap) => {
      const pop = wrap && wrap.querySelector(".tip-pop");
      if (!pop) return;
      pop.style.setProperty("--tip-shift", "0px");
      const r = pop.getBoundingClientRect();
      const pad = 12;
      let shift = 0;
      if (r.right > window.innerWidth - pad) shift = (window.innerWidth - pad) - r.right;
      if (r.left + shift < pad) shift += pad - (r.left + shift);
      pop.style.setProperty("--tip-shift", `${Math.round(shift)}px`);
    };
    const closeAllTips = (except) => {
      document.querySelectorAll(".tip-wrap.open").forEach((el) => {
        if (el !== except) el.classList.remove("open");
      });
    };
    document.body.addEventListener("pointerenter", (e) => {
      const wrap = e.target.closest?.(".tip-wrap");
      if (wrap) positionTip(wrap);
    }, true);
    document.body.addEventListener("focusin", (e) => {
      const wrap = e.target.closest?.(".tip-wrap");
      if (wrap) positionTip(wrap);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeAllTips(null);
    });

    document.body.addEventListener("click", async (e) => {
      const tipBtn = e.target.closest(".tip-btn");
      if (tipBtn) {
        e.preventDefault();
        e.stopPropagation();
        const wrap = tipBtn.closest(".tip-wrap");
        const willOpen = !wrap.classList.contains("open");
        closeAllTips(wrap);
        wrap.classList.toggle("open", willOpen);
        if (willOpen) positionTip(wrap);
        return;
      }
      if (!e.target.closest(".tip-pop")) {
        closeAllTips(null);
      }
      if (e.target.closest("#btnOneClickAaps")) {
        runOneClickAaps();
        return;
      }
      if (e.target.closest(".secret-eye-btn")) {
        state.revealSecrets = !state.revealSecrets;
        renderSourcePanel();
        return;
      }
      if (e.target.closest(".reauth-secret-btn")) {
        openAuthModal();
        return;
      }
      const copyBtn = e.target.closest(".copy-btn");
      if (copyBtn) {
        await navigator.clipboard.writeText(copyBtn.getAttribute("data-copy") || "");
        const prev = copyBtn.textContent;
        copyBtn.textContent = t("copied");
        setTimeout(() => { copyBtn.textContent = prev; }, 1200);
        return;
      }
      const rmCh = e.target.closest(".rm-ch-btn");
      if (rmCh && state.alertConfig) {
        state.alertConfig.channels.splice(Number(rmCh.getAttribute("data-idx")), 1);
        renderChannels();
        if (state.secretHash) {
          try {
            await saveAlertConfigNow(t("ch_removed_saved"));
          } catch {}
        }
        return;
      }
      const rmSubj = e.target.closest(".rm-subj-btn");
      if (rmSubj) {
        try {
          await apiFetch(`/api/v2/authorization/subjects/${rmSubj.getAttribute("data-id")}`, {
            method: "DELETE",
            headers: authHeaders(false),
          });
          loadSettingsData();
        } catch (err) {
          alert(err.message);
        }
        return;
      }
      const delTr = e.target.closest("[data-del-tr]");
      if (delTr) {
        const id = delTr.getAttribute("data-del-tr");
        if (!id) return;
        delTr.disabled = true;
        try {
          await apiFetch(`/api/v1/treatments/${encodeURIComponent(id)}`, {
            method: "DELETE",
            headers: authHeaders(false),
          });
          state.treatments = state.treatments.filter((x) => x._id !== id && x.identifier !== id);
          renderAll();
          loadDashboard();
        } catch (err) {
          delTr.disabled = false;
          alert(err.message);
        }
      }
    });

    // Auth modal
    $("btnCloseModal").addEventListener("click", () => $("authModal").classList.add("hidden"));
    $("btnClearSecret").addEventListener("click", () => {
      state.secretHash = "";
      state.secretPlain = "";
      state.revealSecrets = false;
      state.sugerRgbDevices = [];
      state.sugerRgbTokenInfo = null;
      state.sugerRgbLoaded = false;
      localStorage.removeItem("ls_secret_sha1");
      sessionStorage.removeItem("ls_secret_session");
      applyI18n();
      $("authModal").classList.add("hidden");
      loadDashboard();
      connectWebSocket();
    });
    $("btnSaveSecret").addEventListener("click", async () => {
      const raw = $("secretInput").value.trim();
      if (!raw) return;
      const hash = await sha1Hex(raw);
      const st = $("authModalStatus");
      st.className = "status-msg";
      try {
        const res = await apiFetch("/api/v1/verifyauth", { headers: { "api-secret": hash } });
        if (res.message && res.message.message === "OK") {
          state.secretHash = hash;
          state.secretPlain = raw;
          localStorage.setItem("ls_secret_sha1", hash);
          sessionStorage.setItem("ls_secret_session", raw);
          applyI18n();
          $("authModal").classList.add("hidden");
          loadDashboard();
          connectWebSocket();
          if (state.pendingOneClickAaps) {
            state.pendingOneClickAaps = false;
            runOneClickAaps();
          } else {
            loadSettingsData();
          }
        } else {
          st.className = "status-msg err";
          st.textContent = "Invalid API_SECRET";
        }
      } catch (err) {
        st.className = "status-msg err";
        st.textContent = err.message;
      }
    });

    window.addEventListener("resize", () => {
      drawGlucoseChart();
    });
  });
})();
