(() => {
  "use strict";

  const CFG = window.YOYI_SITE_CONFIG || {
    demoUrl: "https://demo.hiyoyi.com",
    installUrl: "https://install.hiyoyi.com",
    upgradeUrl: "https://install.hiyoyi.com/upgrade/",
    repoUrl: "https://github.com/sid-luo/YOYI",
    xUrl: "https://x.com/Sid_Luo",
    deployButtonUrl: "https://deploy.workers.cloudflare.com/?url=https://github.com/sid-luo/YOYI",
  };

  const I18N = {
    zh: {
      page_title_home: "YOYI — 永久免费的 Nightscout 替代方案 · 快速安装个人云端控糖看板",
      page_title_guides: "连接与部署教程 — YOYI（免费 Nightscout 替代方案）",
      page_title_privacy: "隐私与安全说明 — YOYI（免费 Nightscout 替代方案）",
      nav_home: "概览",
      nav_guides: "连接教程",
      nav_privacy: "隐私与安全",
      nav_demo: "在线演示",
      lang_btn: "EN",
      theme_toggle_aria: "切换深岩或纸白外观",

      hero_eyebrow: "免费开源的 Nightscout 替代方案 · 兼容 API v1 / v2 / v3",
      hero_title: "极简、免费、一键部署的个人控糖看板",
      hero_lead: "无需服务器、无需 MongoDB 的轻量 Nightscout 替代方案——基于 Cloudflare 免费生态搭建，全面兼容 Nightscout 生态协议，约 1 分钟即可拥有属于自己的实时控糖站点。",
      cta_install: "快速安装",
      cta_demo: "在线体验 Demo",
      cta_guides: "查看图文教程",
      meta_free: "永久运行于 Cloudflare 免费套餐",
      meta_privacy: "数据 100% 存于你自己的账号",
      meta_license: "AGPL-3.0 开源免费",
      disc_label: "非医疗器械免责声明：",
      disc_body: "YOYI 为个人开发的开源软件，开发者不具备任何医疗及相关专业资质，本软件亦未在任何国家或地区申请或获得医疗器械认证，无法提供任何医疗建议、诊断或治疗手段。若你正在使用闭环系统，在本软件中录入碳水、临时目标等记录可能会同步并影响闭环软件的判断——这属于闭环软件自身行为，本软件不具备控制胰岛素泵或直接注射胰岛素的能力。",

      stage_caption: "点击切换 4 套内置外观（真实界面截图）",
      t_midnight: "深岩",
      t_obsidian: "纯黑",
      t_warm: "电子纸",
      t_white: "纸白",

      why_arch_title: "极度轻量，却完整承接 Nightscout 生态",
      why_arch_desc: "YOYI 是独立的开源社区项目，并非 Nightscout 官方发布。前后端从零轻量化重写，却完整保留主流 CGM 与闭环 App 的每一项关键协议能力。",
      stat_backend_val: "~311 KB",
      stat_backend_lbl: "后端核心（压缩约 68 KB）",
      stat_front_val: "缩小 38×",
      stat_front_lbl: "前端含 10 国语言（对比原版 ~24 MB）",
      stat_deploy_val: "≈ 1 分钟",
      stat_deploy_lbl: "全流程快速安装，无需服务器与命令行",
      stat_cost_val: "$0 / 月",
      stat_cost_lbl: "无需服务器、无需额外数据库与域名",

      f1_title: "免维护、免买域名，开箱即用",
      f1_desc: "直接运行在你自己的免费 Cloudflare 账号里，可直接使用免费的 pages.dev 与 workers.dev 地址，也随时支持绑定自己的域名。",
      f2_title: "数据归你所有，隐私可控",
      f2_desc: "你的每一条血糖与治疗记录都直接存入你名下独立的 Durable Object SQLite 数据库，开启私密模式后陌生人无法访问，家人可通过只读链接随时远程看糖。",
      f3_title: "全面兼容 Nightscout 生态协议",
      f3_desc: "完整支持 API v1 / v2 / v3、WebSocket 与 Socket.IO，顺滑接入 xDrip+、AndroidAPS、Loop、Trio、欧态、硅基及手表 /pebble，并内置多渠道高低糖与无数据提醒。",

      deploy_title: "两种免费一键部署方式",
      deploy_desc: "不需要懂代码或敲命令行，两种方式任选其一，数据都完全落在你自己的 Cloudflare 账号下。",
      m1_title: "快速安装站",
      m1_rec: "推荐 · 无需 GitHub",
      m1_desc: "注册好免费的 Cloudflare 账号后，打开快速安装页授权即可，约 1 分钟自动完成部署。",
      m1_b1: "无需 GitHub 账号，也不用装任何本地软件",
      m1_b2: "部署完成自动提示下载 .txt 本地备份（含网址、密码与各 App 接入信息）",
      m1_b3: "日后更新可前往升级页一键无损升级，完整保留历史数据与配置",
      m1_btn_install: "打开快速安装站",
      m1_btn_upgrade: "已有站点？无损升级",

      m2_title: "GitHub 一键部署",
      m2_desc: "适合习惯用自己 GitHub 仓库托管源码、随时同步上游更新或自行二次修改的开发者。",
      m2_b1: "点击按钮自动复制仓库到你的 GitHub 账号并部署至 Cloudflare",
      m2_b2: "自定义 Worker 名称、密码（API_SECRET）与默认血糖单位",
      m2_b3: "完整开源（AGPL-3.0），随时审计每一行代码",
      m2_btn: "Deploy to Cloudflare",
      m2_repo: "查看 GitHub 源码",

      showcase_title: "手机、桌面与日常统计，一眼清清爽爽",
      showcase_desc: "无论放在书桌当实时血糖钟、手机随身看糖，还是随时整理个人周期数据并本地导出，都克制顺手。",
      sh_mob_title: "手机自适应看板",
      sh_mob_desc: "支持添加至 iPhone / Android 主屏幕，随时随地单手查看血糖、IOB/COB 与 48 小时曲线。",
      sh_rep_title: "周期数据统计 & 本地导出",
      sh_rep_desc: "实时切换 mmol/L 与 mg/dL，支持将个人历史数据本地导出为多页 A4 PDF、CSV 表格或 Nightscout 兼容 JSON 备份。",

      eco_title: "主流控糖生态接入一览",
      eco_desc: "直接点击右侧链接，查看每款 App 的 YOYI 后台截图、手机实拍步骤图与操作动图。",
      th_app: "App / 设备",
      th_proto: "接入协议",
      th_note: "说明",
      th_guide: "教程",
      eco_xdrip_note: "一键粘贴带密码地址，同时支持上传与跟随",
      eco_aaps_note: "完整支持 Nightscout 15.0.9 与 AAPS 4.0.2 主从远程控制（QR/PIN 配对、自动签发客户端令牌与食物实时推送）",
      eco_loop_note: "完整支持血糖、闭环预测、碳水/大剂量与临时覆盖",
      eco_trio_note: "完整支持 oref1 闭环同步与防双算查询过滤",
      eco_std_note: "标准主站地址 + API_SECRET 即可直连（不要加 /api/v1/）",
      eco_cloud_note: "云端账号定时拉取（内测中）",
      eco_open: "查看图文教程 →",
      eco_beta: "内测中",

      story_title: "为什么做 YOYI？",
      story_p1: "和糖尿病共处本身就需要倾注太多精力，不该再花时间去为云服务器、数据库续费和繁琐运维操心。",
      story_p2: "我们致力于打造一款易用、稳定、免费且功能强大的开源云端 CGM 软件。",
      story_p3: "作为 Nightscout 的长期受益者，由衷感谢 Nightscout 开源社区的前辈们，并致以最诚挚的敬意。Nightscout 奠定了整个开源控糖生态的通用协议标准，多年间造福了无数糖友。",

      guides_title: "安装与 App 连接图文教程",
      guides_lead: "选择你正在使用的 App，每一步都配有 YOYI 后台对应页面、真机实拍步骤图与操作动图（点击图片可放大查看）。",
      gt_install: "快速安装",
      gt_xdrip: "xDrip+",
      gt_aaps: "AndroidAPS",
      gt_loop: "Loop",
      gt_trio: "Trio",
      gt_standard: "欧态 / 硅基 / 其他",

      gi_intro: "只需注册好免费的 Cloudflare 账号，无需 GitHub、无需命令行，三步约 1 分钟即可安装完成。",
      gi_s1: "打开快速安装站，点击「连接 Cloudflare 账号」完成官方最小权限授权。",
      gi_s2: "设置你的管理员密码（≥ 12 位，含大小写字母和数字）、默认血糖单位（mmol/L 或 mg/dL）与隐私模式，点击「一键部署」。",
      gi_s3: "部署完成后，立即点击「下载 .txt 备份文件」妥善保存你的网址、密码与各 App 接入信息，然后即可打开你的个人 YOYI 站点。",
      gi_fig1: "三步安装动态演示",

      gx_intro: "xDrip+ 支持用「一键粘贴地址」直接连接，无需分开填写密钥。",
      gx_s1: "解锁进入 YOYI「设置 → 血糖数据源」，选中第一张「xDrip+」卡片，一键复制带密钥的完整上传地址。",
      gx_s2: "在手机 xDrip+ 中打开「设置 → 云端上传 → API 上传 (REST)」，开启「启用」与「启用 v1 REST API」。",
      gx_s3: "点击「基础网址」，粘贴刚才复制的一键地址并保存即可自动开始上传。",
      gx_fig_bg: "1. YOYI 后台对应页面",
      gx_fig_steps: "2. 手机端三步实拍",
      gx_fig_gif: "3. 手机操作动图演示",

      ga_intro: "AndroidAPS（NSClientV3）通过 API v3 + 实时推送双向同步，直接使用你的主站网址与管理员密码（API_SECRET）即可开箱直连，无需额外生成令牌。",
      ga_s1: "解锁进入 YOYI「设置 → 血糖数据源 → AAPS 闭环」，直接复制主站网址与访问令牌（即 API_SECRET）。",
      ga_s2: "在 AndroidAPS 中打开「配置 → 通讯 → NSClientV3」，点设置进入配置页。",
      ga_s3: "在「Nightscout URL」填入主站网址（不要带 /api/v1/），在「Nightscout 访问令牌」弹窗中连续两遍粘贴访问令牌（API_SECRET）并保存。",
      ga_fig_bg: "1. YOYI 后台对应页面（一键复制网址与访问令牌）",
      ga_fig_steps: "2. AndroidAPS 四步实拍（含令牌两遍确认）",
      ga_fig_gif: "3. AndroidAPS 连接动图演示",

      gl_intro: "iPhone 上的 Loop 与 YOYI 通过标准 Nightscout v1 协议完整兼容，支持血糖、闭环预测、碳水/大剂量与临时覆盖。",
      gl_s1: "解锁进入 YOYI「设置 → 血糖数据源 → Loop / Trio」，复制干净的主站网址与管理员密码（API_SECRET）。",
      gl_s2: "在 Loop 中打开「设置 → 服务 → 添加服务 → Nightscout」。",
      gl_s3: "分别粘贴主站网址（不要加 /api/v1/）和 API_SECRET，点击「登录」验证通过即可开始同步。",
      gl_fig_bg: "1. YOYI 后台对应页面",
      gl_fig_steps: "2. iPhone Loop 三步实拍",
      gl_fig_gif: "3. Loop 操作动图演示",

      gtr_intro: "iPhone 上的 Trio / iAPS 与 YOYI 深度适配，完整支持 oref1 闭环同步与防外部碳水双算过滤。",
      gtr_s1: "在 YOYI「设置 → 血糖数据源 → Loop / Trio」复制主站网址与 API_SECRET。",
      gtr_s2: "在 Trio 中打开「设置 → 服务 → Nightscout」。",
      gtr_s3: "粘贴主站网址与 API_SECRET，点击「连接」并开启上传开关即可。",
      gtr_fig_steps: "1. iPhone Trio 三步实拍",
      gtr_fig_gif: "2. Trio 操作动图演示",

      gs_intro: "欧态（Ottai）、硅基动感以及其他支持 Nightscout 上传的 App，只需要干净的主站网址与 API_SECRET（无需自己拼接路径）。",
      gs_s1: "解锁进入 YOYI「设置 → 血糖数据源」，选中末位的「硅基 / 欧态 / 其他」卡片。",
      gs_s2: "分别复制干净的站点地址（例如 https://your-yoyi.pages.dev，末尾不要加 /api/v1/）和你的 API_SECRET。",
      gs_s3: "填入对应 App 的 Nightscout 上传设置并保存，几分钟内首页就会出现实时血糖曲线。",
      gs_fig_bg: "YOYI 后台对应页面（含填写防呆提示）",

      priv_title: "隐私与安全说明",
      priv_lead: "YOYI 采用个人自托管架构：我们不运营任何中心数据库，也绝不收集、存储或上传你的个人血糖数据。",
      priv_h1: "1. 数据归属与存储",
      priv_p1: "当你通过快速安装站或 GitHub 部署 YOYI 时，程序和数据库都会直接部署在你自己的 Cloudflare 账号下（使用你名下独立的 Durable Object SQLite 存储）。YOYI 官网与开发者无法查看、访问或修改你的任何血糖、饮食、胰岛素或配置数据。",
      priv_h2: "2. 快速安装站的 OAuth 授权机制",
      priv_p2: "无 Git 快速安装站采用 Cloudflare 官方 Authorization Code + PKCE 协议，仅申请完成部署所必需的 3 项最小权限：",
      priv_li1: "user-details.read：用于显示当前授权的 Cloudflare 账号列表供你选择。",
      priv_li2: "workers-scripts.admin：用于在你选定的账号中创建、部署或无损升级你的 YOYI Worker（Cloudflare 要求创建全新 Worker 需此权限）。",
      priv_li3: "page.write：用于自动创建一个独立的 *.pages.dev 入口并安全绑定至你的 YOYI Worker。",
      priv_p3: "OAuth 访问令牌仅使用高强度 AES-GCM 加密存放在有效期最长 30 分钟的 __Host- HttpOnly 会话 Cookie 中，服务器端不写入任何数据库或持久日志；部署完成后会自动立即撤销本次 OAuth 令牌。你的管理员密码（API_SECRET）仅直接写入你自己的 Worker 环境变量，安装站不保留副本。部署完成后页面提供完全可选的更新订阅，仅在你主动填写邮箱并点击订阅时保存该邮箱用于发送重要版本更新与后续新产品消息，随时可一键退订。",
      priv_h3: "3. 官网与在线演示（零追踪）",
      priv_p4: "YOYI 官网与纯静态在线 Demo 均为零后端纯静态页面，不加载任何第三方广告或统计追踪脚本，也不向任何外部服务器发送用户数据。浏览器本地 localStorage 仅用于记住你选择的外观主题与语言偏好。",
      priv_h4: "4. 非医疗器械免责声明",
      priv_p5: "YOYI 是个人开发的开源软件，遵循 AGPL-3.0 协议发布。开发者不具备任何医疗及相关专业资质，本软件亦未在任何国家或地区申请或获得医疗器械认证或审批，仅用于个人数据记录与查看，无法提供任何医疗建议、诊断或治疗手段。若你正在使用闭环系统，在本软件中录入碳水、临时目标等记录可能会同步并影响闭环软件的判断——这属于闭环软件自身行为，本软件本身不具备控制胰岛素泵或直接注射胰岛素的能力。请始终保留官方测糖手段与独立指血校验，任何治疗调整请遵医嘱。",

      foot_license: "AGPL-3.0 开源许可",
      foot_disclaimer: "YOYI 为个人开发的独立开源项目，并非 Nightscout 官方发布，未获任何国家或地区医疗器械认证，无法提供医疗建议且不具备注射胰岛素能力，请始终保留独立测糖方式。",
    },
    en: {
      page_title_home: "YOYI — Free Serverless Nightscout Alternative on Cloudflare",
      page_title_guides: "Setup & App Guides — YOYI (Nightscout Alternative)",
      page_title_privacy: "Privacy & Security — YOYI (Nightscout Alternative)",
      nav_home: "Overview",
      nav_guides: "Guides",
      nav_privacy: "Privacy",
      nav_demo: "Live Demo",
      lang_btn: "中文",
      theme_toggle_aria: "Toggle Slate or Paper White theme",

      hero_eyebrow: "Free Open-Source Nightscout Alternative · API v1 / v2 / v3",
      hero_title: "Minimal, Free, One-Click CGM Companion",
      hero_lead: "A drop-in serverless Nightscout alternative built for Cloudflare’s free tier—no VPS, no MongoDB, and no custom domain required. Deploy your own private CGM dashboard in ~1 minute.",
      cta_install: "Quick Install",
      cta_demo: "Try Live Demo",
      cta_guides: "Setup Guides",
      meta_free: "Runs on Cloudflare Free Tier",
      meta_privacy: "100% stored in your own account",
      meta_license: "Open Source · AGPL-3.0",
      disc_label: "Non-Medical Disclaimer: ",
      disc_body: "YOYI is an independently developed open-source project. The developer holds no medical qualifications, and this software is not certified or approved as a medical device in any jurisdiction. It provides no medical advice, diagnosis, or treatment. If you use a closed-loop system, logging carbs or temporary targets here may sync to and influence your loop app’s decisions—those actions are performed solely by your loop app; YOYI cannot control an insulin pump or deliver insulin.",

      stage_caption: "Click to preview all 4 calibrated themes (real screenshots)",
      t_midnight: "Slate",
      t_obsidian: "OLED Black",
      t_warm: "E-Paper",
      t_white: "Paper White",

      why_arch_title: "Radically Lightweight, Full Nightscout Protocol Fidelity",
      why_arch_desc: "YOYI is an independent open-source community project, not an official Nightscout release. Rewritten from scratch for Cloudflare’s edge while keeping complete compatibility with CGM and closed-loop apps.",
      stat_backend_val: "~311 KB",
      stat_backend_lbl: "Backend core (~68 KB gzip)",
      stat_front_val: "38× smaller",
      stat_front_lbl: "Complete 10-language UI vs ~24 MB original",
      stat_deploy_val: "~1 min",
      stat_deploy_lbl: "Guided setup—no GitHub or CLI needed",
      stat_cost_val: "$0 / mo",
      stat_cost_lbl: "No VPS, database, or domain needed",

      f1_title: "Zero Maintenance, No Custom Domain Needed",
      f1_desc: "Runs entirely inside your free Cloudflare account. Use the included pages.dev and workers.dev addresses out of the box, or bind your own domain anytime.",
      f2_title: "Your Data Stays Yours",
      f2_desc: "Every glucose reading and treatment lives in your own isolated Durable Object SQLite database. Turn on Private mode with one click and share read-only links with family.",
      f3_title: "Full Nightscout Ecosystem Compatibility",
      f3_desc: "Supports API v1/v2/v3, WebSocket, and Socket.IO—connect xDrip+, AndroidAPS, Loop, Trio, Ottai/Sibionics, and /pebble watch faces, plus multi-channel alerts.",

      deploy_title: "Two Free One-Click Ways to Deploy",
      deploy_desc: "No CLI and no server setup. Both paths deploy cleanly into your own free Cloudflare account.",
      m1_title: "Quick Web Installer",
      m1_rec: "Recommended · No GitHub",
      m1_desc: "Once your free Cloudflare account is ready, authorize and deploy directly in ~1 minute.",
      m1_b1: "No GitHub account and no local tools required",
      m1_b2: "Downloads a local .txt backup with your URL, API_SECRET, and app connection strings",
      m1_b3: "Non-destructive one-click upgrades preserve all historical data and settings",
      m1_btn_install: "Open Quick Installer",
      m1_btn_upgrade: "Upgrade Existing Site",

      m2_title: "Deploy via GitHub",
      m2_desc: "Ideal if you prefer owning a fork in your GitHub account for custom tweaks or upstream syncs.",
      m2_b1: "Clones into your GitHub account and deploys automatically via Cloudflare Builds",
      m2_b2: "Configure Worker name, strong API_SECRET, and default mg/dL or mmol/L units",
      m2_b3: "100% open source under AGPL-3.0—inspect every single line",
      m2_btn: "Deploy to Cloudflare",
      m2_repo: "View on GitHub",

      showcase_title: "Calm on Your Desk, Handy on Your Phone, Clear in Your Stats",
      showcase_desc: "Equally comfortable as an always-on bedside monitor, mobile PWA, or personal data summary with one-click local export.",
      sh_mob_title: "Responsive Mobile PWA",
      sh_mob_desc: "Add to your iPhone or Android home screen for instant glucose, IOB/COB, and 48-hour swipeable trends.",
      sh_rep_title: "Personal Stats & Local Export",
      sh_rep_desc: "Toggle mmol/L and mg/dL instantly; export your personal history locally as multi-page A4 PDFs, CSV spreadsheets, or full JSON backups.",

      eco_title: "Compatible CGM & Closed-Loop Ecosystem",
      eco_desc: "Jump directly to visual step-by-step guides with real device screenshots and animated walkthroughs.",
      th_app: "App / Device",
      th_proto: "Protocol",
      th_note: "Notes",
      th_guide: "Guide",
      eco_xdrip_note: "Single pasteable URL with embedded secret for upload & follower",
      eco_aaps_note: "Full Nightscout 15.0.9 & AAPS 4.0.2 support—direct API_SECRET setup, Master–Client remote control (QR/PIN & client tokens), and live food sync",
      eco_loop_note: "Full entries, predictions, treatments & Temporary Overrides",
      eco_trio_note: "Full oref1 loop sync with strict external-carb anti-double-count filters",
      eco_std_note: "Standard site URL + API_SECRET (do not append /api/v1/)",
      eco_cloud_note: "Scheduled cloud connector (Beta)",
      eco_open: "View guide →",
      eco_beta: "Beta",

      story_title: "Why YOYI?",
      story_p1: "Living with diabetes already demands enough daily energy—no one should have to babysit cloud servers, renew databases, or wrestle with complex ops just to see their glucose.",
      story_p2: "We are dedicated to building an easy-to-use, reliable, free, and capable open-source cloud CGM platform.",
      story_p3: "As long-time beneficiaries of Nightscout, we owe our deepest gratitude and respect to the pioneers of the Nightscout open-source community. Nightscout established the open protocol foundation for the entire DIY diabetes ecosystem and has helped countless people over the years.",

      guides_title: "Deployment & App Connection Guides",
      guides_lead: "Select your app below. Every guide pairs YOYI’s settings screen with real device screenshots and walkthrough GIFs (click any image to zoom).",
      gt_install: "Quick Deploy",
      gt_xdrip: "xDrip+",
      gt_aaps: "AndroidAPS",
      gt_loop: "Loop",
      gt_trio: "Trio",
      gt_standard: "Ottai / Sibionics / Other",

      gi_intro: "All you need is a free Cloudflare account—no GitHub and no CLI. Guided setup takes ~1 minute.",
      gi_s1: "Open the Quick Installer and authorize minimal temporary Cloudflare access.",
      gi_s2: "Choose a strong API_SECRET (≥ 12 chars with upper, lower, and digits), preferred units (mmol/L or mg/dL), and privacy mode, then click Deploy.",
      gi_s3: "Once your site is live, save the local .txt configuration backup and open your personal YOYI dashboard.",
      gi_fig1: "Three-step installation walkthrough",

      gx_intro: "xDrip+ connects with a single copy-paste URL that embeds your API secret.",
      gx_s1: "Unlock YOYI, open Settings → Glucose Data Source, pick xDrip+, and copy the one-click REST URL.",
      gx_s2: "In xDrip+, open Settings → Cloud Upload → Nightscout Sync (REST-API) and turn on Enabled + Use v1 REST API.",
      gx_s3: "Tap Base URL, paste the copied URL, and save—readings start syncing automatically.",
      gx_fig_bg: "1. Matching screen in YOYI Settings",
      gx_fig_steps: "2. Real Android xDrip+ steps",
      gx_fig_gif: "3. Walkthrough animation",

      ga_intro: "AndroidAPS (NSClientV3) syncs bidirectionally via API v3 + Socket.IO. Just paste your site URL and API_SECRET directly—no extra token generation step needed.",
      ga_s1: "In YOYI Settings → Glucose Data Source → AAPS Loop, copy your Nightscout URL and Access Token (API_SECRET).",
      ga_s2: "In AndroidAPS, open Config Builder → Synchronization → NSClientV3 and tap the settings gear.",
      ga_s3: "Enter your base URL (without /api/v1/), then enter your Access Token (API_SECRET) twice in the confirmation dialog and save.",
      ga_fig_bg: "1. YOYI Settings (ready-to-copy URL & Access Token)",
      ga_fig_steps: "2. AndroidAPS four-step walkthrough (including token confirmation)",
      ga_fig_gif: "3. AndroidAPS animated demo",

      gl_intro: "Loop on iPhone connects natively over Nightscout v1—syncing SGVs, loop predictions, carbs/boluses, and Temporary Overrides.",
      gl_s1: "In YOYI Settings → Glucose Data Source → Loop / Trio, copy your clean base URL and API_SECRET.",
      gl_s2: "In Loop, open Settings → Services → Add Service → Nightscout.",
      gl_s3: "Paste your URL (without /api/v1/) and API_SECRET, then tap Login.",
      gl_fig_bg: "1. Matching screen in YOYI Settings",
      gl_fig_steps: "2. iPhone Loop setup steps",
      gl_fig_gif: "3. Loop animated demo",

      gtr_intro: "Trio / iAPS on iPhone works seamlessly with YOYI, including oref1 sync and strict anti-double-count external carb queries.",
      gtr_s1: "Copy your base URL and API_SECRET from YOYI Settings → Glucose Data Source → Loop / Trio.",
      gtr_s2: "In Trio, open Settings → Services → Nightscout.",
      gtr_s3: "Paste your URL and API_SECRET, tap Connect, and enable uploads.",
      gtr_fig_steps: "1. iPhone Trio setup steps",
      gtr_fig_gif: "2. Trio animated demo",

      gs_intro: "Ottai, Sibionics, and other apps with standard Nightscout upload only need your clean site URL and API_SECRET.",
      gs_s1: "Unlock YOYI, open Settings → Glucose Data Source, and select the last card (Ottai / Sibionics / Other).",
      gs_s2: "Copy your clean site URL (e.g. https://your-yoyi.pages.dev without /api/v1/) and your API_SECRET.",
      gs_s3: "Paste both into your CGM app’s Nightscout settings—live glucose appears within minutes.",
      gs_fig_bg: "Matching screen in YOYI Settings",

      priv_title: "Privacy & Security",
      priv_lead: "YOYI is 100% self-hosted in your own Cloudflare account. We operate no central database and never collect, view, or retain your health data.",
      priv_h1: "1. Data Ownership & Storage",
      priv_p1: "Whether deployed via the Quick Installer or GitHub, YOYI runs exclusively inside your personal Cloudflare account using your isolated Durable Object SQLite database. Neither this website nor YOYI’s maintainers can access your glucose, treatments, or secrets.",
      priv_h2: "2. Quick Installer OAuth Scope & Lifecycle",
      priv_p2: "The optional Quick Installer uses Cloudflare’s official OAuth Authorization Code + PKCE flow and requests only the 3 minimum scopes needed to deploy:",
      priv_li1: "user-details.read: lists your authorized Cloudflare accounts so you can choose where to deploy.",
      priv_li2: "workers-scripts.admin: creates, deploys, or safely upgrades your YOYI Worker in your selected account (required by Cloudflare to create new Workers).",
      priv_li3: "page.write: creates a clean *.pages.dev entry point bound directly to your YOYI Worker.",
      priv_p3: "Access tokens are AES-GCM encrypted inside a short-lived (max 30 min) __Host- HttpOnly cookie with zero server-side persistence, and are revoked automatically as soon as deployment finishes. Your API_SECRET is written directly into your own Worker environment and never stored by the installer. After deployment, an optional newsletter box lets you subscribe to release and product updates—your email is only stored if you actively choose to subscribe, and every email supports one-click unsubscribe.",
      priv_h3: "3. Website & Live Demo (Zero Tracking)",
      priv_p4: "This website and the static Live Demo are 100% static assets with zero third-party analytics, ads, or external CDNs. Browser localStorage is only used locally to remember your chosen theme and language.",
      priv_h4: "4. Non-Medical Disclaimer",
      priv_p5: "YOYI is an independently developed open-source project released under AGPL-3.0. The developer holds no medical qualifications, and this software is not certified or approved as a medical device in any jurisdiction. It is for personal logging and viewing only and provides no medical advice, diagnosis, or treatment. If you use a closed-loop system, logging carbs or temporary targets here may sync to and influence your loop app’s decisions—those actions are performed solely by your loop app; YOYI cannot control an insulin pump or deliver insulin. Always maintain independent blood glucose measurement and consult your healthcare provider for dosing decisions.",

      foot_license: "Open Source · AGPL-3.0",
      foot_disclaimer: "YOYI is an independently developed open-source project, not an official Nightscout release. Not a certified medical device, provides no medical advice, and cannot deliver insulin—always keep independent glucose testing.",
    },
  };

  function detectLang() {
    try {
      const saved = localStorage.getItem("yoyi_site_lang");
      if (saved === "zh" || saved === "en") return saved;
    } catch {}
    const langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"];
    for (const l of langs) {
      if (String(l).toLowerCase().startsWith("zh")) return "zh";
    }
    return "en";
  }

  function detectTheme() {
    try {
      const saved = localStorage.getItem("yoyi_site_theme");
      if (saved === "midnight" || saved === "white") return saved;
    } catch {}
    return "midnight";
  }

  let lang = detectLang();
  let theme = detectTheme();
  let stageTheme = "midnight";
  let deploymentCount = null;
  const pageKind = document.body.getAttribute("data-page") || "home";
  const assetPrefix = pageKind === "home" ? "./assets" : "../assets";
  const ASSET_VER = "20261227d";

  function withAssetVer(url) {
    if (!url) return url;
    return url.includes("?") ? url : `${url}?v=${ASSET_VER}`;
  }

  const STAGE_IMG = {
    zh: {
      midnight: withAssetVer(`${assetPrefix}/screenshots/dashboard-midnight.png`),
      obsidian: withAssetVer(`${assetPrefix}/screenshots/dashboard-obsidian.png`),
      warm: withAssetVer(`${assetPrefix}/screenshots/dashboard-warm.png`),
      white: withAssetVer(`${assetPrefix}/screenshots/dashboard-white.png`),
    },
    en: {
      midnight: withAssetVer(`${assetPrefix}/screenshots/dashboard-en-midnight.png`),
      obsidian: withAssetVer(`${assetPrefix}/screenshots/dashboard-en-obsidian.png`),
      warm: withAssetVer(`${assetPrefix}/screenshots/dashboard-en-warm.png`),
      white: withAssetVer(`${assetPrefix}/screenshots/dashboard-en-white.png`),
    },
  };

  function applyLinks() {
    document.querySelectorAll("[data-href]").forEach((a) => {
      const key = a.getAttribute("data-href");
      if (key && CFG[key]) a.setAttribute("href", CFG[key]);
    });
  }

  function applyTheme(next) {
    theme = next === "white" ? "white" : "midnight";
    document.documentElement.setAttribute("data-theme", theme);
    const meta = document.getElementById("themeColorMeta");
    if (meta) meta.setAttribute("content", theme === "white" ? "#ffffff" : "#111317");
    try { localStorage.setItem("yoyi_site_theme", theme); } catch {}
  }

  function updateStageImage(instant = false) {
    const img = document.getElementById("stageImg");
    if (!img) return;
    const targetSrc = STAGE_IMG[lang][stageTheme];
    document.querySelectorAll("#stageSeg .seg-btn").forEach((b) => {
      const active = b.getAttribute("data-stage") === stageTheme;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
    if (img.getAttribute("src") === targetSrc) return;
    if (instant) {
      img.setAttribute("src", targetSrc);
      return;
    }
    img.classList.add("fading");
    setTimeout(() => {
      img.setAttribute("src", targetSrc);
      img.onload = () => img.classList.remove("fading");
      setTimeout(() => img.classList.remove("fading"), 220);
    }, 90);
  }

  function updateLocaleImages() {
    document.querySelectorAll("img[data-src-zh][data-src-en]").forEach((img) => {
      const raw = lang === "zh" ? img.getAttribute("data-src-zh") : img.getAttribute("data-src-en");
      const next = withAssetVer(raw);
      if (next && img.getAttribute("src") !== next) img.setAttribute("src", next);
    });
    updateStageImage(true);
  }

  function renderDeployStat() {
    const el = document.getElementById("heroDeployStat");
    const textEl = document.getElementById("heroDeployStatText");
    if (!el || !textEl) return;
    if (!Number.isSafeInteger(deploymentCount) || deploymentCount <= 0) {
      el.classList.add("hidden");
      textEl.textContent = "";
      return;
    }
    const formatted = new Intl.NumberFormat(lang === "zh" ? "zh-CN" : "en-US").format(deploymentCount);
    const strong = document.createElement("strong");
    strong.textContent = formatted;
    textEl.textContent = "";
    if (lang === "zh") {
      textEl.append("已帮助 ", strong, " 位朋友成功部署 YOYI 啦！");
    } else {
      textEl.append("Helped ", strong, deploymentCount === 1 ? " friend deploy YOYI!" : " friends deploy YOYI!");
    }
    el.classList.remove("hidden");
  }

  async function loadDeploymentStats() {
    if (pageKind !== "home" || !document.getElementById("heroDeployStat")) return;
    const base = typeof CFG.statsUrl === "string" && CFG.statsUrl
      ? CFG.statsUrl
      : `${String(CFG.installUrl || "https://install.hiyoyi.com").replace(/\/+$/, "")}/api/stats`;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 4000) : null;
    try {
      const res = await fetch(base, {
        method: "GET",
        mode: "cors",
        credentials: "omit",
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (data && data.ok === true && Number.isSafeInteger(data.deploymentCount) && data.deploymentCount > 0) {
        deploymentCount = data.deploymentCount;
        renderDeployStat();
      }
    } catch {
      // Silently ignore network/timeout errors to keep homepage pristine
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  function applyLang(next) {
    lang = next === "zh" ? "zh" : "en";
    const dict = I18N[lang];
    document.documentElement.setAttribute("lang", lang === "zh" ? "zh-CN" : "en");
    const titleKey = `page_title_${pageKind}`;
    if (dict[titleKey]) document.title = dict[titleKey];
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const k = el.getAttribute("data-i18n");
      if (k && dict[k] !== undefined) el.textContent = dict[k];
    });
    document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
      const k = el.getAttribute("data-i18n-aria");
      if (k && dict[k] !== undefined) el.setAttribute("aria-label", dict[k]);
    });
    updateLocaleImages();
    renderDeployStat();
    try { localStorage.setItem("yoyi_site_lang", lang); } catch {}
  }

  function initGuidesTabs() {
    const tabs = document.querySelectorAll(".guide-tab[data-guide]");
    if (!tabs.length) return;
    const activate = (id, pushHash = false) => {
      const valid = Array.from(tabs).some((b) => b.getAttribute("data-guide") === id);
      const target = valid ? id : "install";
      tabs.forEach((b) => {
        const on = b.getAttribute("data-guide") === target;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      document.querySelectorAll(".guide-pane[data-pane]").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-pane") === target);
      });
      if (pushHash && location.hash !== `#${target}`) {
        history.replaceState(null, "", `#${target}`);
      }
    };
    tabs.forEach((b) => b.addEventListener("click", () => activate(b.getAttribute("data-guide"), true)));
    window.addEventListener("hashchange", () => activate(location.hash.replace(/^#/, ""), false));
    activate(location.hash.replace(/^#/, "") || "install", false);
  }

  function initLightbox() {
    const box = document.getElementById("lightbox");
    const boxImg = document.getElementById("lightboxImg");
    if (!box || !boxImg) return;
    const close = () => box.classList.add("hidden");
    document.addEventListener("click", (e) => {
      const img = e.target.closest("img[data-zoom]");
      if (!img) return;
      boxImg.src = img.currentSrc || img.src;
      boxImg.alt = img.alt || "";
      box.classList.remove("hidden");
    });
    box.addEventListener("click", close);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  }

  document.addEventListener("DOMContentLoaded", () => {
    applyLinks();
    applyTheme(theme);
    applyLang(lang);

    document.getElementById("btnLang")?.addEventListener("click", () => applyLang(lang === "zh" ? "en" : "zh"));
    document.getElementById("btnTheme")?.addEventListener("click", () => applyTheme(theme === "midnight" ? "white" : "midnight"));
    document.getElementById("stageSeg")?.addEventListener("click", (e) => {
      const btn = e.target.closest(".seg-btn[data-stage]");
      if (!btn) return;
      stageTheme = btn.getAttribute("data-stage") || "midnight";
      updateStageImage(false);
    });

    initGuidesTabs();
    initLightbox();
    loadDeploymentStats();
  });
})();
