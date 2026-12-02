/**
 * Oracle 19c Multitenant TDE // Exadata Interview & Operations Lab
 * Zero-dependency ES6+ application logic for offline file:// execution.
 */
(function () {
  "use strict";

  const STORAGE_KEY = "exadata_19c_multitenant_tde_study_state_v1";
  const DATA = window.TDE_CURRICULUM;

  if (!DATA) {
    document.getElementById("mainContent").innerHTML =
      '<div class="card callout-crimson"><strong>Dataset load error:</strong> Ensure <code>data/tde_curriculum.js</code> loads before <code>app.js</code>.</div>';
    return;
  }

  // Persistent state with safe localStorage wrapper
  function loadSavedState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_err) {
      // Ignore storage access restrictions under strict browser privacy policies
    }
    return {};
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        theme: state.theme,
        reviewedQuestions: state.reviewedQuestions,
        solvedLabs: state.solvedLabs,
        cardConfidence: state.cardConfidence
      }));
    } catch (_err) {
      // Safe fallback
    }
  }

  const saved = loadSavedState();

  const state = {
    activeModule: "architecture", // architecture | interview | incidents | flashcards
    theme: saved.theme || "dark",
    searchQuery: "",

    // Module 1 state
    activeStageIdx: 0,

    // Module 2 state
    iqCategory: "All",
    iqDifficulty: "All",
    iqStatusFilter: "All",
    iqDrillId: null,
    reviewedQuestions: saved.reviewedQuestions || {},
    revealedAnswers: {},
    revealedFollowUps: {},
    revealedFollowUpAnswers: {},
    timers: {}, // { [id]: { remaining, running } }

    // Module 3 state
    activeLabIdx: 0,
    solvedLabs: saved.solvedLabs || {},
    labQuizSelections: {},
    revealedRecovery: {},

    // Module 4 state
    m4SubTab: "cards", // cards | cheatsheet | runbooks
    cardConfidence: saved.cardConfidence || {}, // { [id]: 1 | 2 | 3 }
    cardWeakOnly: false,
    cardOrder: DATA.flashcards.map((c) => c.id),
    cardCursor: 0,
    cardFlipped: false
  };

  let activeTimerInterval = null;

  // DOM helpers
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function escapeHtml(str) {
    if (str === null || str === undefined) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatSeconds(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  function copyToClipboard(text, buttonEl) {
    const markCopied = () => {
      if (!buttonEl) return;
      const orig = buttonEl.textContent;
      buttonEl.textContent = "Copied!";
      buttonEl.classList.add("copied");
      setTimeout(() => {
        buttonEl.textContent = orig;
        buttonEl.classList.remove("copied");
      }, 1400);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(markCopied).catch(() => fallbackCopy(text, markCopied));
    } else {
      fallbackCopy(text, markCopied);
    }
  }

  function fallbackCopy(text, onDone) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      onDone();
    } catch (_e) {
      // Ignore if blocked
    }
    document.body.removeChild(ta);
  }

  function renderCodeBlock(label, code, lang = "sql") {
    const id = "cb_" + Math.random().toString(36).slice(2, 9);
    return `
      <div class="code-block-wrap">
        <div class="code-block-header">
          <span>${escapeHtml(label)} · ${escapeHtml(lang.toUpperCase())}</span>
          <button class="copy-btn" type="button" data-copy-target="${id}">Copy</button>
        </div>
        <pre class="code-pre" id="${id}">${escapeHtml(code)}</pre>
      </div>
    `;
  }

  function applyTheme(theme) {
    state.theme = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", state.theme);
    const lbl = $("#themeToggleLabel");
    if (lbl) lbl.textContent = state.theme === "dark" ? "Light Mode" : "Dark Mode";
    const metaTheme = $('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", state.theme === "dark" ? "#0e1422" : "#ffffff");
    saveState();
  }

  function updateSidebarMetrics() {
    const totalIQ = DATA.interviewQuestions.length;
    const doneIQ = Object.keys(state.reviewedQuestions).filter((k) => state.reviewedQuestions[k]).length;

    const totalLabs = DATA.incidentLabs.length;
    const doneLabs = Object.keys(state.solvedLabs).filter((k) => state.solvedLabs[k]).length;

    const totalCards = DATA.flashcards.length;
    const masteredCards = Object.keys(state.cardConfidence).filter((k) => state.cardConfidence[k] === 3).length;

    const totalAll = totalIQ + totalLabs + totalCards;
    const doneAll = doneIQ + doneLabs + masteredCards;
    const pct = totalAll > 0 ? Math.round((doneAll / totalAll) * 100) : 0;

    $("#navCountInterview").textContent = `${doneIQ}/${totalIQ}`;
    $("#navCountLabs").textContent = `${doneLabs}/${totalLabs}`;
    $("#navCountCards").textContent = `${masteredCards}/${totalCards}`;
    $("#readinessPct").textContent = `${pct}%`;
    $("#readinessBar").style.width = `${pct}%`;
    $("#readinessDetail").textContent = `${doneAll} / ${totalAll} mastered`;
  }

  function clearTimerTick() {
    if (activeTimerInterval) {
      clearInterval(activeTimerInterval);
      activeTimerInterval = null;
    }
  }

  function ensureTimerTick() {
    const anyRunning = Object.values(state.timers).some((t) => t.running && t.remaining > 0);
    if (!anyRunning) {
      clearTimerTick();
      return;
    }
    if (activeTimerInterval) return;

    activeTimerInterval = setInterval(() => {
      let changed = false;
      Object.keys(state.timers).forEach((qid) => {
        const t = state.timers[qid];
        if (t.running && t.remaining > 0) {
          t.remaining -= 1;
          if (t.remaining <= 0) {
            t.remaining = 0;
            t.running = false;
          }
          changed = true;
          const readout = document.querySelector(`[data-timer-readout="${qid}"]`);
          if (readout) {
            readout.textContent = formatSeconds(t.remaining);
            readout.classList.toggle("warn", t.remaining > 0 && t.remaining <= 30);
            readout.classList.toggle("expired", t.remaining === 0);
          }
        }
      });
      if (changed && !Object.values(state.timers).some((t) => t.running)) {
        clearTimerTick();
        if (state.activeModule === "interview") renderInterview();
      }
    }, 1000);
  }

  function matchesSearch(text) {
    const q = state.searchQuery.trim().toLowerCase();
    if (!q) return true;
    return String(text).toLowerCase().includes(q);
  }

  // =========================================================================
  // MODULE 1: Architecture & Deployment Walkthrough
  // =========================================================================
  function renderTopologySvg(stage) {
    const isActive = (nodeId) => stage.activeNodes.includes(nodeId);
    const linkClass = (linkId, kind = "active") =>
      stage.activeLinks.includes(linkId) ? `topo-link ${kind}` : "topo-link";

    const nodeClass = (nodeId, special = "active") =>
      isActive(nodeId) ? `topo-node ${special}` : "topo-node";

    return `
      <svg class="topology-svg" viewBox="0 0 920 355" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Exadata 19c Multitenant TDE Topology Diagram">
        <defs>
          <marker id="arrowBlue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
          </marker>
          <marker id="arrowViolet" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#a78bfa" />
          </marker>
          <marker id="arrowGreen" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981" />
          </marker>
        </defs>

        <!-- Primary RAC Cluster -->
        <g class="${nodeClass("pri-rac")}" data-jump-stage="0" style="cursor:pointer;">
          <rect class="node-box" x="20" y="20" width="270" height="128" rx="10"></rect>
          <text class="node-title" x="36" y="44">PRIMARY EXADATA RAC (FINCORE_P)</text>
          <text class="node-sub" x="36" y="63">FINCORE1 / FINCORE2 (19c CDB=YES)</text>
          <text class="node-sub" x="36" y="80">CDB$ROOT (1) + PDB_PAYMENTS (3)</text>
          <text class="node-sub" x="36" y="96">PDB_WEALTH (4) + PDB_RISK (5)</text>
          <text class="node-sub" x="36" y="114">SPFILE: WALLET_ROOT + TDE_CONFIG</text>
          <text class="node-sub" x="36" y="132">CONTAINER = ALL · C##TDE_CUSTODIAN</text>
        </g>

        <!-- Primary Shared Storage -->
        <g class="${nodeClass("pri-storage")}" data-jump-stage="1" style="cursor:pointer;">
          <rect class="node-box" x="20" y="206" width="270" height="122" rx="10"></rect>
          <text class="node-title" x="36" y="230">PRIMARY SHARED KEYSTORE (ASM / ACFS)</text>
          <text class="node-sub" x="36" y="250">United: $WALLET_ROOT/tde/ewallet.p12</text>
          <text class="node-sub" x="36" y="267">Isolated: $WALLET_ROOT/&lt;GUID&gt;/tde/</text>
          <text class="node-sub" x="36" y="285">Standard cwallet.sso (Omit LOCAL)</text>
          <text class="node-sub" x="36" y="303">Unique KEY_ID per CON_ID in United</text>
        </g>

        <!-- Oracle Key Vault Cluster (Top Center) -->
        <g class="${nodeClass("okv-cluster", "active-okv")}" data-jump-stage="3" style="cursor:pointer;">
          <rect class="node-box" x="342" y="20" width="236" height="114" rx="10"></rect>
          <text class="node-title" x="358" y="44">ORACLE KEY VAULT (HA PAIR)</text>
          <text class="node-sub" x="358" y="64">OKV Primary (RW) &lt;-&gt; Standby (RO)</text>
          <text class="node-sub" x="358" y="82">Virtual Wallet: FINCORE_TDE_WALLET</text>
          <text class="node-sub" x="358" y="100">KMIP/TLS Port 5696 + Persistent Cache</text>
          <text class="node-sub" x="358" y="118">Auto-syncs CDB &amp; new PDB KEY_IDs</text>
        </g>

        <!-- Exadata Storage Cells (Bottom Center) -->
        <g class="${nodeClass("exadata-cells", "active-cell")}" data-jump-stage="4" style="cursor:pointer;">
          <rect class="node-box" x="342" y="206" width="236" height="122" rx="10"></rect>
          <text class="node-title" x="358" y="230">EXADATA STORAGE CELLS (cell01..03)</text>
          <text class="node-sub" x="358" y="250">Smart Scan Offload (AES-NI Hardware)</text>
          <text class="node-sub" x="358" y="267">Scoped PDB TS Key over RoCE/IB RDS</text>
          <text class="node-sub" x="358" y="285">Decrypt -&gt; HCC Decompress -&gt; Filter</text>
          <text class="node-sub" x="358" y="303">COMPATIBLE &gt;= 11.2.0.2 Required</text>
        </g>

        <!-- Standby RAC Cluster -->
        <g class="${nodeClass("sby-rac")}" data-jump-stage="2" style="cursor:pointer;">
          <rect class="node-box" x="630" y="20" width="270" height="128" rx="10"></rect>
          <text class="node-title" x="646" y="44">PHYSICAL STANDBY RAC (FINCORE_S)</text>
          <text class="node-sub" x="646" y="63">FINCORS1 &amp; 2 (exa2dbadm01 / 02)</text>
          <text class="node-sub" x="646" y="80">RFS -&gt; SRL -&gt; MRP0 (CDB/PDB Apply)</text>
          <text class="node-sub" x="646" y="96">Redo sends per-CON_ID KEY_ID ONLY</text>
          <text class="node-sub" x="646" y="114">New PDB/Rekey miss =&gt; ORA-28374</text>
          <text class="node-sub" x="646" y="132">ADG READ ONLY WITH APPLY</text>
        </g>

        <!-- Standby Shared Storage -->
        <g class="${nodeClass("sby-storage")}" data-jump-stage="2" style="cursor:pointer;">
          <rect class="node-box" x="630" y="206" width="270" height="122" rx="10"></rect>
          <text class="node-title" x="646" y="230">STANDBY SHARED KEYSTORE</text>
          <text class="node-sub" x="646" y="250">ASM:  +DATA/FINCORE_S/wallet/tde/</text>
          <text class="node-sub" x="646" y="267">ACFS: /acfs_tde/FINCORE_S/wallet/tde/</text>
          <text class="node-sub" x="646" y="285">Sync BEFORE MRP0 hits rekey / new PDB</text>
          <text class="node-sub" x="646" y="303">STANDBY_FILE_MANAGEMENT = AUTO</text>
        </g>

        <!-- Connectors -->
        <!-- Primary RAC <-> Primary Keystore -->
        <path class="${linkClass("link-pri-wallet")}" d="M 155 148 L 155 206" marker-end="url(#arrowBlue)" />

        <!-- Primary RAC <-> OKV -->
        <path class="${linkClass("link-pri-okv", "active-okv")}" d="M 290 76 L 342 76" marker-end="url(#arrowViolet)" />

        <!-- Standby RAC <-> OKV -->
        <path class="${linkClass("link-sby-okv", "active-okv")}" d="M 630 76 L 578 76" marker-end="url(#arrowViolet)" />

        <!-- Primary RAC <-> Data Guard Standby -->
        <path class="${linkClass("link-dg-redo")}" d="M 290 128 C 365 178, 555 178, 630 128" marker-end="url(#arrowBlue)" />
        <text x="460" y="176" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="10">Data Guard Redo Stream (Per-CON_ID KEY_ID Marker Only)</text>

        <!-- Standby RAC <-> Standby Keystore -->
        <path class="${linkClass("link-sby-wallet")}" d="M 765 148 L 765 206" marker-end="url(#arrowBlue)" />

        <!-- Primary RAC <-> Exadata Cells -->
        <path class="${linkClass("link-pri-cells", "active-cell")}" d="M 290 138 L 342 254" marker-end="url(#arrowGreen)" />
      </svg>
    `;
  }

  function renderUnitedVsIsolatedCard() {
    const uvi = DATA.unitedVsIsolated;
    if (!uvi) return "";

    return `
      <section class="card mode-compare-card" aria-label="United Mode vs Isolated Mode Architecture">
        <div class="mode-compare-head">
          <div>
            <h2 style="margin:0; font-size:17px;">${escapeHtml(uvi.title)}</h2>
            <p style="margin:3px 0 0; font-size:12.5px; color:var(--text-secondary);">${escapeHtml(uvi.subtitle)}</p>
          </div>
          <span class="badge badge-emerald">19c Multitenant Core Architecture</span>
        </div>

        <div class="mode-split-grid">
          <!-- United Mode Visual Box -->
          <div class="mode-arch-box united">
            <div class="mode-arch-header">
              <h3 class="mode-arch-title">${escapeHtml(uvi.united.modeName)}</h3>
              <span class="badge badge-emerald">${escapeHtml(uvi.united.badge)}</span>
            </div>
            <div class="mode-svg-wrap">
              <svg class="mode-svg" viewBox="0 0 420 195" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="United Mode Keystore Diagram">
                <rect x="12" y="10" width="90" height="44" rx="6" fill="#131c2e" stroke="#38bdf8" stroke-width="1.5"/>
                <text x="57" y="29" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="11" font-weight="700">CDB$ROOT</text>
                <text x="57" y="44" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="9">MODE: NONE</text>

                <rect x="114" y="10" width="92" height="44" rx="6" fill="#131c2e" stroke="#10b981" stroke-width="1.5"/>
                <text x="160" y="29" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="10.5" font-weight="700">PDB_PAYMENTS</text>
                <text x="160" y="44" text-anchor="middle" fill="#6ee7b7" font-family="monospace" font-size="9">MODE: UNITED</text>

                <rect x="218" y="10" width="90" height="44" rx="6" fill="#131c2e" stroke="#10b981" stroke-width="1.5"/>
                <text x="263" y="29" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="10.5" font-weight="700">PDB_WEALTH</text>
                <text x="263" y="44" text-anchor="middle" fill="#6ee7b7" font-family="monospace" font-size="9">MODE: UNITED</text>

                <rect x="320" y="10" width="88" height="44" rx="6" fill="#131c2e" stroke="#10b981" stroke-width="1.5"/>
                <text x="364" y="29" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="10.5" font-weight="700">PDB_RISK</text>
                <text x="364" y="44" text-anchor="middle" fill="#6ee7b7" font-family="monospace" font-size="9">MODE: UNITED</text>

                <path d="M 57 54 L 160 100 M 160 54 L 185 100 M 263 54 L 235 100 M 364 54 L 260 100" stroke="#10b981" stroke-width="1.8" fill="none"/>

                <rect x="30" y="100" width="360" height="82" rx="8" fill="#112a24" stroke="#10b981" stroke-width="2"/>
                <text x="210" y="122" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="11.5" font-weight="700">SINGLE SHARED CDB KEYSTORE ($WALLET_ROOT/tde or OKV)</text>
                <text x="210" y="141" text-anchor="middle" fill="#cbd5e1" font-family="monospace" font-size="9.5">ewallet.p12 + cwallet.sso  |  OKV: FINCORE_TDE_WALLET</text>
                <text x="210" y="158" text-anchor="middle" fill="#6ee7b7" font-family="monospace" font-size="9.5">Contains distinct MEKs: KEY_ID(1) · KEY_ID(3) · KEY_ID(4) · KEY_ID(5)</text>
                <text x="210" y="173" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="9">Managed via CDB$ROOT with CONTAINER = ALL</text>
              </svg>
            </div>
            <ul class="bullet-list" style="font-size:12.5px; color:var(--text-secondary);">
              <li><strong>Path:</strong> <code>${escapeHtml(uvi.united.storagePath)}</code></li>
              <li><strong>Config:</strong> ${escapeHtml(uvi.united.configScope)}</li>
              <li><strong>Lifecycle:</strong> ${escapeHtml(uvi.united.lifecycleScope)}</li>
              <li><strong>OKV Fit:</strong> ${escapeHtml(uvi.united.okvMapping)}</li>
            </ul>
          </div>

          <!-- Isolated Mode Visual Box -->
          <div class="mode-arch-box isolated">
            <div class="mode-arch-header">
              <h3 class="mode-arch-title">${escapeHtml(uvi.isolated.modeName)}</h3>
              <span class="badge badge-violet">${escapeHtml(uvi.isolated.badge)}</span>
            </div>
            <div class="mode-svg-wrap">
              <svg class="mode-svg" viewBox="0 0 420 195" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Isolated Mode Keystore Diagram">
                <rect x="14" y="10" width="108" height="44" rx="6" fill="#131c2e" stroke="#38bdf8" stroke-width="1.5"/>
                <text x="68" y="29" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="11" font-weight="700">CDB$ROOT</text>
                <text x="68" y="44" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="9">MODE: NONE</text>

                <rect x="134" y="10" width="118" height="44" rx="6" fill="#131c2e" stroke="#10b981" stroke-width="1.5"/>
                <text x="193" y="29" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="10.5" font-weight="700">PDB_PAYMENTS</text>
                <text x="193" y="44" text-anchor="middle" fill="#6ee7b7" font-family="monospace" font-size="9">MODE: UNITED</text>

                <rect x="274" y="10" width="132" height="44" rx="6" fill="#201a38" stroke="#a78bfa" stroke-width="1.8"/>
                <text x="340" y="29" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="10.5" font-weight="700">PDB_WEALTH</text>
                <text x="340" y="44" text-anchor="middle" fill="#c4b5fd" font-family="monospace" font-size="9">MODE: ISOLATED</text>

                <path d="M 68 54 L 110 100 M 193 54 L 155 100" stroke="#10b981" stroke-width="1.8" fill="none"/>
                <path d="M 340 54 L 340 100" stroke="#a78bfa" stroke-width="2.2" fill="none"/>

                <rect x="14" y="100" width="234" height="82" rx="8" fill="#131c2e" stroke="#38bdf8" stroke-width="1.5"/>
                <text x="131" y="122" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="10.5" font-weight="700">ROOT UNITED KEYSTORE</text>
                <text x="131" y="140" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="9">$WALLET_ROOT/tde/</text>
                <text x="131" y="157" text-anchor="middle" fill="#6ee7b7" font-family="monospace" font-size="9">Holds KEY_ID(1) &amp; KEY_ID(3)</text>
                <text x="131" y="172" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="8.5">CONTAINER = ALL skips isolated PDBs</text>

                <rect x="262" y="100" width="144" height="82" rx="8" fill="#201a38" stroke="#a78bfa" stroke-width="2"/>
                <text x="334" y="122" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="10.5" font-weight="700">PDB ISOLATED WALLET</text>
                <text x="334" y="140" text-anchor="middle" fill="#c4b5fd" font-family="monospace" font-size="8.8">$WALLET_ROOT/&lt;GUID&gt;/tde/</text>
                <text x="334" y="157" text-anchor="middle" fill="#cbd5e1" font-family="monospace" font-size="8.8">Separate password / OKV</text>
                <text x="334" y="172" text-anchor="middle" fill="#c4b5fd" font-family="monospace" font-size="8.5">SET CONTAINER = pdb_wealth</text>
              </svg>
            </div>
            <ul class="bullet-list" style="font-size:12.5px; color:var(--text-secondary);">
              <li><strong>Path:</strong> <code>${escapeHtml(uvi.isolated.storagePath)}</code></li>
              <li><strong>Config:</strong> ${escapeHtml(uvi.isolated.configScope)}</li>
              <li><strong>Lifecycle:</strong> ${escapeHtml(uvi.isolated.lifecycleScope)}</li>
              <li><strong>OKV Fit:</strong> ${escapeHtml(uvi.isolated.okvMapping)}</li>
            </ul>
          </div>
        </div>

        <div class="mode-table-wrap">
          <table class="mode-table">
            <thead>
              <tr>
                <th style="width:24%;">Architecture Dimension</th>
                <th style="width:38%;">United Mode (Default / Shared)</th>
                <th style="width:38%;">Isolated Mode (Per-PDB Wallet)</th>
              </tr>
            </thead>
            <tbody>
              ${uvi.comparisonRows
                .map(
                  (r) => `
                    <tr>
                      <td><strong>${escapeHtml(r.dimension)}</strong></td>
                      <td>${escapeHtml(r.united)}</td>
                      <td>${escapeHtml(r.isolated)}</td>
                    </tr>
                  `
                )
                .join("")}
            </tbody>
          </table>
        </div>

        <div class="callout callout-emerald" style="margin-top:14px;">
          <div class="callout-title">Swiss Banking Architect Guidance</div>
          <div style="font-size:13px;">${escapeHtml(uvi.recommendation)}</div>
        </div>
      </section>
    `;
  }

  function renderArchitecture() {
    const stages = DATA.architectureStages;
    const filteredStages = state.searchQuery.trim()
      ? stages.filter((s) =>
          matchesSearch(
            s.title +
              " " +
              s.summary +
              " " +
              s.rationale +
              " " +
              s.commands.map((c) => c.code).join(" ") +
              " " +
              s.verification.sql
          )
        )
      : stages;

    const stage = stages[state.activeStageIdx] || stages[0];

    const html = `
      <div class="module-header">
        <div>
          <div class="module-kicker">Module 01 · End-to-End Multitenant Exadata Topology</div>
          <h1 class="module-title">Architecture &amp; Deployment Walkthrough</h1>
          <p class="module-subtitle">Walk through all 5 production stages from Multitenant CDB/PDB SPFILE foundation (United Mode) to OKV HA migration and PDB Exadata Smart Scan offloading.</p>
        </div>
        <div class="badge badge-accent">19c Multitenant (CDB/PDB) · FINCORE_P &rarr; FINCORE_S</div>
      </div>

      ${
        state.searchQuery.trim() && filteredStages.length === 0
          ? `<div class="card callout-warn">No architecture stages match "<strong>${escapeHtml(state.searchQuery)}</strong>". Clear the filter to view all 5 stages.</div>`
          : ""
      }

      <div class="stage-tabs" role="tablist" aria-label="Deployment Stages">
        ${stages
          .map((s, idx) => {
            const dim = state.searchQuery.trim() && !filteredStages.some((fs) => fs.id === s.id) ? 'style="opacity:0.45;"' : "";
            return `
              <button class="stage-tab ${idx === state.activeStageIdx ? "active" : ""}" data-stage-idx="${idx}" type="button" ${dim}>
                <div class="stage-tab-num">STAGE 0${s.stageNumber}</div>
                <div class="stage-tab-label">${escapeHtml(s.shortLabel.replace(/^\d+\.\s*/, ""))}</div>
              </button>
            `;
          })
          .join("")}
      </div>

      <div class="card topology-card">
        <div class="topology-head">
          <div>
            <strong style="font-size:13px;">Interactive Exadata Multitenant TDE Topology</strong>
            <span style="font-size:12px; color:var(--text-muted); margin-left:8px;">Click any stage tab or diagram node to highlight active paths</span>
          </div>
          <div class="topology-flow-banner">${escapeHtml(stage.flowTag)}</div>
        </div>
        <div class="topology-svg-wrap">
          ${renderTopologySvg(stage)}
        </div>
      </div>

      <div class="stage-grid">
        <div class="card">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
            <h2 style="margin:0; font-size:18px;">Stage ${stage.stageNumber}: ${escapeHtml(stage.title)}</h2>
            <span class="badge badge-violet">${escapeHtml(stage.badge)}</span>
          </div>
          <p style="margin:0 0 12px; color:var(--text-primary);">${escapeHtml(stage.summary)}</p>

          <div class="callout">
            <div class="callout-title">Swiss Banking Architectural Rationale</div>
            <div style="font-size:13px; color:var(--text-secondary);">${escapeHtml(stage.rationale)}</div>
          </div>

          <h3 style="margin:18px 0 6px; font-size:14px;">Exact Production Commands (19c Multitenant Verified)</h3>
          ${stage.commands.map((cmd) => renderCodeBlock(cmd.label, cmd.code, cmd.lang)).join("")}
        </div>

        <div>
          <div class="card">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <h3 style="margin:0; font-size:15px;">Verification Gate</h3>
              <span class="badge badge-emerald">Mandatory Check</span>
            </div>
            ${renderCodeBlock(stage.verification.label, stage.verification.sql, "sql")}
            <div class="callout callout-emerald">
              <div class="callout-title">Expected Healthy Output</div>
              <div style="font-size:12.5px;">${escapeHtml(stage.verification.expected)}</div>
            </div>
          </div>

          <div class="card">
            <h3 style="margin:0 0 8px; font-size:15px; color:var(--amber);">Production Pitfalls &amp; Guardrails</h3>
            <ul class="bullet-list" style="font-size:13px; color:var(--text-secondary);">
              ${stage.pitfalls.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}
            </ul>
          </div>

          <div class="card" style="display:flex; justify-content:space-between; align-items:center; gap:10px;">
            <button class="btn" type="button" id="prevStageBtn" ${state.activeStageIdx === 0 ? "disabled" : ""}>&larr; Previous Stage</button>
            <span style="font-family:var(--font-mono); font-size:12px; color:var(--text-muted);">Stage ${stage.stageNumber} / ${stages.length}</span>
            <button class="btn btn-primary" type="button" id="nextStageBtn" ${state.activeStageIdx === stages.length - 1 ? "disabled" : ""}>Next Stage &rarr;</button>
          </div>
        </div>
      </div>

      ${renderUnitedVsIsolatedCard()}
    `;

    $("#mainContent").innerHTML = html;
  }

  // =========================================================================
  // MODULE 2: UBS-Level Technical Interview Simulator
  // =========================================================================
  function getFilteredQuestions() {
    return DATA.interviewQuestions.filter((q) => {
      if (state.iqDrillId) return q.id === state.iqDrillId;
      if (state.iqCategory !== "All" && q.category !== state.iqCategory) return false;
      if (state.iqDifficulty !== "All" && q.difficulty !== state.iqDifficulty) return false;
      const isRev = Boolean(state.reviewedQuestions[q.id]);
      if (state.iqStatusFilter === "Reviewed" && !isRev) return false;
      if (state.iqStatusFilter === "Unreviewed" && isRev) return false;
      if (state.searchQuery.trim()) {
        const blob = [
          q.id,
          q.category,
          q.difficulty,
          q.question,
          q.executiveAnswer.summary,
          q.executiveAnswer.keyPoints.join(" "),
          q.executiveAnswer.commandSnippet || "",
          q.redFlags.join(" "),
          q.followUp.question,
          q.followUp.answer
        ].join(" ");
        if (!matchesSearch(blob)) return false;
      }
      return true;
    });
  }

  function renderInterview() {
    const categories = ["All", ...Array.from(new Set(DATA.interviewQuestions.map((q) => q.category)))];
    const filtered = getFilteredQuestions();
    const doneCount = Object.keys(state.reviewedQuestions).filter((k) => state.reviewedQuestions[k]).length;

    const html = `
      <div class="module-header">
        <div>
          <div class="module-kicker">Module 02 · Senior / Principal Panel Simulation</div>
          <h1 class="module-title">UBS-Level Technical Interview Simulator</h1>
          <p class="module-subtitle">Practice ${DATA.interviewQuestions.length} Swiss banking Multitenant (CDB/PDB) Exadata TDE scenarios under realistic self-check countdowns, executive answers, red-flag traps, and deep-dive follow-ups.</p>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          <span class="badge badge-emerald">${doneCount} / ${DATA.interviewQuestions.length} Reviewed</span>
          <button class="btn btn-primary" type="button" id="pickRandomQuestionBtn">Random Unreviewed Drill</button>
          ${state.iqDrillId ? `<button class="btn btn-amber" type="button" id="exitDrillBtn">Exit Single Drill (${escapeHtml(state.iqDrillId)})</button>` : ""}
        </div>
      </div>

      <div class="filter-bar">
        <div class="pill-group" aria-label="Filter by Topic">
          ${categories
            .map((cat) => {
              const count = cat === "All"
                ? DATA.interviewQuestions.length
                : DATA.interviewQuestions.filter((q) => q.category === cat).length;
              return `<button class="pill ${state.iqCategory === cat && !state.iqDrillId ? "active" : ""}" data-iq-cat="${escapeHtml(cat)}" type="button">${escapeHtml(cat)} (${count})</button>`;
            })
            .join("")}
        </div>
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          <select id="iqDiffSelect" class="select-sm" aria-label="Filter by Difficulty">
            <option value="All" ${state.iqDifficulty === "All" ? "selected" : ""}>All Levels</option>
            <option value="Senior" ${state.iqDifficulty === "Senior" ? "selected" : ""}>Senior</option>
            <option value="Principal" ${state.iqDifficulty === "Principal" ? "selected" : ""}>Principal</option>
            <option value="Staff / Architect" ${state.iqDifficulty === "Staff / Architect" ? "selected" : ""}>Staff / Architect</option>
          </select>
          <select id="iqStatusSelect" class="select-sm" aria-label="Filter by Review Status">
            <option value="All" ${state.iqStatusFilter === "All" ? "selected" : ""}>All Status</option>
            <option value="Unreviewed" ${state.iqStatusFilter === "Unreviewed" ? "selected" : ""}>Unreviewed Only</option>
            <option value="Reviewed" ${state.iqStatusFilter === "Reviewed" ? "selected" : ""}>Reviewed Only</option>
          </select>
        </div>
      </div>

      ${
        filtered.length === 0
          ? `<div class="card">No questions match your current filters. <button class="btn btn-sm" id="clearIqFiltersBtn" type="button">Reset Filters</button></div>`
          : filtered.map((q) => renderQuestionCard(q)).join("")
      }
    `;

    $("#mainContent").innerHTML = html;
    ensureTimerTick();
  }

  function renderQuestionCard(q) {
    const isReviewed = Boolean(state.reviewedQuestions[q.id]);
    const showAns = Boolean(state.revealedAnswers[q.id]);
    const showFu = Boolean(state.revealedFollowUps[q.id]);
    const showFuAns = Boolean(state.revealedFollowUpAnswers[q.id]);

    if (!state.timers[q.id]) {
      state.timers[q.id] = { remaining: q.timerSeconds, running: false };
    }
    const timer = state.timers[q.id];
    const diffBadge =
      q.difficulty === "Staff / Architect"
        ? "badge-crimson"
        : q.difficulty === "Principal"
          ? "badge-violet"
          : "badge-accent";

    const timerCls = timer.remaining === 0 ? "expired" : timer.remaining <= 30 ? "warn" : "";

    return `
      <article class="question-card ${isReviewed ? "reviewed" : ""}" id="card-${escapeHtml(q.id)}">
        <div class="q-top">
          <div class="q-meta">
            <span class="badge">${escapeHtml(q.id)}</span>
            <span class="badge badge-accent">${escapeHtml(q.category)}</span>
            <span class="badge ${diffBadge}">${escapeHtml(q.difficulty)}</span>
            ${isReviewed ? `<span class="badge badge-emerald">✓ Reviewed</span>` : ""}
          </div>

          <div class="q-timer-box">
            <span style="font-size:11px; color:var(--text-muted);">Self-Check:</span>
            <span class="timer-readout ${timerCls}" data-timer-readout="${escapeHtml(q.id)}">${formatSeconds(timer.remaining)}</span>
            <button class="btn btn-sm" type="button" data-timer-toggle="${escapeHtml(q.id)}">${timer.running ? "Pause" : "Start"}</button>
            <button class="btn btn-sm" type="button" data-timer-reset="${escapeHtml(q.id)}">Reset</button>
          </div>
        </div>

        <h3 class="q-text">${escapeHtml(q.question)}</h3>

        <div class="q-actions">
          <button class="btn btn-primary" type="button" data-toggle-ans="${escapeHtml(q.id)}">
            ${showAns ? "Hide Model Answer &amp; Red Flags" : "Reveal Model Executive Answer"}
          </button>
          <button class="btn" type="button" data-toggle-fu="${escapeHtml(q.id)}">
            ${showFu ? "Hide Follow-Up Probe" : "Deep-Dive Follow-Up Question"}
          </button>
          <button class="btn ${isReviewed ? "btn-emerald" : ""}" type="button" data-toggle-review="${escapeHtml(q.id)}" style="margin-left:auto;">
            ${isReviewed ? "✓ Marked Reviewed" : "Mark Reviewed"}
          </button>
        </div>

        <div class="reveal-panel ${showAns ? "" : "hidden"}">
          <div class="callout callout-emerald" style="margin-top:0;">
            <div class="callout-title">Executive Model Answer</div>
            <p style="margin:0 0 8px; font-weight:600;">${escapeHtml(q.executiveAnswer.summary)}</p>
            <ul class="bullet-list" style="font-size:13px;">
              ${q.executiveAnswer.keyPoints.map((pt) => `<li>${escapeHtml(pt)}</li>`).join("")}
            </ul>
          </div>

          ${
            q.executiveAnswer.commandSnippet
              ? renderCodeBlock("Verified 19c Multitenant Reference Command", q.executiveAnswer.commandSnippet, "sql")
              : ""
          }

          <div class="callout callout-warn">
            <div class="callout-title">Interviewer Red Flags (Instant Deductions)</div>
            <ul class="bullet-list" style="font-size:13px;">
              ${q.redFlags.map((rf) => `<li>${escapeHtml(rf)}</li>`).join("")}
            </ul>
          </div>
        </div>

        <div class="reveal-panel ${showFu ? "" : "hidden"}">
          <div class="callout" style="margin-top:0; border-left-color:var(--violet);">
            <div class="callout-title" style="color:var(--violet);">Panel Deep-Dive Follow-Up</div>
            <p style="margin:0 0 10px; font-weight:600;">${escapeHtml(q.followUp.question)}</p>
            <button class="btn btn-sm" type="button" data-toggle-fu-ans="${escapeHtml(q.id)}">
              ${showFuAns ? "Hide Follow-Up Answer" : "Reveal Follow-Up Answer"}
            </button>
            <div class="${showFuAns ? "" : "hidden"}" style="margin-top:10px; font-size:13px; color:var(--text-secondary);">
              ${escapeHtml(q.followUp.answer)}
            </div>
          </div>
        </div>
      </article>
    `;
  }

  // =========================================================================
  // MODULE 3: ORA-283xx Troubleshooting Lab
  // =========================================================================
  function renderIncidents() {
    const labs = DATA.incidentLabs;
    const filteredLabs = state.searchQuery.trim()
      ? labs.filter((l) =>
          matchesSearch(l.errorCode + " " + l.title + " " + l.layer + " " + l.symptoms.join(" ") + " " + l.alertLogSnippet)
        )
      : labs;

    const lab = labs[state.activeLabIdx] || labs[0];
    const selectedOptId = state.labQuizSelections[lab.id];
    const selectedOpt = lab.quiz.options.find((o) => o.id === selectedOptId);
    const showRec = Boolean(state.revealedRecovery[lab.id]);

    const solvedCount = Object.keys(state.solvedLabs).filter((k) => state.solvedLabs[k]).length;

    const html = `
      <div class="module-header">
        <div>
          <div class="module-kicker">Module 03 · Live Production Outage Simulation</div>
          <h1 class="module-title">ORA-283xx Troubleshooting Lab</h1>
          <p class="module-subtitle">Diagnose ${labs.length} real-world Multitenant (CDB/PDB) Exadata RAC, Data Guard, and OKV incidents using per-CON_ID dynamic views, root-cause quizzes, and exact recovery runbooks.</p>
        </div>
        <span class="badge badge-emerald">${solvedCount} / ${labs.length} Incidents Solved</span>
      </div>

      <div class="lab-layout">
        <div class="lab-list" role="tablist" aria-label="Incident Scenarios">
          ${labs
            .map((item, idx) => {
              const isSolved = Boolean(state.solvedLabs[item.id]);
              const dim = state.searchQuery.trim() && !filteredLabs.some((fl) => fl.id === item.id) ? 'style="opacity:0.45;"' : "";
              return `
                <button class="lab-item-btn ${idx === state.activeLabIdx ? "active" : ""}" data-lab-idx="${idx}" type="button" ${dim}>
                  <div class="lab-item-top">
                    <span class="badge badge-crimson">${escapeHtml(item.errorCode)}</span>
                    ${isSolved ? `<span class="badge badge-emerald">✓ Solved</span>` : `<span class="badge">${escapeHtml(item.severity)}</span>`}
                  </div>
                  <div class="lab-item-title">${escapeHtml(item.title)}</div>
                  <div class="lab-item-layer">${escapeHtml(item.layer)}</div>
                </button>
              `;
            })
            .join("")}
        </div>

        <div>
          <div class="card">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
              <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                <span class="badge badge-crimson">${escapeHtml(lab.errorCode)}</span>
                <span class="badge badge-amber">${escapeHtml(lab.severity)}</span>
                <span class="badge">${escapeHtml(lab.layer)}</span>
              </div>
              <span style="font-family:var(--font-mono); font-size:12px; color:var(--text-muted);">${escapeHtml(lab.id)}</span>
            </div>

            <h2 style="margin:0 0 10px; font-size:19px;">${escapeHtml(lab.title)}</h2>

            <div class="callout callout-crimson" style="margin-top:0;">
              <div class="callout-title">Observed Symptoms</div>
              <ul class="bullet-list" style="font-size:13px;">
                ${lab.symptoms.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}
              </ul>
            </div>

            ${renderCodeBlock("Alert Log / Console Trace", lab.alertLogSnippet, "log")}
          </div>

          <div class="card">
            <h3 style="margin:0 0 10px; font-size:15px;">Diagnostic Queries &amp; Live Output</h3>
            ${lab.diagnosticQueries
              .map(
                (dq) => `
                  <div style="margin-top:12px;">
                    ${renderCodeBlock(dq.title, dq.sql, "sql")}
                    ${renderCodeBlock("Simulated Diagnostic Output", dq.output, "text")}
                  </div>
                `
              )
              .join("")}
          </div>

          <div class="card">
            <h3 style="margin:0 0 6px; font-size:15px;">Root-Cause Diagnosis</h3>
            <p style="margin:0; font-size:13.5px; font-weight:600;">${escapeHtml(lab.quiz.prompt)}</p>

            <div class="quiz-options">
              ${lab.quiz.options
                .map((opt) => {
                  let cls = "quiz-option";
                  if (selectedOptId === opt.id) {
                    cls += opt.isCorrect ? " correct" : " wrong";
                  } else if (selectedOpt && selectedOpt.isCorrect && opt.isCorrect) {
                    cls += " correct";
                  }
                  return `<button class="${cls}" type="button" data-lab-quiz="${escapeHtml(lab.id)}" data-opt-id="${escapeHtml(opt.id)}"><strong>${escapeHtml(opt.id.toUpperCase())}.</strong> ${escapeHtml(opt.text)}</button>`;
                })
                .join("")}
            </div>

            ${
              selectedOpt
                ? `<div class="quiz-feedback ${selectedOpt.isCorrect ? "callout-emerald" : "callout-crimson"}">
                     <strong>${selectedOpt.isCorrect ? "✓ Correct Diagnosis:" : "✗ Re-check Diagnostics:"}</strong>
                     ${escapeHtml(selectedOpt.feedback)}
                   </div>`
                : ""
            }

            <div style="margin-top:16px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
              <button class="btn btn-primary" type="button" data-toggle-recovery="${escapeHtml(lab.id)}">
                ${showRec ? "Hide Exact Recovery Runbook" : "Reveal Exact Recovery Steps"}
              </button>
              <button class="btn" type="button" id="nextLabBtn">Next Incident &rarr;</button>
            </div>

            <div class="${showRec ? "" : "hidden"}" style="margin-top:14px;">
              ${lab.recoverySteps
                .map(
                  (rs) => `
                    <div class="recovery-step">
                      <div class="recovery-step-title">${escapeHtml(rs.step)}</div>
                      <div style="font-size:13px; color:var(--text-secondary); margin-top:4px;">${escapeHtml(rs.detail)}</div>
                      ${renderCodeBlock("Recovery Command", rs.code, "bash")}
                    </div>
                  `
                )
                .join("")}
            </div>
          </div>
        </div>
      </div>
    `;

    $("#mainContent").innerHTML = html;
  }

  // =========================================================================
  // MODULE 4: Rapid-Recall Flashcards & Command Cheat Sheet
  // =========================================================================
  function getActiveDeckIds() {
    let ids = state.cardOrder.slice();
    if (state.cardWeakOnly) {
      ids = ids.filter((id) => state.cardConfidence[id] !== 3);
    }
    if (state.searchQuery.trim()) {
      ids = ids.filter((id) => {
        const c = DATA.flashcards.find((f) => f.id === id);
        return c && matchesSearch(c.topic + " " + c.front + " " + c.back + " " + c.commandHint);
      });
    }
    return ids;
  }

  function renderFlashcardsModule() {
    const masteredCount = Object.keys(state.cardConfidence).filter((k) => state.cardConfidence[k] === 3).length;
    const weakCount = Object.keys(state.cardConfidence).filter((k) => state.cardConfidence[k] === 1).length;
    const reviewingCount = Object.keys(state.cardConfidence).filter((k) => state.cardConfidence[k] === 2).length;

    const deckIds = getActiveDeckIds();
    if (state.cardCursor >= deckIds.length) state.cardCursor = 0;
    const activeCardId = deckIds[state.cardCursor];
    const card = DATA.flashcards.find((c) => c.id === activeCardId);

    const confLabel = (lvl) =>
      lvl === 3
        ? '<span class="badge badge-emerald">3 · Mastered</span>'
        : lvl === 2
          ? '<span class="badge badge-amber">2 · Reviewing</span>'
          : lvl === 1
            ? '<span class="badge badge-crimson">1 · Needs Drill</span>'
            : '<span class="badge">Unrated</span>';

    const cardsView = `
      <div class="flashcard-controls">
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          <span class="badge badge-crimson">Weak: ${weakCount}</span>
          <span class="badge badge-amber">Reviewing: ${reviewingCount}</span>
          <span class="badge badge-emerald">Mastered: ${masteredCount}/${DATA.flashcards.length}</span>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn ${state.cardWeakOnly ? "btn-amber" : ""}" type="button" id="toggleWeakOnlyBtn">
            ${state.cardWeakOnly ? "Showing Weak / Unmastered Only" : "Filter Weak Spots Only"}
          </button>
          <button class="btn" type="button" id="shuffleDeckBtn">Shuffle Deck</button>
        </div>
      </div>

      ${
        !card
          ? `<div class="card callout-emerald" style="max-width:780px; margin:0 auto;">
               <strong>All filtered cards mastered!</strong> Turn off "Weak Spots Only" or clear your search filter to review the full ${DATA.flashcards.length}-card deck.
             </div>`
          : `
            <div class="flashcard-stage">
              <div class="flashcard ${state.cardFlipped ? "flipped" : ""}" id="flashcardEl" role="button" tabindex="0" aria-label="Flashcard - press Space or click to flip">
                <div class="flashcard-face">
                  <div class="fc-header">
                    <div style="display:flex; gap:8px; align-items:center;">
                      <span class="badge badge-accent">${escapeHtml(card.id)}</span>
                      <span class="badge">${escapeHtml(card.topic)}</span>
                    </div>
                    ${confLabel(state.cardConfidence[card.id])}
                  </div>
                  <div class="fc-body">${escapeHtml(card.front)}</div>
                  <div style="display:flex; justify-content:space-between; align-items:center; font-size:12px; color:var(--text-muted);">
                    <span>Click card or press <span class="kbd">Space</span> to reveal answer</span>
                    <span>Card ${state.cardCursor + 1} / ${deckIds.length}</span>
                  </div>
                </div>

                <div class="flashcard-face flashcard-back">
                  <div class="fc-header">
                    <span class="badge badge-emerald">Model Recall Answer</span>
                    ${confLabel(state.cardConfidence[card.id])}
                  </div>
                  <div class="fc-body">${escapeHtml(card.back)}</div>
                  <div class="fc-hint">${escapeHtml(card.commandHint)}</div>
                </div>
              </div>
            </div>

            <div class="fc-rating-bar">
              <div style="display:flex; gap:8px;">
                <button class="btn" type="button" id="prevCardBtn">&larr; Prev</button>
                <button class="btn" type="button" id="flipCardBtn">Flip (<span class="kbd">Space</span>)</button>
                <button class="btn" type="button" id="nextCardBtn">Next &rarr;</button>
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button class="btn btn-crimson" type="button" data-rate-card="${escapeHtml(card.id)}" data-rate-val="1">1 · Weak</button>
                <button class="btn btn-amber" type="button" data-rate-card="${escapeHtml(card.id)}" data-rate-val="2">2 · Reviewing</button>
                <button class="btn btn-emerald" type="button" data-rate-card="${escapeHtml(card.id)}" data-rate-val="3">3 · Mastered</button>
              </div>
            </div>
          `
      }
    `;

    const cheatGroups = DATA.cheatSheet
      .map((grp) => {
        const items = grp.items.filter((it) =>
          matchesSearch(grp.group + " " + it.label + " " + it.command + " " + it.note)
        );
        if (items.length === 0) return "";
        return `
          <div class="card">
            <h3 style="margin:0 0 12px; font-size:15px; color:var(--accent);">${escapeHtml(grp.group)}</h3>
            ${items
              .map(
                (it) => `
                  <div class="cheat-item">
                    <div class="cheat-label">${escapeHtml(it.label)}</div>
                    <div class="cheat-note">${escapeHtml(it.note)}</div>
                    ${renderCodeBlock(it.label, it.command, "sql")}
                  </div>
                `
              )
              .join("")}
          </div>
        `;
      })
      .filter(Boolean)
      .join("");

    const cheatView = `
      <div class="cheat-grid">
        ${cheatGroups || '<div class="card">No cheat sheet snippets match your current filter.</div>'}
      </div>
    `;

    const runbooksView = `
      <div class="card">
        <h3 style="margin:0 0 6px; font-size:16px;">Production Change-Control Runbooks (Markdown)</h3>
        <p style="margin:0; font-size:13px; color:var(--text-secondary);">Open any standalone Markdown runbook directly from the <code>runbooks/</code> directory for peer review, offline copy-paste, or interview walkthroughs.</p>
        <div class="runbook-grid">
          ${DATA.runbooks
            .map(
              (rb) => `
                <div class="card" style="background:var(--bg-elevated);">
                  <div class="badge badge-accent">${escapeHtml(rb.id)}</div>
                  <h4 style="margin:8px 0 6px; font-size:14px;">${escapeHtml(rb.title)}</h4>
                  <p style="margin:0 0 12px; font-size:12.5px; color:var(--text-secondary);">${escapeHtml(rb.scope)}</p>
                  <a class="btn btn-primary btn-sm" href="${escapeHtml(rb.path)}" target="_blank" rel="noopener">Open ${escapeHtml(rb.path.split("/").pop())} &rarr;</a>
                </div>
              `
            )
            .join("")}
        </div>
      </div>
    `;

    const html = `
      <div class="module-header">
        <div>
          <div class="module-kicker">Module 04 · Rapid Recall &amp; Reference</div>
          <h1 class="module-title">Flashcards, Command Cheat Sheet &amp; Runbooks</h1>
          <p class="module-subtitle">Drill ${DATA.flashcards.length} high-yield Multitenant TDE concepts with keyboard-first confidence tagging (Space / 1 / 2 / 3) or copy exact 19c CDB/PDB commands.</p>
        </div>
        <span class="badge badge-emerald">${masteredCount} / ${DATA.flashcards.length} Mastered</span>
      </div>

      <div class="subtab-bar">
        <button class="pill ${state.m4SubTab === "cards" ? "active" : ""}" data-m4-tab="cards" type="button">Rapid-Recall Flashcards (${DATA.flashcards.length})</button>
        <button class="pill ${state.m4SubTab === "cheatsheet" ? "active" : ""}" data-m4-tab="cheatsheet" type="button">SQL / CLI Cheat Sheet</button>
        <button class="pill ${state.m4SubTab === "runbooks" ? "active" : ""}" data-m4-tab="runbooks" type="button">Runbook Library (${DATA.runbooks.length})</button>
      </div>

      ${state.m4SubTab === "cards" ? cardsView : state.m4SubTab === "cheatsheet" ? cheatView : runbooksView}
    `;

    $("#mainContent").innerHTML = html;
  }

  // =========================================================================
  // Core Render & Event Wiring
  // =========================================================================
  function render() {
    updateSidebarMetrics();
    $$("#sidebarNav .nav-btn[data-module]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-module") === state.activeModule);
    });

    if (state.activeModule === "architecture") {
      clearTimerTick();
      renderArchitecture();
    } else if (state.activeModule === "interview") {
      renderInterview();
    } else if (state.activeModule === "incidents") {
      clearTimerTick();
      renderIncidents();
    } else if (state.activeModule === "flashcards") {
      clearTimerTick();
      renderFlashcardsModule();
    }
  }

  function switchModule(mod) {
    state.activeModule = mod;
    $("#sidebar").classList.remove("open");
    render();
    $("#mainContent").focus();
  }

  // Global delegated click handling
  document.addEventListener("click", (e) => {
    const target = e.target;

    // Copy buttons
    const copyBtn = target.closest("[data-copy-target]");
    if (copyBtn) {
      const pre = document.getElementById(copyBtn.getAttribute("data-copy-target"));
      if (pre) copyToClipboard(pre.textContent, copyBtn);
      return;
    }

    // Sidebar module switch
    const navBtn = target.closest("#sidebarNav .nav-btn[data-module]");
    if (navBtn) {
      switchModule(navBtn.getAttribute("data-module"));
      return;
    }

    // Module 1: Stage switch or SVG jump
    const stageBtn = target.closest("[data-stage-idx]");
    if (stageBtn) {
      state.activeStageIdx = Number(stageBtn.getAttribute("data-stage-idx"));
      renderArchitecture();
      return;
    }
    const svgJump = target.closest("[data-jump-stage]");
    if (svgJump) {
      state.activeStageIdx = Number(svgJump.getAttribute("data-jump-stage"));
      renderArchitecture();
      return;
    }
    if (target.id === "prevStageBtn" && state.activeStageIdx > 0) {
      state.activeStageIdx -= 1;
      renderArchitecture();
      return;
    }
    if (target.id === "nextStageBtn" && state.activeStageIdx < DATA.architectureStages.length - 1) {
      state.activeStageIdx += 1;
      renderArchitecture();
      return;
    }

    // Module 2: Interview simulator
    const catPill = target.closest("[data-iq-cat]");
    if (catPill) {
      state.iqDrillId = null;
      state.iqCategory = catPill.getAttribute("data-iq-cat");
      renderInterview();
      return;
    }
    if (target.id === "clearIqFiltersBtn") {
      state.iqCategory = "All";
      state.iqDifficulty = "All";
      state.iqStatusFilter = "All";
      state.iqDrillId = null;
      state.searchQuery = "";
      $("#globalSearch").value = "";
      renderInterview();
      return;
    }
    if (target.id === "pickRandomQuestionBtn") {
      const pool = DATA.interviewQuestions.filter((q) => !state.reviewedQuestions[q.id]);
      const source = pool.length > 0 ? pool : DATA.interviewQuestions;
      const pick = source[Math.floor(Math.random() * source.length)];
      state.iqDrillId = pick.id;
      renderInterview();
      return;
    }
    if (target.id === "exitDrillBtn") {
      state.iqDrillId = null;
      renderInterview();
      return;
    }

    const ansBtn = target.closest("[data-toggle-ans]");
    if (ansBtn) {
      const id = ansBtn.getAttribute("data-toggle-ans");
      state.revealedAnswers[id] = !state.revealedAnswers[id];
      renderInterview();
      return;
    }
    const fuBtn = target.closest("[data-toggle-fu]");
    if (fuBtn) {
      const id = fuBtn.getAttribute("data-toggle-fu");
      state.revealedFollowUps[id] = !state.revealedFollowUps[id];
      renderInterview();
      return;
    }
    const fuAnsBtn = target.closest("[data-toggle-fu-ans]");
    if (fuAnsBtn) {
      const id = fuAnsBtn.getAttribute("data-toggle-fu-ans");
      state.revealedFollowUpAnswers[id] = !state.revealedFollowUpAnswers[id];
      renderInterview();
      return;
    }
    const revBtn = target.closest("[data-toggle-review]");
    if (revBtn) {
      const id = revBtn.getAttribute("data-toggle-review");
      state.reviewedQuestions[id] = !state.reviewedQuestions[id];
      saveState();
      updateSidebarMetrics();
      renderInterview();
      return;
    }
    const timerToggle = target.closest("[data-timer-toggle]");
    if (timerToggle) {
      const id = timerToggle.getAttribute("data-timer-toggle");
      const q = DATA.interviewQuestions.find((item) => item.id === id);
      if (!state.timers[id]) state.timers[id] = { remaining: q.timerSeconds, running: false };
      if (state.timers[id].remaining === 0) state.timers[id].remaining = q.timerSeconds;
      state.timers[id].running = !state.timers[id].running;
      renderInterview();
      return;
    }
    const timerReset = target.closest("[data-timer-reset]");
    if (timerReset) {
      const id = timerReset.getAttribute("data-timer-reset");
      const q = DATA.interviewQuestions.find((item) => item.id === id);
      state.timers[id] = { remaining: q.timerSeconds, running: false };
      renderInterview();
      return;
    }

    // Module 3: Incidents Lab
    const labBtn = target.closest("[data-lab-idx]");
    if (labBtn) {
      state.activeLabIdx = Number(labBtn.getAttribute("data-lab-idx"));
      renderIncidents();
      return;
    }
    const quizOpt = target.closest("[data-lab-quiz]");
    if (quizOpt) {
      const labId = quizOpt.getAttribute("data-lab-quiz");
      const optId = quizOpt.getAttribute("data-opt-id");
      state.labQuizSelections[labId] = optId;
      const lab = DATA.incidentLabs.find((l) => l.id === labId);
      const picked = lab.quiz.options.find((o) => o.id === optId);
      if (picked && picked.isCorrect) {
        state.solvedLabs[labId] = true;
        saveState();
        updateSidebarMetrics();
      }
      renderIncidents();
      return;
    }
    const recBtn = target.closest("[data-toggle-recovery]");
    if (recBtn) {
      const labId = recBtn.getAttribute("data-toggle-recovery");
      state.revealedRecovery[labId] = !state.revealedRecovery[labId];
      renderIncidents();
      return;
    }
    if (target.id === "nextLabBtn") {
      state.activeLabIdx = (state.activeLabIdx + 1) % DATA.incidentLabs.length;
      renderIncidents();
      return;
    }

    // Module 4: Flashcards & Subtabs
    const m4Tab = target.closest("[data-m4-tab]");
    if (m4Tab) {
      state.m4SubTab = m4Tab.getAttribute("data-m4-tab");
      renderFlashcardsModule();
      return;
    }
    if (target.closest("#flashcardEl") || target.id === "flipCardBtn") {
      state.cardFlipped = !state.cardFlipped;
      renderFlashcardsModule();
      return;
    }
    if (target.id === "prevCardBtn") {
      const len = getActiveDeckIds().length;
      if (len > 0) {
        state.cardCursor = (state.cardCursor - 1 + len) % len;
        state.cardFlipped = false;
        renderFlashcardsModule();
      }
      return;
    }
    if (target.id === "nextCardBtn") {
      const len = getActiveDeckIds().length;
      if (len > 0) {
        state.cardCursor = (state.cardCursor + 1) % len;
        state.cardFlipped = false;
        renderFlashcardsModule();
      }
      return;
    }
    if (target.id === "toggleWeakOnlyBtn") {
      state.cardWeakOnly = !state.cardWeakOnly;
      state.cardCursor = 0;
      state.cardFlipped = false;
      renderFlashcardsModule();
      return;
    }
    if (target.id === "shuffleDeckBtn") {
      const arr = state.cardOrder.slice();
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      state.cardOrder = arr;
      state.cardCursor = 0;
      state.cardFlipped = false;
      renderFlashcardsModule();
      return;
    }
    const rateBtn = target.closest("[data-rate-card]");
    if (rateBtn) {
      const id = rateBtn.getAttribute("data-rate-card");
      const val = Number(rateBtn.getAttribute("data-rate-val"));
      rateCurrentCard(id, val);
      return;
    }
  });

  function rateCurrentCard(cardId, val) {
    state.cardConfidence[cardId] = val;
    saveState();
    updateSidebarMetrics();
    const deck = getActiveDeckIds();
    if (deck.length > 0) {
      state.cardCursor = (state.cardCursor + 1) % deck.length;
    } else {
      state.cardCursor = 0;
    }
    state.cardFlipped = false;
    renderFlashcardsModule();
  }

  // Filter select changes
  document.addEventListener("change", (e) => {
    if (e.target.id === "iqDiffSelect") {
      state.iqDifficulty = e.target.value;
      renderInterview();
    } else if (e.target.id === "iqStatusSelect") {
      state.iqStatusFilter = e.target.value;
      renderInterview();
    }
  });

  // Search box live filter
  $("#globalSearch").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    state.cardCursor = 0;
    render();
  });

  // Topbar controls
  $("#themeToggleBtn").addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });

  $("#printBtn").addEventListener("click", () => window.print());

  $("#mobileMenuBtn").addEventListener("click", () => {
    $("#sidebar").classList.toggle("open");
  });

  $("#shortcutsBtn").addEventListener("click", () => {
    $("#shortcutsModal").classList.remove("hidden");
  });

  $("#closeShortcutsBtn").addEventListener("click", () => {
    $("#shortcutsModal").classList.add("hidden");
  });

  $("#shortcutsModal").addEventListener("click", (e) => {
    if (e.target.id === "shortcutsModal") $("#shortcutsModal").classList.add("hidden");
  });

  $("#resetProgressBtn").addEventListener("click", () => {
    if (window.confirm("Reset all reviewed interview questions, solved incident labs, and flashcard mastery?")) {
      state.reviewedQuestions = {};
      state.solvedLabs = {};
      state.cardConfidence = {};
      state.labQuizSelections = {};
      saveState();
      render();
    }
  });

  // Global keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    const tag = document.activeElement ? document.activeElement.tagName.toLowerCase() : "";
    const inInput = tag === "input" || tag === "textarea" || tag === "select";

    if (e.key === "Escape") {
      $("#shortcutsModal").classList.add("hidden");
      if (inInput) {
        document.activeElement.blur();
      }
      return;
    }

    if (inInput) return;

    if (e.key === "/") {
      e.preventDefault();
      $("#globalSearch").focus();
      return;
    }

    if (e.key === "?" || (e.shiftKey && e.key === "/")) {
      e.preventDefault();
      $("#shortcutsModal").classList.toggle("hidden");
      return;
    }

    if (e.key.toLowerCase() === "t" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      applyTheme(state.theme === "dark" ? "light" : "dark");
      return;
    }

    if (e.altKey && ["1", "2", "3", "4"].includes(e.key)) {
      e.preventDefault();
      const map = { "1": "architecture", "2": "interview", "3": "incidents", "4": "flashcards" };
      switchModule(map[e.key]);
      return;
    }

    // Flashcards keyboard controls (Module 4, Cards subtab)
    if (state.activeModule === "flashcards" && state.m4SubTab === "cards") {
      const deck = getActiveDeckIds();
      const activeId = deck[state.cardCursor];

      if (e.code === "Space") {
        e.preventDefault();
        state.cardFlipped = !state.cardFlipped;
        renderFlashcardsModule();
      } else if (e.key === "ArrowRight" && deck.length > 0) {
        e.preventDefault();
        state.cardCursor = (state.cardCursor + 1) % deck.length;
        state.cardFlipped = false;
        renderFlashcardsModule();
      } else if (e.key === "ArrowLeft" && deck.length > 0) {
        e.preventDefault();
        state.cardCursor = (state.cardCursor - 1 + deck.length) % deck.length;
        state.cardFlipped = false;
        renderFlashcardsModule();
      } else if (["1", "2", "3"].includes(e.key) && activeId && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        rateCurrentCard(activeId, Number(e.key));
      }
    }
  });

  // PWA registration (only over HTTPS or localhost, preserving file:// offline mode)
  let deferredInstallPrompt = null;
  const installBtn = $("#installAppBtn");

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installBtn) installBtn.classList.remove("hidden");
  });

  if (installBtn) {
    installBtn.addEventListener("click", async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      try {
        await deferredInstallPrompt.userChoice;
      } catch (_err) {
        // Ignore prompt cancellation errors
      }
      deferredInstallPrompt = null;
      installBtn.classList.add("hidden");
    });
  }

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    if (installBtn) installBtn.classList.add("hidden");
  });

  if (
    "serviceWorker" in navigator &&
    (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")
  ) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Non-blocking fallback
      });
    });
  }

  // Initialize app
  applyTheme(state.theme);
  render();
})();
