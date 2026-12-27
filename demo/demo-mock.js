/**
 * YOYI — 100% Client-Side Static Demo Engine
 * Zero backend, zero database, zero Cloudflare quota usage.
 * Intercepts /api/*, /ws, and CSV export in browser memory; resets cleanly on refresh.
 */
(() => {
  "use strict";

  const DEMO_SECRET = "YoyiDemo2026";
  const NOW0 = Date.now();

  // Always start fresh & locked on page load for the unlock ritual
  try {
    localStorage.removeItem("ls_secret_sha1");
    sessionStorage.removeItem("ls_secret_session");
    sessionStorage.removeItem("ls_view_token");
  } catch {}

  const DEMO_I18N = {
    "zh-CN": {
      badge: "演示模式",
      tipTitle: "纯静态在线演示",
      tipBody: "所有血糖数据与操作均在你的浏览器内存中运行，不连接真实服务器。你可以随意切换主题、语言、曲线，或点击「解锁」体验完整后台，刷新页面即恢复初始状态。",
      tipUnlock: "点此解锁体验后台",
      tipLock: "重新锁定",
      modalNote: "演示模式已预填密码（输入任意内容均可），直接点击「验证并解锁」体验完整后台。",
      resetBtn: "重置演示数据",
    },
    "zh-TW": {
      badge: "展示模式",
      tipTitle: "純靜態線上展示",
      tipBody: "所有血糖資料與操作皆在瀏覽器記憶體中執行，無需後端。可自由切換主題、語言，或點選「解鎖」體驗完整後台，重新整理即恢復初始狀態。",
      tipUnlock: "解鎖體驗後台",
      tipLock: "重新鎖定",
      modalNote: "展示模式已預填密碼（輸入任意內容皆可），直接點擊「驗證並解鎖」即可體驗。",
      resetBtn: "重設展示資料",
    },
    en: {
      badge: "Demo",
      tipTitle: "Interactive Static Demo",
      tipBody: "Everything runs locally in your browser with simulated CGM data—zero servers involved. Explore themes, zoom the chart, or click Unlock to try the full settings & logs. Refresh anytime to reset.",
      tipUnlock: "Unlock full demo",
      tipLock: "Lock demo",
      modalNote: "Demo secret pre-filled (any text works). Click Verify & Unlock to explore all features.",
      resetBtn: "Reset demo",
    },
    ja: {
      badge: "デモ",
      tipTitle: "インタラクティブ静的デモ",
      tipBody: "すべてのデータと操作はブラウザ内のメモリで動作します。テーマ切替やグラフ操作、「ロック解除」から管理画面全体をお試しいただけます（再読み込みで初期化）。",
      tipUnlock: "ロック解除して試す",
      tipLock: "ロックする",
      modalNote: "デモ用シークレット入力済み（任意の文字で可）。「確認して解除」をクリックしてください。",
      resetBtn: "リセット",
    },
    ko: {
      badge: "데모",
      tipTitle: "정적 인터랙티브 데모",
      tipBody: "모든 데이터와 작업은 브라우저 메모리에서만 실행됩니다. 테마, 그래프 조작 또는 '잠금 해제'를 눌러 전체 설정을 체험해 보세요(새로고침 시 초기화).",
      tipUnlock: "잠금 해제 체험",
      tipLock: "다시 잠그기",
      modalNote: "데모 비밀번호가 미리 입력되어 있습니다. 바로 잠금 해제를 눌러 전체 기능을 체험하세요.",
      resetBtn: "데모 초기화",
    },
    de: {
      badge: "Demo",
      tipTitle: "Interaktive statische Demo",
      tipBody: "Alle Daten laufen rein lokal im Browser. Teste Themes, Diagramm-Zoom oder klicke auf Entsperren für alle Funktionen. Neuladen setzt alles zurück.",
      tipUnlock: "Demo entsperren",
      tipLock: "Sperren",
      modalNote: "Demo-Passwort ist vorausgefüllt (beliebiger Text funktioniert). Einfach auf Entsperren klicken.",
      resetBtn: "Zurücksetzen",
    },
    fr: {
      badge: "Démo",
      tipTitle: "Démo statique interactive",
      tipBody: "Toutes les données tournent localement dans votre navigateur. Explorez les thèmes, le graphique ou cliquez sur Déverrouiller pour tout tester. Rechargez pour réinitialiser.",
      tipUnlock: "Déverrouiller la démo",
      tipLock: "Verrouiller",
      modalNote: "Mot de passe de démo pré-rempli. Cliquez simplement sur Déverrouiller pour tout tester.",
      resetBtn: "Réinitialiser",
    },
    es: {
      badge: "Demo",
      tipTitle: "Demo estática interactiva",
      tipBody: "Todo se ejecuta localmente en tu navegador con datos simulados. Explora temas, gráficos o pulsa Desbloquear para probar toda la configuración. Recarga para reiniciar.",
      tipUnlock: "Desbloquear demo",
      tipLock: "Bloquear",
      modalNote: "Clave de demo prellenada. Pulsa Verificar y desbloquear para probar todo.",
      resetBtn: "Reiniciar",
    },
    "pt-BR": {
      badge: "Demo",
      tipTitle: "Demo estática interativa",
      tipBody: "Tudo roda localmente no seu navegador com dados simulados. Explore temas, gráficos ou clique em Desbloquear para testar tudo. Recarregue para reiniciar.",
      tipUnlock: "Desbloquear demo",
      tipLock: "Bloquear",
      modalNote: "Senha de demo preenchida. Clique em Verificar e desbloquear para explorar tudo.",
      resetBtn: "Reiniciar",
    },
    ru: {
      badge: "Демо",
      tipTitle: "Интерактивная статическая демо-версия",
      tipBody: "Все данные работают локально в браузере без сервера. Пробуйте темы, график или нажмите «Разблокировать» для доступа ко всем настройкам. Обновление сбросит изменения.",
      tipUnlock: "Разблокировать демо",
      tipLock: "Заблокировать",
      modalNote: "Демо-пароль уже заполнен. Просто нажмите «Разблокировать» для полного доступа.",
      resetBtn: "Сбросить",
    },
  };

  function getLangKey() {
    let lang = "";
    try { lang = localStorage.getItem("ls_lang") || ""; } catch {}
    if (!lang) {
      const nav = (navigator.language || "en").toLowerCase();
      if (nav.startsWith("zh-tw") || nav.startsWith("zh-hk") || nav.startsWith("zh-hant")) lang = "zh-TW";
      else if (nav.startsWith("zh")) lang = "zh-CN";
      else if (nav.startsWith("ja")) lang = "ja";
      else if (nav.startsWith("ko")) lang = "ko";
      else if (nav.startsWith("de")) lang = "de";
      else if (nav.startsWith("fr")) lang = "fr";
      else if (nav.startsWith("es")) lang = "es";
      else if (nav.startsWith("pt")) lang = "pt-BR";
      else if (nav.startsWith("ru")) lang = "ru";
      else lang = "en";
    }
    return DEMO_I18N[lang] ? lang : "en";
  }
  function dt(key) {
    const pack = DEMO_I18N[getLangKey()] || DEMO_I18N.en;
    return pack[key] || DEMO_I18N.en[key] || "";
  }

  // ---------- Synthetic 72-hour natural multi-day CGM dataset ----------
  function buildInitialEntries(nowMs) {
    const entries = [];
    for (let i = 0; i < 864; i += 1) {
      const t = nowMs - i * 300_000;
      const hr = (((t / 3_600_000) - new Date(t).getTimezoneOffset() / 60) % 24 + 24) % 24;
      const dayIdx = Math.floor(i / 288); // 0=today, 1=yesterday, 2=2d ago
      let sgv;
      if (dayIdx === 0) {
        const mealB = 32 * Math.exp(-Math.pow((hr - 8.6) / 1.15, 2));
        const mealL = 38 * Math.exp(-Math.pow((hr - 13.2) / 1.25, 2));
        const mealD = 36 * Math.exp(-Math.pow((hr - 19.6) / 1.2, 2));
        sgv = Math.round(Math.max(78, Math.min(176, 97 + mealB + mealL + mealD + Math.sin(i / 24) * 5)));
      } else if (dayIdx === 1) {
        const mealB = 56 * Math.exp(-Math.pow((hr - 10.3) / 1.35, 2));
        const mealL = 62 * Math.exp(-Math.pow((hr - 15.1) / 1.45, 2));
        const mealD = 52 * Math.exp(-Math.pow((hr - 21.8) / 1.4, 2));
        const nightWave = 16 * Math.exp(-Math.pow((hr - 3.5) / 2.2, 2));
        sgv = Math.round(Math.max(74, Math.min(184, 92 + mealB + mealL + mealD + nightWave + Math.cos(i / 20) * 6)));
      } else {
        const mealB = 44 * Math.exp(-Math.pow((hr - 7.4) / 1.2, 2));
        const mealL = 24 * Math.exp(-Math.pow((hr - 12.0) / 1.3, 2));
        const snack = 54 * Math.exp(-Math.pow((hr - 17.2) / 1.35, 2));
        const mealD = 32 * Math.exp(-Math.pow((hr - 23.0) / 1.5, 2));
        const nightWave = 30 * Math.exp(-Math.pow((hr - 1.5) / 1.8, 2));
        sgv = Math.round(Math.max(72, Math.min(180, 96 + mealB + mealL + snack + mealD + nightWave + Math.sin(i / 16) * 5)));
      }
      const prev = i > 0 ? entries[i - 1].sgv : sgv;
      const d = sgv - prev;
      const direction = d > 10 ? "SingleUp" : d > 5 ? "FortyFiveUp" : d < -10 ? "SingleDown" : d < -5 ? "FortyFiveDown" : "Flat";
      entries.push({
        _id: `demo-e-${i}`,
        type: "sgv",
        sgv,
        date: t,
        dateString: new Date(t).toISOString(),
        direction,
        device: "YOYI-Demo-CGM",
      });
    }
    entries[0].sgv = 101;
    entries[0].direction = "Flat";
    entries[1].sgv = 100;
    entries[2].sgv = 99;
    entries[3].sgv = 100;
    return entries;
  }

  function buildInitialTreatments(nowMs) {
    return [
      {
        _id: "demo-t-1",
        eventType: "Meal Bolus",
        carbs: 42,
        insulin: 3.5,
        mills: nowMs - 115 * 60_000,
        created_at: new Date(nowMs - 115 * 60_000).toISOString(),
        enteredBy: "AAPS",
        notes: "Lunch",
      },
      {
        _id: "demo-t-2",
        eventType: "Carb Correction",
        carbs: 15,
        mills: nowMs - 310 * 60_000,
        created_at: new Date(nowMs - 310 * 60_000).toISOString(),
        enteredBy: "YOYI Web",
      },
    ];
  }

  const db = {
    entries: buildInitialEntries(NOW0),
    treatments: buildInitialTreatments(NOW0),
    privacyMode: "public",
    maintenance: { devicestatusAutoPrune: true, devicestatusRetentionDays: 90 },
    alertConfig: {
      enabled: true,
      rapidEnabled: true,
      rapidDeltaMgdl: 27,
      staleEnabled: true,
      urgentLow: 65,
      low: 80,
      high: 180,
      urgentHigh: 270,
      staleWarnMins: 15,
      cooldownMins: 15,
      channels: [
        { name: "Demo Bark", type: "bark", url: "https://api.day.app/demo-device-key" },
      ],
    },
    subjects: [
      {
        id: "demo-sub-family",
        name: "Family",
        roles: ["readable"],
        accessToken: "family-demo8k2m9p4x",
        notes: "Read-only share link",
      },
      {
        id: "demo-sub-srgb",
        name: "Suger RGB",
        roles: ["readable"],
        accessToken: "sugerrgb-demo7a9c2e4f",
        notes: "suger-rgb-lamp",
      },
    ],
    sugerRgbDevices: [
      {
        deviceId: "3c0f02d01e01",
        name: "Suger RGB (D01E01)",
        variant: "matrix8x8",
        fw: "2.0.0",
        rev: 1,
        online: true,
        firstSeenMs: NOW0 - 3 * 3600_000,
        lastSeenMs: NOW0 - 15_000,
        config: {
          displayStyle: 2,
          unitMode: 0,
          sceneEnabled: true,
          dayAlertOnly: true,
          daySnoozeMin: 15,
          nightEnabled: true,
          nightStartMin: 1350,
          nightEndMin: 450,
          nightBehavior: 1,
          nightSnoozeMin: 30,
          tzOffsetMin: Math.max(-720, Math.min(840, -new Date().getTimezoneOffset())),
        },
      },
    ],
    connectorConfig: {
      provider: "none",
      region: "global",
      username: "",
      intervalMins: 5,
      enabled: false,
      hasPassword: false,
    },
    snoozedUntil: 0,
    nextId: 100,
  };

  // ---------- Live WebSocket hub (100% local in-memory) ----------
  const liveSockets = new Set();
  function broadcastWs(payload) {
    const raw = JSON.stringify(payload);
    for (const sock of liveSockets) {
      if (sock.readyState === 1) sock._deliver(raw);
    }
  }

  class DemoWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0; // CONNECTING
      this._listeners = { open: [], message: [], close: [], error: [] };
      liveSockets.add(this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1; // OPEN
        const evt = { type: "open" };
        if (typeof this.onopen === "function") this.onopen(evt);
        this._listeners.open.forEach((fn) => fn(evt));
      }, 60);
    }
    addEventListener(type, fn) {
      if (this._listeners[type]) this._listeners[type].push(fn);
    }
    removeEventListener(type, fn) {
      if (!this._listeners[type]) return;
      this._listeners[type] = this._listeners[type].filter((f) => f !== fn);
    }
    send(data) {
      if (data === "ping") this._deliver("pong");
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      liveSockets.delete(this);
      const evt = { type: "close", code: 1000 };
      if (typeof this.onclose === "function") this.onclose(evt);
      this._listeners.close.forEach((fn) => fn(evt));
    }
    _deliver(data) {
      const evt = { type: "message", data };
      if (typeof this.onmessage === "function") this.onmessage(evt);
      this._listeners.message.forEach((fn) => fn(evt));
    }
  }
  DemoWebSocket.CONNECTING = 0;
  DemoWebSocket.OPEN = 1;
  DemoWebSocket.CLOSING = 2;
  DemoWebSocket.CLOSED = 3;
  window.WebSocket = DemoWebSocket;

  // ---------- Domain helpers ----------
  function computeIobCob() {
    const now = Date.now();
    let iob = 0.85;
    let cob = 16;
    for (const tr of db.treatments) {
      const ageMin = (now - (tr.mills || Date.parse(tr.created_at || "") || now)) / 60_000;
      if (ageMin < 0 || ageMin > 240) continue;
      if (tr._id === "demo-t-1" || tr._id === "demo-t-2") continue;
      if (Number(tr.insulin) > 0) iob += Number(tr.insulin) * Math.max(0, 1 - ageMin / 240);
      if (Number(tr.carbs) > 0) cob += Number(tr.carbs) * Math.max(0, 1 - ageMin / 180);
    }
    return { iob: Number(iob.toFixed(2)), cob: Math.round(cob) };
  }

  function buildProperties() {
    const latest = db.entries[0];
    const prev = db.entries[1] || latest;
    const diff = latest.sgv - prev.sgv;
    const elapsedMins = Math.max(1, Math.round((Date.now() - latest.date) / 60_000));
    const { iob, cob } = computeIobCob();
    const base = latest.sgv;
    const pred = [base, base + 1, base + 2, base + 3, base + 3, base + 4, base + 3, base + 2, base + 1, base, base - 1, base - 1];
    return {
      bgnow: { sgvs: [latest], mills: latest.date, last: latest.sgv, mean: latest.sgv },
      delta: {
        absolute: diff,
        elapsedMins: 5,
        interpolated: false,
        mean5MinsAgo: prev.sgv,
        mgdl: diff,
        scaled: Number((diff / 18.0182).toFixed(1)),
        display: `${diff >= 0 ? "+" : ""}${(diff / 18.0182).toFixed(1)}`,
        previous: { sgv: prev.sgv, mills: prev.date },
      },
      direction: { value: latest.direction, label: latest.direction, entity: "&rarr;" },
      timeago: { mills: latest.date, mins: elapsedMins, display: `${elapsedMins}m`, level: 0 },
      iob: { iob, basaliob: 0.25, activity: 0.012, source: "OpenAPS", display: iob.toFixed(2), displayLine: `IOB: ${iob.toFixed(2)}U` },
      cob: { cob, source: "OpenAPS", display: cob, displayLine: `COB: ${cob}g` },
      openaps: {
        display: `Enacted ${elapsedMins}m`,
        level: 0,
        mills: latest.date,
        status: { label: "Enacted", timestamp: latest.date, reason: `COB: ${cob}, Dev: +0.2` },
        suggested: {
          bg: base,
          eventualBG: base + 3,
          rate: 0.9,
          duration: 30,
          predBGs: { IOB: pred, ZT: pred.map((v) => v - 3) },
          timestamp: new Date(latest.date).toISOString(),
        },
        enacted: { bg: base, rate: 0.9, duration: 30, received: true, timestamp: new Date(latest.date).toISOString() },
      },
      pump: {
        display: "148U · 92%",
        data: {
          reservoir: { value: 148, display: "148U" },
          battery: { value: 92, display: "92%" },
          clock: new Date(latest.date).toISOString(),
        },
      },
      upbat: { min: 88, display: "88%", level: 0 },
      profile: { current: "Daytime", display: "Daytime", dia: 6 },
      cage: { found: false },
      sage: { found: false },
      iage: { found: false },
      dbsize: { bytes: 482_000, display: "0.46 MiB" },
    };
  }

  function buildReport(days) {
    const d = [7, 14, 30, 90].includes(days) ? days : 14;
    const now = Date.now();
    const seed = d === 7 ? 0 : d === 14 ? 1 : d === 30 ? 2 : 3;
    const inRange = Number((90.8 - seed * 1.1).toFixed(1));
    const lowPct = Number((1.4 + seed * 0.2).toFixed(1));
    const vLow = Number((0.2 + (seed > 1 ? 0.1 : 0)).toFixed(1));
    const vHigh = Number((0.8 + seed * 0.2).toFixed(1));
    const highPct = Number(Math.max(0, 100 - inRange - lowPct - vLow - vHigh).toFixed(1));
    const meanMgdl = Number((113.4 + seed * 1.9).toFixed(1));
    const sdMgdl = Number((21.6 + seed * 1.1).toFixed(1));
    const cvPct = Number(((sdMgdl / meanMgdl) * 100).toFixed(1));
    const gmiPct = Number((3.31 + 0.02392 * meanMgdl).toFixed(2));
    const agp = Array.from({ length: 24 }, (_, hour) => {
      const peak =
        (26 + seed * 2) * Math.exp(-Math.pow((hour - 9) / 1.4, 2)) +
        (33 + seed * 2) * Math.exp(-Math.pow((hour - 13.5) / 1.5, 2)) +
        (29 + seed * 2) * Math.exp(-Math.pow((hour - 20) / 1.4, 2));
      const p50 = Math.round(97 + peak);
      return {
        hour,
        count: d * 12,
        p5: p50 - 20 - seed,
        p25: p50 - 11,
        p50,
        p75: p50 + 13,
        p95: p50 + 27 + seed * 2,
      };
    });

    // Reflect user-logged treatments today in day 0
    const todayStr = new Date(now).toISOString().slice(0, 10);
    let extraCarbs = 0;
    let extraInsulin = 0;
    for (const tr of db.treatments) {
      if (tr._id === "demo-t-1" || tr._id === "demo-t-2") continue;
      extraCarbs += Number(tr.carbs) || 0;
      extraInsulin += Number(tr.insulin) || 0;
    }

    const dailyCount = Math.min(d, 90);
    const daily = Array.from({ length: dailyCount }, (_, i) => {
      const dtObj = new Date(now - i * 86_400_000);
      const date = dtObj.toISOString().slice(0, 10);
      const m = 110 + ((i + seed) % 4) * 4;
      const tir = Number((92.6 - ((i + seed) % 4) * 1.7).toFixed(1));
      const carbs = 148 + ((i + seed) % 3) * 16 + (date === todayStr ? Math.round(extraCarbs) : 0);
      const ins = Number((25.8 + ((i + seed) % 3) * 1.9 + (date === todayStr ? extraInsulin : 0)).toFixed(1));
      return {
        date,
        count: 286,
        meanMgdl: m,
        meanMmol: Number((m / 18.0182).toFixed(1)),
        minMgdl: 74 + (i % 2) * 4,
        maxMgdl: 166 + (i % 3) * 8,
        tirPct: tir,
        lowPct: 1.4,
        highPct: Number(Math.max(0, 100 - tir - 1.4).toFixed(1)),
        totalCarbs: carbs,
        totalInsulin: ins,
      };
    });

    return {
      fromMs: now - d * 86_400_000,
      toMs: now,
      days: d,
      readingCount: d * 284,
      activePct: Number((98.9 - seed * 0.2).toFixed(1)),
      meanMgdl,
      meanMmol: Number((meanMgdl / 18.0182).toFixed(1)),
      sdMgdl,
      cvPct,
      gmiPct,
      thresholds: { veryLow: 54, low: 70, high: 180, veryHigh: 250 },
      tir: { veryLowPct: vLow, lowPct, inRangePct: inRange, highPct, veryHighPct: vHigh },
      agp,
      daily,
    };
  }

  function buildQuota() {
    const retention = db.maintenance.devicestatusRetentionDays;
    const writes = retention <= 30 ? 1580 : 1640;
    const writesPct = Number(((writes / 100_000) * 100).toFixed(2));
    return {
      storage: {
        dbBytes: 482_304,
        dbMib: 0.46,
        freeLimitBytes: 5 * 1024 * 1024 * 1024,
        pctOfFreeLimit: 0.01,
        devicestatusAvgBytes: 1420,
        counts: {
          entries: 12480 + db.entries.length,
          treatments: 410 + db.treatments.length,
          devicestatus: retention <= 30 ? 8600 : 14200,
        },
      },
      last24h: {
        entries: 288,
        treatments: 14 + Math.max(0, db.treatments.length - 2),
        devicestatus: 288,
        estimatedDailyRowsWritten: writes,
        estimatedDailyRowsWrittenPct: writesPct,
        estimatedDailyRequests: 842,
        estimatedDailyRequestsPct: 0.84,
        projectedAnnualStorageMib: retention <= 30 ? 14.2 : 28.6,
      },
      liveWindow: {
        requests: 42,
        alarms: 1,
        rowsWritten: 126,
        rowsRead: 68,
        rowsWrittenPct: 0.13,
        rowsReadPct: 0.001,
        avgWritesPerRequest: 3.0,
        avgReadsPerRequest: 1.6,
      },
      maintenance: {
        config: { ...db.maintenance },
      },
    };
  }

  function hasAdminAuth(reqHeaders) {
    if (!reqHeaders) return false;
    const get = (k) => {
      if (typeof reqHeaders.get === "function") return reqHeaders.get(k);
      for (const [hk, hv] of Object.entries(reqHeaders)) {
        if (hk.toLowerCase() === k.toLowerCase()) return hv;
      }
      return null;
    };
    return Boolean(get("api-secret") || get("authorization"));
  }

  function jsonRes(body, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  async function readJsonBody(init) {
    if (!init || !init.body) return {};
    try { return JSON.parse(typeof init.body === "string" ? init.body : await new Response(init.body).text()); }
    catch { return {}; }
  }

  // ---------- Intercept window.fetch ----------
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const rawUrl = typeof input === "string" ? input : (input && input.url) || "";
    let u;
    try { u = new URL(rawUrl, location.href); } catch { return nativeFetch(input, init); }
    const p = u.pathname;
    const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();

    if (u.origin !== location.origin) {
      return nativeFetch(input, init);
    }

    // Rewrite /locales/*.json to relative ./locales/*.json so GitHub Pages subpaths work seamlessly
    if (p.startsWith("/locales/")) {
      return nativeFetch(`.${p}${u.search}`, init);
    }

    if (p === "/healthz") {
      return jsonRes({
        status: "ok",
        engine: "yoyi",
        version: "20261227",
        storage: "demo-memory",
      });
    }

    if (!p.startsWith("/api/") && p !== "/pebble") {
      return nativeFetch(input, init);
    }

    const isAdmin = hasAdminAuth(init && init.headers);
    const hasToken = Boolean(u.searchParams.get("token"));

    // Verify auth (accept any non-empty hash in Demo mode with subtle 150ms tactile delay)
    if (p === "/api/v1/verifyauth") {
      await new Promise((r) => setTimeout(r, 150));
      if (!isAdmin) return jsonRes({ status: 401, message: "Unauthorized" }, 401);
      return jsonRes({
        status: 200,
        message: {
          message: "OK",
          permission: "admin",
          canRead: true,
          canWrite: true,
          isAdmin: true,
          rolefound: "admin",
        },
      });
    }

    if (p === "/api/v1/status.json") {
      const canRead = db.privacyMode === "public" || isAdmin || hasToken;
      return jsonRes({
        status: "ok",
        name: "yoyi",
        version: "15.0.9-yoyi",
        serverTime: new Date().toISOString(),
        serverTimeEpoch: Date.now(),
        apiEnabled: true,
        careportalEnabled: true,
        settings: {
          units: "mmol",
          customTitle: "YOYI",
          thresholds: { bgHigh: 180, bgTargetTop: 180, bgTargetBottom: 70, bgLow: 55 },
        },
        authorized: {
          canRead,
          canWrite: isAdmin,
          isAdmin,
          role: isAdmin ? "admin" : canRead ? "readable" : "denied",
        },
        privacyMode: db.privacyMode,
        authDefaultRoles: db.privacyMode === "private" ? "denied" : "readable",
      });
    }

    // Enforce realistic Private mode preview when locked!
    if (db.privacyMode === "private" && !isAdmin && !hasToken) {
      return jsonRes({ status: 401, message: "Unauthorized (Private mode)" }, 401);
    }

    if (p === "/api/v2/authorization/request") {
      return jsonRes({ token: "demo.jwt.token", sub: "admin", iat: Math.floor(Date.now() / 1000) });
    }

    if (p.startsWith("/api/v2/properties")) {
      return jsonRes(buildProperties());
    }

    if (p.startsWith("/api/v1/entries")) {
      const since = Number(u.searchParams.get("find[date][$gte]") || 0);
      const before = Number(u.searchParams.get("find[date][$lt]") || 0);
      const count = Number(u.searchParams.get("count") || 1500);
      const list = db.entries
        .filter((e) => (!since || e.date >= since) && (!before || e.date < before))
        .slice(0, count);
      return jsonRes(list);
    }

    if (p.startsWith("/api/v1/profile")) {
      return jsonRes([
        {
          _id: "demo-profile-1",
          defaultProfile: "Daytime",
          startDate: new Date(NOW0 - 14 * 86_400_000).toISOString(),
          mills: NOW0 - 14 * 86_400_000,
          units: "mmol/L",
          enteredBy: "YOYI Demo",
          store: {
            Daytime: {
              dia: 6,
              carbratio: [{ time: "00:00", value: 12 }],
              sens: [{ time: "00:00", value: 2.8 }],
              basal: [{ time: "00:00", value: 0.85 }],
              target_low: [{ time: "00:00", value: 5.5 }],
              target_high: [{ time: "00:00", value: 6.2 }],
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
              units: "mmol/L",
            },
          },
        },
      ]);
    }

    if (p.startsWith("/api/v1/treatments")) {
      if (method === "GET") {
        const since = Number(u.searchParams.get("find[mills][$gte]") || 0);
        const until = Number(u.searchParams.get("find[mills][$lte]") || 0);
        const before = Number(u.searchParams.get("find[mills][$lt]") || 0);
        const count = Number(u.searchParams.get("count") || 2000);
        const list = db.treatments
          .filter((t) => {
            const ms = t.mills || 0;
            return (!since || ms >= since) && (!until || ms <= until) && (!before || ms < before);
          })
          .slice(0, count);
        return jsonRes(list);
      }
      if (method === "POST") {
        const body = await readJsonBody(init);
        const items = Array.isArray(body) ? body : [body];
        const saved = items.map((item) => {
          const mills = item.mills || (item.created_at ? Date.parse(item.created_at) : Date.now()) || Date.now();
          const doc = {
            ...item,
            _id: `demo-t-${++db.nextId}`,
            mills,
            created_at: new Date(mills).toISOString(),
            enteredBy: item.enteredBy || "YOYI Web",
          };
          db.treatments.unshift(doc);
          return doc;
        });
        db.treatments.sort((a, b) => (b.mills || 0) - (a.mills || 0));
        broadcastWs({ type: "dataUpdate", treatments: saved, properties: buildProperties() });
        return jsonRes(Array.isArray(body) ? saved : saved[0]);
      }
      if (method === "DELETE") {
        const id = decodeURIComponent(p.split("/").pop() || "");
        const before = db.treatments.length;
        db.treatments = db.treatments.filter((t) => t._id !== id);
        broadcastWs({ type: "delete", colName: "treatments", identifier: id, properties: buildProperties() });
        return jsonRes({ ok: 1, n: before - db.treatments.length });
      }
    }

    if (p === "/api/v2/reports/summary") {
      const fromParam = Number(u.searchParams.get("from") || 0);
      const toParam = Number(u.searchParams.get("to") || 0);
      if (fromParam > 0 && toParam > fromParam) {
        const spanDays = Math.max(1, Math.min(90, Math.round((toParam - fromParam) / 86_400_000)));
        const rep = buildReport(spanDays);
        rep.fromMs = fromParam;
        rep.toMs = toParam;
        rep.days = spanDays;
        return jsonRes(rep);
      }
      const days = Number(u.searchParams.get("days") || 14);
      return jsonRes(buildReport(days));
    }

    if (p === "/api/v2/notifications") {
      return jsonRes({ alerts: [], snoozedUntil: db.snoozedUntil });
    }
    if (p === "/api/v2/notifications/ack") {
      db.snoozedUntil = Date.now() + 30 * 60_000;
      return jsonRes({ ok: true, snoozedUntil: db.snoozedUntil });
    }
    if (p === "/api/v2/notifications/config") {
      if (method === "PUT") {
        const body = await readJsonBody(init);
        db.alertConfig = { ...db.alertConfig, ...body };
      }
      return jsonRes(db.alertConfig);
    }
    if (p === "/api/v2/notifications/test") {
      await new Promise((r) => setTimeout(r, 220));
      const chs = db.alertConfig.channels || [];
      return jsonRes({
        ok: true,
        results: chs.map((c) => ({ name: c.name, ok: true })),
      });
    }

    if (p === "/api/v2/system/privacy") {
      if (method === "PUT") {
        const body = await readJsonBody(init);
        if (body.mode === "private" || body.mode === "public") db.privacyMode = body.mode;
      }
      return jsonRes({
        mode: db.privacyMode,
        authDefaultRoles: db.privacyMode === "private" ? "denied" : "readable",
      });
    }

    if (p === "/api/v2/system/quota") {
      return jsonRes(buildQuota());
    }

    if (p === "/api/v2/system/maintenance") {
      if (method === "PUT") {
        const body = await readJsonBody(init);
        db.maintenance = { ...db.maintenance, ...body };
      }
      return jsonRes({ ok: true, ...db.maintenance });
    }

    if (p.startsWith("/api/v1/yoyi/suger-rgb")) {
      if (!isAdmin) return jsonRes({ status: 401, code: "unauthorized", message: "Admin auth required" }, 401);
      const findSrgbSubj = () =>
        db.subjects.find((s) => s.notes === "suger-rgb-lamp" && Array.isArray(s.roles) && s.roles.includes("readable") && !s.roles.includes("admin")) || null;
      const toTokInfo = (s) => s ? {
        subjectId: s.id,
        name: s.name,
        roles: [...s.roles],
        token: s.accessToken,
        connectUrl: `${location.origin}/?token=${encodeURIComponent(s.accessToken)}`,
      } : null;

      if (p === "/api/v1/yoyi/suger-rgb/devices" && method === "GET") {
        const tokInfo = toTokInfo(findSrgbSubj());
        return jsonRes({
          status: "ok",
          maxDevices: 16,
          hasToken: Boolean(tokInfo),
          tokenInfo: tokInfo,
          devices: db.sugerRgbDevices.map((d) => ({ ...d, config: { ...d.config } })),
        });
      }
      if (p === "/api/v1/yoyi/suger-rgb/token" && method === "POST") {
        const body = await readJsonBody(init);
        const rotate = body && body.rotate === true;
        let subj = findSrgbSubj();
        let created = false;
        let rotated = false;
        if (!subj || rotate) {
          if (subj && rotate) {
            db.subjects = db.subjects.filter((s) => s.id !== subj.id);
            rotated = true;
          }
          const rand = Math.random().toString(16).slice(2, 10).padEnd(8, "0");
          subj = {
            id: `demo-sub-${++db.nextId}`,
            name: "Suger RGB",
            roles: ["readable"],
            accessToken: `sugerrgb-demo${rand}`,
            notes: "suger-rgb-lamp",
          };
          db.subjects.push(subj);
          created = true;
        }
        return jsonRes({ status: "ok", ...toTokInfo(subj), created, rotated });
      }
      const devMatch = /^\/api\/v1\/yoyi\/suger-rgb\/devices\/([0-9a-f]{12})$/.exec(p);
      if (devMatch) {
        const devId = devMatch[1];
        const idx = db.sugerRgbDevices.findIndex((d) => d.deviceId === devId);
        if (idx < 0) return jsonRes({ status: 404, code: "device_not_found", message: "Device not found" }, 404);
        if (method === "PUT") {
          const body = await readJsonBody(init);
          const dev = db.sugerRgbDevices[idx];
          const nextName = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 48) : dev.name;
          let configChanged = false;
          if (body.config && typeof body.config === "object") {
            const nextCfg = { ...dev.config, ...body.config, dayAlertOnly: true, nightBehavior: 1 };
            configChanged = JSON.stringify(nextCfg) !== JSON.stringify(dev.config);
            if (configChanged) {
              dev.config = nextCfg;
              dev.rev += 1;
            }
          }
          dev.name = nextName;
          return jsonRes({
            status: "ok",
            device: { ...dev, config: { ...dev.config } },
            configChanged,
            pushed: configChanged && Boolean(dev.online),
          });
        }
        if (method === "DELETE") {
          db.sugerRgbDevices.splice(idx, 1);
          return jsonRes({ ok: true, removed: 1, deviceId: devId });
        }
      }
      return jsonRes({ status: 404, code: "not_found", message: "Unknown Suger RGB demo endpoint" }, 404);
    }

    if (p.startsWith("/api/v2/authorization/subjects")) {
      if (method === "GET") return jsonRes(db.subjects);
      if (method === "POST") {
        const body = await readJsonBody(init);
        const slug = String(body.name || "token").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10) || "token";
        const rand = Math.random().toString(36).slice(2, 10);
        const created = {
          id: `demo-sub-${++db.nextId}`,
          name: body.name || "Token",
          roles: Array.isArray(body.roles) ? body.roles : ["readable"],
          accessToken: `${slug}-demo${rand}`,
          notes: body.notes || "",
        };
        db.subjects.push(created);
        return jsonRes(created);
      }
      if (method === "DELETE") {
        const id = decodeURIComponent(p.split("/").pop() || "");
        db.subjects = db.subjects.filter((s) => s.id !== id);
        return jsonRes({ ok: true });
      }
    }

    if (p === "/api/v2/connectors/config") {
      if (method === "PUT") {
        const body = await readJsonBody(init);
        db.connectorConfig = { ...db.connectorConfig, ...body, hasPassword: Boolean(body.password || db.connectorConfig.hasPassword) };
      }
      return jsonRes(db.connectorConfig);
    }
    if (p === "/api/v2/connectors/sync") {
      await new Promise((r) => setTimeout(r, 260));
      return jsonRes({ ok: true, fetched: 12, inserted: 0 });
    }

    if (p === "/api/v2/migration/probe") {
      await new Promise((r) => setTimeout(r, 260));
      const body = await readJsonBody(init);
      if (!body || !String(body.sourceSecret || "").trim()) {
        return jsonRes({ status: 400, error: "missing_source_secret", message: "Source API_SECRET is required" }, 400);
      }
      return jsonRes({ ok: true, name: "Nightscout Demo", version: "15.0.9", units: "mmol", authorized: true });
    }
    if (p === "/api/v2/migration/pull-batch") {
      await new Promise((r) => setTimeout(r, 220));
      const body = await readJsonBody(init);
      const col = body.collection || "entries";
      const counts = { profile: 1, treatments: 48, devicestatus: 120, entries: 500 };
      const fetched = counts[col] || 20;
      return jsonRes({ ok: true, collection: col, fetched, inserted: fetched, deduplicated: 0, done: true, nextBeforeMs: null });
    }

    return jsonRes({ ok: true });
  };

  // ---------- Demo Badge (top-right subtle pill) & Unlock Ritual Helper ----------
  function injectDemoStyles() {
    if (document.getElementById("yoyiDemoStyle")) return;
    const style = document.createElement("style");
    style.id = "yoyiDemoStyle";
    style.textContent = `
      .demo-pill-wrap{position:relative;display:inline-flex;align-items:center;}
      .demo-pill{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:999px;border:1px solid var(--border,rgba(128,128,128,.26));background:transparent;color:var(--muted,#666);font-size:12px;font-weight:500;letter-spacing:.01em;cursor:pointer;transition:border-color .15s,color .15s,background .15s;white-space:nowrap;}
      .demo-pill:hover,.demo-pill[aria-expanded="true"]{border-color:var(--text,#111);color:var(--text,#111);}
      .demo-pill-dot{width:6px;height:6px;border-radius:50%;background:#f59e0b;flex-shrink:0;}
      .demo-pop{position:absolute;top:calc(100% + 8px);right:0;width:290px;max-width:calc(100vw - 24px);padding:14px 16px;border-radius:14px;background:var(--surface,#fff);color:var(--text,#111);border:1px solid var(--border,rgba(128,128,128,.24));box-shadow:0 14px 36px rgba(0,0,0,.18);z-index:220;font-size:12.5px;line-height:1.55;}
      .demo-pop.hidden{display:none;}
      .demo-pop-title{font-weight:600;font-size:13px;margin-bottom:6px;display:flex;align-items:center;gap:6px;}
      .demo-pop-body{color:var(--muted,#666);margin:0 0 12px;}
      .demo-pop-actions{display:flex;gap:8px;justify-content:flex-end;}
      .demo-auth-note{margin:-4px 0 12px;padding:8px 10px;border-radius:8px;background:rgba(245,158,11,.10);border:1px solid rgba(245,158,11,.28);color:var(--text,#111);font-size:12px;line-height:1.45;}
      @media (max-width: 520px){
        .demo-pill{height:28px;padding:0 8px;font-size:11.5px;gap:5px;}
      }
      @media print{
        .demo-pill-wrap{display:none!important;}
      }
    `;
    document.head.appendChild(style);
  }

  function mountDemoUI() {
    injectDemoStyles();
    const toolbar = document.querySelector(".toolbar");
    if (toolbar && !document.getElementById("demoPillWrap")) {
      const wrap = document.createElement("div");
      wrap.id = "demoPillWrap";
      wrap.className = "demo-pill-wrap";
      wrap.innerHTML = `
        <button id="btnDemoPill" class="demo-pill" type="button" aria-haspopup="true" aria-expanded="false">
          <span class="demo-pill-dot" aria-hidden="true"></span>
          <span id="demoPillText"></span>
        </button>
        <div id="demoPop" class="demo-pop hidden" role="dialog">
          <div class="demo-pop-title"><span class="demo-pill-dot" aria-hidden="true"></span><span id="demoPopTitle"></span></div>
          <p id="demoPopBody" class="demo-pop-body"></p>
          <div class="demo-pop-actions">
            <button id="btnDemoReset" class="btn btn-sm" type="button"></button>
            <button id="btnDemoAction" class="btn btn-primary btn-sm" type="button"></button>
          </div>
        </div>
      `;
      toolbar.insertBefore(wrap, toolbar.firstChild);

      const pillBtn = document.getElementById("btnDemoPill");
      const pop = document.getElementById("demoPop");
      const closePop = () => {
        pop.classList.add("hidden");
        pillBtn.setAttribute("aria-expanded", "false");
      };
      pillBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const open = pop.classList.contains("hidden");
        syncDemoLabels();
        pop.classList.toggle("hidden", !open);
        pillBtn.setAttribute("aria-expanded", open ? "true" : "false");
      });
      document.addEventListener("click", (e) => {
        if (!wrap.contains(e.target)) closePop();
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closePop();
      });
      document.getElementById("btnDemoReset").addEventListener("click", () => location.reload());
      document.getElementById("btnDemoAction").addEventListener("click", () => {
        closePop();
        const authBtn = document.getElementById("btnAuth");
        if (authBtn) authBtn.click();
      });
    }

    // Inject gentle demo hint into the real Unlock modal & pre-fill demo secret on open
    const modal = document.getElementById("authModal");
    const secretInput = document.getElementById("secretInput");
    if (modal && secretInput && !document.getElementById("demoAuthNote")) {
      const note = document.createElement("div");
      note.id = "demoAuthNote";
      note.className = "demo-auth-note";
      secretInput.parentNode.insertBefore(note, secretInput);

      const observer = new MutationObserver(() => {
        if (!modal.classList.contains("hidden")) {
          syncDemoLabels();
          if (!secretInput.value) {
            secretInput.value = DEMO_SECRET;
            secretInput.select();
          }
        }
      });
      observer.observe(modal, { attributes: true, attributeFilter: ["class"] });
    }

    // Re-sync demo pill copy whenever user changes language
    const selLang = document.getElementById("selLang");
    if (selLang) selLang.addEventListener("change", () => setTimeout(syncDemoLabels, 60));

    syncDemoLabels();
  }

  function syncDemoLabels() {
    const isUnlocked = Boolean(localStorage.getItem("ls_secret_sha1"));
    const set = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };
    set("demoPillText", dt("badge"));
    set("demoPopTitle", dt("tipTitle"));
    set("demoPopBody", dt("tipBody"));
    set("btnDemoReset", dt("resetBtn"));
    set("btnDemoAction", isUnlocked ? dt("tipLock") : dt("tipUnlock"));
    set("demoAuthNote", dt("modalNote"));
  }

  // Gentle live heartbeat pulse every 25s so the chart feels alive without drifting wildly
  let pulseStep = 0;
  setInterval(() => {
    pulseStep += 1;
    const latest = db.entries[0];
    if (!latest) return;
    const wave = [101, 102, 101, 100, 99, 100][pulseStep % 6];
    latest.sgv = wave;
    latest.date = Date.now() - 45_000;
    latest.dateString = new Date(latest.date).toISOString();
    broadcastWs({ type: "dataUpdate", entries: [latest], properties: buildProperties() });
  }, 25_000);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountDemoUI);
  } else {
    mountDemoUI();
  }
})();
