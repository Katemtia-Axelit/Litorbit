(function () {
  const MAL_EXPECTED_VERSION = "litorbit.mal.readonly.v1";
  const AUTH_DOMAIN_EXPECTED_VERSION = "litorbit.authorized_domains.readonly.v1";
  const MAL_REFRESH_INTERVAL_MS = 10000;
  const MAL_MAX_DISPLAY_ROWS = 25;
  const AUTH_DOMAIN_MAX_DISPLAY_SLOTS = 25;

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatShortTime(isoStr) {
    if (typeof isoStr !== "string" || !isoStr) return "UNKNOWN";
    const ms = Date.parse(isoStr);
    if (!Number.isFinite(ms)) return "UNKNOWN";
    return new Date(ms).toISOString().slice(11, 19) + "Z";
  }

  function formatWaitDuration(ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "UNKNOWN";
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m`;
    return `${Math.floor(min / 60)}h${min % 60}m`;
  }

  function emptyOfflineFallback(reason) {
    return {
      readonly: true,
      schemaVersion: MAL_EXPECTED_VERSION,
      expectedVersion: MAL_EXPECTED_VERSION,
      consistency: "BEST_EFFORT",
      atomicity: "BEST_EFFORT",
      sourceMode: "OFFLINE",
      connectivity: "OFFLINE",
      pauseState: "UNKNOWN",
      freshness: "UNKNOWN",
      executionEvidence: "UNKNOWN",
      staleRetained: false,
      counts: { rows: 0, truncated: false },
      rows: [],
      gaps: [
        { id: "#38", summary: "Running/activity source gap" },
        { id: "#365", summary: "Blocker/wait source gap" },
      ],
      warnings: [reason || "OFFLINE"],
    };
  }

  function retainStaleViewOnError(previous, reason) {
    const warn = reason || "IPC_DISCONNECTED";
    if (previous && Array.isArray(previous.rows) && previous.rows.length > 0) {
      const retainedRows = previous.rows.slice(0, MAL_MAX_DISPLAY_ROWS).map((row) => ({
        ...row,
        freshness: "STALE",
        executionEvidence: "UNKNOWN",
        observedActivity: null,
      }));
      const prevWarnings = Array.isArray(previous.warnings) ? previous.warnings : [];
      const warnings = [warn, "STALE_SNAPSHOT_RETAINED"];
      for (const w of prevWarnings) {
        if (!warnings.includes(w) && warnings.length < 8) warnings.push(w);
      }
      return {
        ...previous,
        sourceMode: "OFFLINE",
        connectivity: "OFFLINE",
        pauseState: "UNKNOWN",
        freshness: "STALE",
        executionEvidence: "UNKNOWN",
        staleRetained: true,
        rows: retainedRows,
        lease: previous.lease
          ? { ...previous.lease, freshness: "STALE", proofOfExecution: false }
          : previous.lease,
        inbox: previous.inbox
          ? { ...previous.inbox, freshness: "STALE", proofOfExecution: false }
          : previous.inbox,
        decision: previous.decision
          ? { ...previous.decision, freshness: "STALE", proofOfExecution: false }
          : previous.decision,
        execution: previous.execution
          ? {
              ...previous.execution,
              state: "UNKNOWN",
              evidence: null,
              source: null,
              freshness: "STALE",
            }
          : previous.execution,
        warnings,
      };
    }
    return emptyOfflineFallback(warn);
  }

  function createMalRefreshController(fetchFn, onUpdate) {
    let inFlight = false;
    let currentView = null;

    async function refresh(trigger = "manual") {
      if (inFlight) {
        return { skipped: true, trigger, view: currentView };
      }
      inFlight = true;
      try {
        const nextView = await fetchFn();
        if (nextView && typeof nextView === "object") {
          if (
            nextView.connectivity !== "ONLINE" &&
            !nextView.staleRetained &&
            currentView &&
            Array.isArray(currentView.rows) &&
            currentView.rows.length > 0
          ) {
            const reason =
              (Array.isArray(nextView.warnings) && nextView.warnings[0]) || "OFFLINE";
            currentView = retainStaleViewOnError(currentView, reason);
          } else {
            currentView = nextView;
          }
        } else {
          currentView = retainStaleViewOnError(currentView, "EMPTY_MAL_RESPONSE");
        }
      } catch (err) {
        const reason =
          err && typeof err.message === "string" && err.message.trim()
            ? "IPC_DISCONNECTED"
            : "IPC_ERROR";
        currentView = retainStaleViewOnError(currentView, reason);
      } finally {
        inFlight = false;
      }
      if (typeof onUpdate === "function") onUpdate(currentView);
      return { skipped: false, trigger, view: currentView };
    }

    return {
      refresh,
      isInFlight: () => inFlight,
      getView: () => currentView,
      setView: (view) => {
        currentView = view;
      },
    };
  }

  function currentBackdropAttr(state, component) {
    if (!state || !state.windows) return "css-fallback";
    const info = state.windows.find((w) => w.label === component);
    if (!info || !info.dwm) return "css-fallback";
    return info.dwm.fallbackActive ? "css-fallback" : "dwm";
  }

  function formatReceiptLabel(receipt) {
    if (!receipt || !receipt.present) return "UNKNOWN";
    const state = receipt.state || "UNKNOWN";
    if (state === "L3_EXACT_READBACK") return "L3_EXACT_READBACK";
    if (state === "L0_COMMENT_CREATED") return "L0_COMMENT_CREATED (!=L3)";
    if (state === "MULTIPLE_VERIFIED_RECEIPTS") {
      const l3 = Number.isFinite(receipt.l3Count) ? receipt.l3Count : 0;
      const l0 = Number.isFinite(receipt.l0Count) ? receipt.l0Count : 0;
      const other = Number.isFinite(receipt.otherCount) ? receipt.otherCount : 0;
      const total = Number.isFinite(receipt.totalCount) ? receipt.totalCount : l3 + l0 + other;
      const parts = [];
      if (l3 > 0) parts.push(`L3:${l3}`);
      if (l0 > 0) parts.push(`L0:${l0}`);
      if (other > 0) parts.push(`OTHER:${other}`);
      const detail = parts.length > 0 ? parts.join(",") : "EMPTY";
      const suffix = receipt.truncated ? "+" : "";
      const l3Note = l3 > 0 ? "" : " (!=L3)";
      return `MULTI(${total}${suffix}: ${detail})${l3Note}`;
    }
    const level = receipt.level || "UNKNOWN";
    return `${level} ${state}${level === "L3" && receipt.equivalentToL3 ? "" : " (!=L3)"}`;
  }

  function renderAuthorizedDomainSectionHtml(domainView) {
    const view = domainView || emptyAuthorizedDomainFallback("DOMAIN_NOT_LOADED");
    const connectivity = view.connectivity || "OFFLINE";
    const overallState = view.overallState || "UNKNOWN";
    const freshness = view.freshness || "UNKNOWN";
    const identityState = view.identityState || "UNVERIFIED";
    const configState = view.configState || "UNKNOWN";
    const isAnomaly =
      Boolean(view.anomaly) ||
      connectivity !== "ONLINE" ||
      freshness === "STALE" ||
      identityState === "MISMATCH" ||
      configState !== "LOADED";

    // Low-key neutral badge for normal/quiet states; accent only for real anomalies.
    const quietBadge = "badge";
    const warnBadge = "badge badge-warn";
    const connClass = connectivity === "ONLINE" ? quietBadge : warnBadge;
    const freshClass = freshness === "STALE" ? warnBadge : quietBadge;
    const idClass =
      identityState === "MISMATCH" || identityState === "UNVERIFIED"
        ? warnBadge
        : quietBadge;

    const domains = Array.isArray(view.domains) ? view.domains : [];
    const slots = Array.isArray(view.slots)
      ? view.slots.slice(0, AUTH_DOMAIN_MAX_DISPLAY_SLOTS)
      : [];
    const warnText =
      Array.isArray(view.warnings) && view.warnings.length > 0
        ? view.warnings[0]
        : isAnomaly
          ? "ANOMALY"
          : "READ_ONLY";

    const slotsHtml =
      slots.length === 0
        ? `
          <div class="diag-line">
            <span class="diag-key">Domains (${domains.length})</span>
            <span class="diag-val">${escapeHtml(overallState)} | RO!=Running</span>
          </div>
        `
        : slots
            .map((slot) => {
              const title = slot.taskId || slot.slotId || "UNKNOWN";
              const slotStatus =
                (slot.status && slot.status !== "UNKNOWN" ? slot.status : slot.phase) ||
                "UNKNOWN";
              const slotFresh = slot.freshness || "UNKNOWN";
              const slotWarn = Boolean(slot.anomaly) || slotFresh === "STALE";
              const receiptLabel = formatReceiptLabel(slot.receipt);
              return `
                <div class="diag-panel" style="flex:0 0 auto; margin-top:4px; padding:5px 7px;${
                  slotWarn ? " border-color: rgba(255, 209, 102, 0.35);" : ""
                }">
                  <div class="diag-line">
                    <span class="mal-value">${escapeHtml(title)} // ${escapeHtml(slotStatus)}</span>
                    <span class="${slotWarn ? warnBadge : quietBadge}">${escapeHtml(slotFresh)}</span>
                  </div>
                  <div class="diag-line">
                    <span class="diag-key">Activity / Lease</span>
                    <span class="diag-val">${escapeHtml(slot.activityNow || "UNKNOWN")} | ${escapeHtml(slot.lease || "UNKNOWN")}</span>
                  </div>
                  <div class="diag-line">
                    <span class="diag-key">Receipt</span>
                    <span class="diag-val">${escapeHtml(receiptLabel)}</span>
                  </div>
                </div>
              `;
            })
            .join("");

    return `
      <div class="diag-panel" style="flex:0 0 auto; margin-top:6px; padding:6px 8px;">
        <div class="diag-line" style="align-items:center;">
          <span class="diag-key">Authorized Domains (RO)</span>
          <span class="poc-actions">
            <span class="${connClass}">${escapeHtml(connectivity)}</span>
            <span class="${freshClass}">${escapeHtml(freshness)}</span>
          </span>
        </div>
        <div class="diag-line">
          <span class="${idClass}">ID: ${escapeHtml(identityState)}</span>
          <span class="diag-val">Cfg: ${escapeHtml(configState)} | ${escapeHtml(warnText)}</span>
        </div>
        ${slotsHtml}
      </div>
    `;
  }

  function renderMalHtml(state, mal, componentName = "mal", domainView = null) {
    const view = mal || emptyOfflineFallback("MAL_LOADING");
    const connectivity = view.connectivity || "OFFLINE";
    const freshness = view.freshness || "UNKNOWN";
    const freshLabel = view.staleRetained ? "STALE (RETAINED)" : freshness;
    const freshClass = freshness === "FRESH" ? "badge badge-ok" : "badge badge-warn";
    const connClass = connectivity === "ONLINE" ? "badge badge-ok" : "badge badge-warn";
    const modeLabel =
      view.sourceMode === "SYNTHETIC"
        ? "SYN"
        : connectivity === "ONLINE"
          ? "RO"
          : "OFF";

    const rows = Array.isArray(view.rows) ? view.rows.slice(0, MAL_MAX_DISPLAY_ROWS) : [];
    const gapsText =
      Array.isArray(view.gaps) && view.gaps.length > 0
        ? view.gaps.map((g) => g.id).join(", ")
        : "#38, #365";
    const warnText =
      Array.isArray(view.warnings) && view.warnings.length > 0
        ? view.warnings[0]
        : view.atomicity || "BEST_EFFORT";

    const rowsHtml =
      rows.length === 0
        ? `
          <div class="mal-item">
            <span class="mal-label">Projects (0)</span>
            <span class="mal-value">UNKNOWN</span>
          </div>
          <div class="mal-item">
            <span class="mal-label">Lease / Inbox (!= Exec)</span>
            <span class="mal-value">UNKNOWN</span>
          </div>
          <div class="mal-item">
            <span class="mal-label">Execution</span>
            <span class="mal-value">${escapeHtml(view.executionEvidence || "UNKNOWN")}</span>
          </div>
        `
        : rows
            .map((row) => {
              const title = row.project || row.taskId || "UNKNOWN";
              const phase = row.phase || "UNKNOWN";
              const rowFresh = row.freshness || "UNKNOWN";
              const rowFreshClass =
                rowFresh === "FRESH" ? "badge badge-ok" : "badge badge-warn";
              const srcText = `${row.source || "UNKNOWN"} @ ${formatShortTime(row.sourceAt)}`;
              const execEv = row.executionEvidence || "UNKNOWN";
              const execDetail =
                row.observedActivity && row.observedActivity.evidence
                  ? `${execEv} (${row.observedActivity.evidence})`
                  : execEv;
              const leaseState =
                (row.worker && row.worker.leaseState) || "UNKNOWN";
              const nextText =
                row.nextRun && row.nextRun.state === "EVIDENCED"
                  ? formatShortTime(row.nextRun.at)
                  : "UNKNOWN";
              const blockerHtml = row.blocker
                ? `<div class="diag-line"><span class="diag-key">Blocker</span><span class="diag-val">${escapeHtml(
                    `${row.blocker.code} (${formatWaitDuration(row.blocker.waitDurationMs)})${
                      row.blocker.needsUser ? " [USER]" : ""
                    }${
                      row.blocker.explicitHumanAction
                        ? " " + row.blocker.explicitHumanAction
                        : ""
                    }`
                  )}</span></div>`
                : "";
              const refusalHtml = row.buildRefusal
                ? `<div class="diag-line"><span class="diag-key">Refusal</span><span class="diag-val">${escapeHtml(
                    `${row.buildRefusal.status}${
                      row.buildRefusal.reason ? " (" + row.buildRefusal.reason + ")" : ""
                    }`
                  )}</span></div>`
                : "";

              return `
                <div class="diag-panel" style="flex:0 0 auto; margin-top:0; padding:6px 8px;">
                  <div class="diag-line">
                    <span class="mal-value">${escapeHtml(title)} // ${escapeHtml(phase)}</span>
                    <span class="${rowFreshClass}">${escapeHtml(rowFresh)}</span>
                  </div>
                  <div class="diag-line">
                    <span class="diag-key">Src</span>
                    <span class="diag-val">${escapeHtml(srcText)}</span>
                  </div>
                  <div class="diag-line">
                    <span class="diag-key">Exec</span>
                    <span class="diag-val">${escapeHtml(execDetail)}</span>
                  </div>
                  ${blockerHtml}
                  <div class="diag-line">
                    <span class="diag-key">Next / Lease(!=Exec)</span>
                    <span class="diag-val">${escapeHtml(nextText)} | ${escapeHtml(leaseState)}</span>
                  </div>
                  ${refusalHtml}
                </div>
              `;
            })
            .join("");

    return `
      <section class="poc-card" data-backdrop="${currentBackdropAttr(state, componentName)}">
        <header class="poc-header" data-drag-handle="true">
          <span class="poc-title">POC // MAL (${escapeHtml(modeLabel)})</span>
          <div class="poc-actions no-drag">
            <span class="${connClass}">${escapeHtml(connectivity)}</span>
            <span class="${freshClass}">${escapeHtml(freshLabel)}</span>
          </div>
        </header>
        <div class="status-row" style="font-size:10px; color:var(--text-muted); justify-content:space-between;">
          <span>Pause: ${escapeHtml(view.pauseState || "UNKNOWN")}</span>
          <span>Exec: ${escapeHtml(view.executionEvidence || "UNKNOWN")}</span>
          <span>Rows: ${rows.length}${view.counts && view.counts.truncated ? "+" : ""}</span>
        </div>
        <div class="mal-list" style="flex:1; min-height:0; overflow-y:auto;">
          ${rowsHtml}
          ${domainView ? renderAuthorizedDomainSectionHtml(domainView) : ""}
        </div>
        <div class="folder-footer">
          <span>${escapeHtml(view.consistency || "BEST_EFFORT")} | Gaps: ${escapeHtml(gapsText)}</span>
          <span title="${escapeHtml(warnText)}">${escapeHtml(warnText)}</span>
        </div>
      </section>
    `;
  }

  function emptyAuthorizedDomainFallback(reason) {
    return {
      readonly: true,
      schemaVersion: AUTH_DOMAIN_EXPECTED_VERSION,
      expectedVersion: AUTH_DOMAIN_EXPECTED_VERSION,
      releaseCommit: null,
      connectivity: "OFFLINE",
      overallState: "UNKNOWN",
      freshness: "UNKNOWN",
      identityState: "UNVERIFIED",
      configState: "UNKNOWN",
      proofOfRunning: false,
      anomaly: true,
      domains: [],
      slots: [],
      truncated: false,
      warnings: [reason || "OFFLINE"],
    };
  }

  function createAuthorizedDomainRefreshController(fetchFn, onUpdate) {
    let inFlight = false;
    let currentView = null;

    async function refresh(trigger = "manual") {
      if (inFlight) {
        return { skipped: true, trigger, view: currentView };
      }
      inFlight = true;
      try {
        const nextView = await fetchFn();
        if (nextView && typeof nextView === "object") {
          currentView = nextView;
        } else {
          currentView = emptyAuthorizedDomainFallback("EMPTY_DOMAIN_RESPONSE");
        }
      } catch (_) {
        currentView = emptyAuthorizedDomainFallback("IPC_DISCONNECTED");
      } finally {
        inFlight = false;
      }
      if (typeof onUpdate === "function") onUpdate(currentView);
      return { skipped: false, trigger, view: currentView };
    }

    return {
      refresh,
      isInFlight: () => inFlight,
      getView: () => currentView,
    };
  }

  function renderAuthorizedDomainsHtml(state, domainView, componentName = "domains") {
    const view = domainView || emptyAuthorizedDomainFallback("LOADING");
    const connectivity = view.connectivity || "OFFLINE";
    const overallState = view.overallState || "UNKNOWN";
    const freshness = view.freshness || "UNKNOWN";
    const identityState = view.identityState || "UNVERIFIED";
    const configState = view.configState || "UNKNOWN";
    const isAnomaly =
      Boolean(view.anomaly) ||
      connectivity !== "ONLINE" ||
      freshness === "STALE" ||
      identityState === "MISMATCH" ||
      configState !== "LOADED";

    // Low-key neutral badge for normal/quiet states; accent only for real anomalies.
    const quietBadge = "badge";
    const warnBadge = "badge badge-warn";
    const connClass = connectivity === "ONLINE" ? quietBadge : warnBadge;
    const freshClass = freshness === "STALE" ? warnBadge : quietBadge;
    const idClass =
      identityState === "MISMATCH" || identityState === "UNVERIFIED"
        ? warnBadge
        : quietBadge;

    const domains = Array.isArray(view.domains) ? view.domains : [];
    const slots = Array.isArray(view.slots)
      ? view.slots.slice(0, AUTH_DOMAIN_MAX_DISPLAY_SLOTS)
      : [];
    const warnText =
      Array.isArray(view.warnings) && view.warnings.length > 0
        ? view.warnings[0]
        : isAnomaly
          ? "ANOMALY"
          : "READ_ONLY";

    const slotsHtml =
      slots.length === 0
        ? `
          <div class="mal-item">
            <span class="mal-label">Domains (${domains.length})</span>
            <span class="mal-value">${escapeHtml(overallState)}</span>
          </div>
          <div class="mal-item">
            <span class="mal-label">Running Proof</span>
            <span class="mal-value">UNPROVEN (READ_ONLY)</span>
          </div>
        `
        : slots
            .map((slot) => {
              const title = slot.taskId || slot.slotId || "UNKNOWN";
              const slotStatus =
                (slot.status && slot.status !== "UNKNOWN" ? slot.status : slot.phase) ||
                "UNKNOWN";
              const slotFresh = slot.freshness || "UNKNOWN";
              const slotWarn = Boolean(slot.anomaly) || slotFresh === "STALE";
              const receiptLabel = formatReceiptLabel(slot.receipt);
              return `
                <div class="diag-panel" style="flex:0 0 auto; margin-top:0; padding:6px 8px;${
                  slotWarn ? " border-color: rgba(255, 209, 102, 0.35);" : ""
                }">
                  <div class="diag-line">
                    <span class="mal-value">${escapeHtml(title)} // ${escapeHtml(slotStatus)}</span>
                    <span class="${slotWarn ? warnBadge : quietBadge}">${escapeHtml(slotFresh)}</span>
                  </div>
                  <div class="diag-line">
                    <span class="diag-key">Exec / At</span>
                    <span class="diag-val">${escapeHtml(slot.execution || "UNKNOWN")} @ ${escapeHtml(formatShortTime(slot.executionAt))}</span>
                  </div>
                  <div class="diag-line">
                    <span class="diag-key">Activity / Lease</span>
                    <span class="diag-val">${escapeHtml(slot.activityNow || "UNKNOWN")} | ${escapeHtml(slot.lease || "UNKNOWN")}</span>
                  </div>
                  <div class="diag-line">
                    <span class="diag-key">Review / Receipt</span>
                    <span class="diag-val">${escapeHtml(slot.review || "UNKNOWN")} | ${escapeHtml(receiptLabel)}</span>
                  </div>
                </div>
              `;
            })
            .join("");

    return `
      <section class="poc-card" data-backdrop="${currentBackdropAttr(state, componentName)}">
        <header class="poc-header" data-drag-handle="true">
          <span class="poc-title">POC // Domains (RO)</span>
          <div class="poc-actions no-drag">
            <span class="${connClass}">${escapeHtml(connectivity)}</span>
            <span class="${freshClass}">${escapeHtml(freshness)}</span>
          </div>
        </header>
        <div class="status-row" style="font-size:10px; color:var(--text-muted); justify-content:space-between;">
          <span>State: ${escapeHtml(overallState)}</span>
          <span class="${idClass}">ID: ${escapeHtml(identityState)}</span>
          <span>Slots: ${slots.length}${view.truncated ? "+" : ""}</span>
        </div>
        <div class="mal-list" style="flex:1; min-height:0; overflow-y:auto;">
          ${slotsHtml}
        </div>
        <div class="folder-footer">
          <span>Cfg: ${escapeHtml(configState)} | RO!=Running</span>
          <span title="${escapeHtml(warnText)}">${escapeHtml(warnText)}</span>
        </div>
      </section>
    `;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      MAL_EXPECTED_VERSION,
      AUTH_DOMAIN_EXPECTED_VERSION,
      MAL_REFRESH_INTERVAL_MS,
      MAL_MAX_DISPLAY_ROWS,
      AUTH_DOMAIN_MAX_DISPLAY_SLOTS,
      escapeHtml,
      formatShortTime,
      formatWaitDuration,
      emptyOfflineFallback,
      retainStaleViewOnError,
      createMalRefreshController,
      renderMalHtml,
      emptyAuthorizedDomainFallback,
      createAuthorizedDomainRefreshController,
      formatReceiptLabel,
      renderAuthorizedDomainSectionHtml,
      renderAuthorizedDomainsHtml,
    };
  }

  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }

  const params = new URLSearchParams(window.location.search);
  const component = params.get("component") || "clock";
  const root = document.getElementById("app");
  if (!root) return;

  const invoke =
    window.__TAURI__ &&
    window.__TAURI__.core &&
    typeof window.__TAURI__.core.invoke === "function"
      ? window.__TAURI__.core.invoke
      : null;

  let latestState = null;
  let latestLayout = null;
  let latestMal = null;
  let latestDomains = null;
  let clockExpanded = false;
  let folderNote = "Isolated layout (no external launch)";

  async function callIpc(cmd, args) {
    if (!invoke) {
      throw new Error("Tauri IPC unavailable");
    }
    return invoke(cmd, args || {});
  }

  function attachDragHandlers(container) {
    const handles = container.querySelectorAll("[data-drag-handle]");
    handles.forEach((handle) => {
      handle.addEventListener("mousedown", (event) => {
        if (event.button !== 0) return;
        if (event.target.closest("button, a, .no-drag")) return;
        callIpc("start_window_drag").catch(() => {});
      });
    });
  }

  function renderClock(state) {
    const now = new Date();
    const timeStr = now.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    const dateStr = now.toLocaleDateString([], {
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });

    const zStatus = state ? state.zOrderStatus : "UNKNOWN";
    const zClass = zStatus === "ORDERED" ? "badge badge-ok" : "badge badge-warn";
    const winInfo =
      state && state.windows
        ? state.windows.find((w) => w.label === "clock")
        : null;
    const dwmLabel = winInfo
      ? winInfo.dwm.fallbackActive
        ? `FALLBACK ${winInfo.dwm.hresultHex}`
        : `DWM ${winInfo.dwm.hresultHex}`
      : "DWM UNKNOWN";
    const dwmClass =
      winInfo && !winInfo.dwm.fallbackActive
        ? "badge badge-ok"
        : "badge badge-warn";
    const hitState =
      winInfo && winInfo.hitBoundary ? winInfo.hitBoundary.state : "UNKNOWN";
    const hitClass = hitState === "PROVEN" ? "badge badge-ok" : "badge badge-warn";

    let diagHtml = "";
    if (clockExpanded && state) {
      const host = state.desktopHost || {};
      const hit = (winInfo && winInfo.hitBoundary) || {};
      const lines = [
        ["Z-Order", `${state.zOrderStatus} (${state.zOrderDetail})`],
        ["Desktop Host", `${host.hostClass || "NONE"} (${host.hwndHex || "0x0"})`],
        [
          "Host Process",
          `${host.processVerified ? "VERIFIED explorer.exe" : "UNVERIFIED"} (${host.processImage || "N/A"})`,
        ],
        [
          "Work Area",
          winInfo
            ? `${winInfo.workArea.x},${winInfo.workArea.y} ${winInfo.workArea.width}x${winInfo.workArea.height}`
            : "UNKNOWN",
        ],
        [
          "Clock DPI / HWND",
          winInfo
            ? `${winInfo.dpiScale.toFixed(2)}x / ${winInfo.hwndHex}`
            : "UNKNOWN",
        ],
        [
          "DWM Mode",
          winInfo ? `${winInfo.dwm.mode} (${winInfo.dwm.detail})` : "UNKNOWN",
        ],
        [
          "Hit Boundary",
          `${hit.state || "UNKNOWN"} | cssProof=${String(hit.cssProofAccepted === true)} | hidden=${String(hit.safeHidden === true)} | ${hit.reason || "UNPROVEN"}`,
        ],
      ];

      diagHtml = `
        <div class="diag-panel">
          ${lines
            .map(
              ([k, v]) =>
                `<div class="diag-line"><span class="diag-key">${escapeHtml(k)}</span><span class="diag-val">${escapeHtml(v)}</span></div>`
            )
            .join("")}
        </div>
      `;
    }

    root.innerHTML = `
      <section class="poc-card" data-backdrop="${currentBackdropAttr(state, component)}">
        <header class="poc-header" data-drag-handle="true">
          <span class="poc-title">POC // Clock</span>
          <div class="poc-actions no-drag">
            <button id="toggle-diag" class="btn">${clockExpanded ? "Hide Diag" : "Diag"}</button>
          </div>
        </header>
        <div>
          <div id="clock-time" class="clock-time">${escapeHtml(timeStr)}</div>
          <div id="clock-date" class="clock-date">${escapeHtml(dateStr)}</div>
        </div>
        <div class="status-row">
          <span class="${zClass}">Z: ${escapeHtml(zStatus)}</span>
          <span class="${dwmClass}">${escapeHtml(dwmLabel)}</span>
          <span class="${hitClass}">Hit: ${escapeHtml(hitState)}</span>
        </div>
        ${diagHtml}
      </section>
    `;

    attachDragHandlers(root);
    const toggleBtn = document.getElementById("toggle-diag");
    if (toggleBtn) {
      toggleBtn.addEventListener("click", async () => {
        clockExpanded = !clockExpanded;
        const targetHeight = clockExpanded ? 336 : 148;
        try {
          latestState = await callIpc("clamp_bounds", {
            component: "clock",
            x: null,
            y: null,
            width: 272,
            height: targetHeight,
          });
        } catch (_) {}
        render();
      });
    }
  }

  function renderMal(state, mal, domainView) {
    root.innerHTML = renderMalHtml(state, mal, component, domainView);
    attachDragHandlers(root);
  }

  function renderDomains(state, domainView) {
    root.innerHTML = renderAuthorizedDomainsHtml(state, domainView, component);
    attachDragHandlers(root);
  }

  function renderFolder(state, layout) {
    const working = layout && layout.working ? layout.working : null;
    const widgets = working && Array.isArray(working.widgets) ? working.widgets : [];
    const folderItems = widgets.filter(
      (w) => w.container && w.container.kind === "folder"
    );
    const desktopItems = widgets.filter(
      (w) => w.container && w.container.kind === "desktop"
    );
    const dirty = Boolean(layout && layout.dirty);
    const errText = layout && layout.lastError ? layout.lastError : null;

    const renderWidgetTile = (item, targetKind, btnLabel) => `
      <div class="shortcut-tile" draggable="true" data-widget-id="${escapeHtml(item.id)}">
        <div class="shortcut-head">
          <span class="shortcut-name">${escapeHtml(item.title)}</span>
          <span class="shortcut-tag">${escapeHtml(item.id)}</span>
        </div>
        <button class="btn no-drag" data-move-id="${escapeHtml(item.id)}" data-target-kind="${targetKind}">
          ${escapeHtml(btnLabel)}
        </button>
      </div>
    `;

    root.innerHTML = `
      <section class="poc-card" data-backdrop="${currentBackdropAttr(state, component)}">
        <header class="poc-header" data-drag-handle="true">
          <span class="poc-title">POC // Folder ${dirty ? "(Modified)" : ""}</span>
          <div class="poc-actions no-drag">
            <button class="btn" data-size="260x200">S</button>
            <button class="btn" data-size="328x268">M</button>
            <button class="btn" data-size="440x340">L</button>
            <button id="layout-cancel" class="btn">Cancel</button>
            <button id="layout-save" class="btn">Save</button>
          </div>
        </header>
        <div class="drop-zone" data-drop-zone="folder">
          <div class="zone-label">Folder (${folderItems.length})</div>
          <div class="folder-grid">
            ${folderItems.map((i) => renderWidgetTile(i, "desktop", "-> Desktop")).join("")}
          </div>
        </div>
        <div class="drop-zone" data-drop-zone="desktop">
          <div class="zone-label">Desktop (${desktopItems.length}) | Dock: FIXED</div>
          <div class="folder-grid">
            ${desktopItems.map((i) => renderWidgetTile(i, "folder", "-> Folder")).join("")}
          </div>
        </div>
        <div class="folder-footer">
          <span id="folder-note">${escapeHtml(errText || folderNote)}</span>
          <span>Unique IDs</span>
        </div>
      </section>
    `;
    attachDragHandlers(root);

    root.querySelectorAll("[data-size]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const [w, h] = btn.getAttribute("data-size").split("x").map(Number);
        try {
          latestState = await callIpc("clamp_bounds", {
            component: "folder",
            x: null,
            y: null,
            width: w,
            height: h,
          });
          folderNote = `Clamped resize: ${w}x${h}`;
        } catch (err) {
          folderNote = `Resize failed: ${err}`;
        }
        render();
      });
    });

    async function performMove(widgetId, targetKind) {
      try {
        try {
          await callIpc("begin_widget_drag", { widgetId });
        } catch (_) {}
        latestLayout = await callIpc("move_widget", {
          widgetId,
          targetKind,
          targetId: targetKind === "folder" ? "folder" : null,
          x: 360,
          y: 260,
        });
        folderNote = `Moved ${widgetId} -> ${targetKind}`;
      } catch (err) {
        folderNote = `Move rejected: ${err}`;
      }
      render();
    }

    root.querySelectorAll("[data-move-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const widgetId = btn.getAttribute("data-move-id");
        const targetKind = btn.getAttribute("data-target-kind");
        await performMove(widgetId, targetKind);
      });
    });

    root.querySelectorAll("[data-widget-id]").forEach((tile) => {
      tile.addEventListener("dragstart", (e) => {
        const id = tile.getAttribute("data-widget-id");
        if (e.dataTransfer && id) {
          e.dataTransfer.setData("text/plain", id);
        }
      });
    });

    root.querySelectorAll("[data-drop-zone]").forEach((zone) => {
      zone.addEventListener("dragover", (e) => e.preventDefault());
      zone.addEventListener("drop", async (e) => {
        e.preventDefault();
        const widgetId = e.dataTransfer ? e.dataTransfer.getData("text/plain") : "";
        const targetKind = zone.getAttribute("data-drop-zone");
        if (widgetId && targetKind) {
          await performMove(widgetId, targetKind);
        }
      });
    });

    const cancelBtn = document.getElementById("layout-cancel");
    if (cancelBtn) {
      cancelBtn.addEventListener("click", async () => {
        try {
          latestLayout = await callIpc("cancel_widget_drag");
          folderNote = "Rolled back uncommitted changes";
        } catch (err) {
          folderNote = `Cancel failed: ${err}`;
        }
        render();
      });
    }

    const saveBtn = document.getElementById("layout-save");
    if (saveBtn) {
      saveBtn.addEventListener("click", async () => {
        try {
          latestLayout = await callIpc("save_layout");
          folderNote = "Saved atomically to isolated layout";
        } catch (err) {
          folderNote = `Save failed (rolled back): ${err}`;
          try {
            latestLayout = await callIpc("get_layout_state");
          } catch (_) {}
        }
        render();
      });
    }
  }

  function renderDock(state) {
    const zStatus = state ? state.zOrderStatus : "UNKNOWN";
    const zClass = zStatus === "ORDERED" ? "badge badge-ok" : "badge badge-warn";
    const winInfo =
      state && state.windows
        ? state.windows.find((w) => w.label === "dock")
        : null;
    const hitState =
      winInfo && winInfo.hitBoundary ? winInfo.hitBoundary.state : "UNKNOWN";
    const hitClass = hitState === "PROVEN" ? "badge badge-ok" : "badge badge-warn";

    root.innerHTML = `
      <section class="poc-card dock-card" data-backdrop="${currentBackdropAttr(state, component)}">
        <div class="dock-drag" data-drag-handle="true">
          <span class="poc-title">POC // Dock (Fixed)</span>
          <span class="${zClass}">Z: ${escapeHtml(zStatus)}</span>
          <span class="${hitClass}">Hit: ${escapeHtml(hitState)}</span>
        </div>
        <div class="dock-group no-drag">
          <button id="dock-relayer" class="btn">Re-layer</button>
          <button id="dock-hide-unproven" class="btn">Safe Hide</button>
          <button id="dock-refresh" class="btn">Refresh</button>
          <button id="dock-exit" class="btn btn-danger">Exit All</button>
        </div>
      </section>
    `;
    attachDragHandlers(root);

    const relayerBtn = document.getElementById("dock-relayer");
    if (relayerBtn) {
      relayerBtn.addEventListener("click", async () => {
        try {
          latestState = await callIpc("apply_desktop_layer");
        } catch (_) {}
        render();
      });
    }

    const hideBtn = document.getElementById("dock-hide-unproven");
    if (hideBtn) {
      hideBtn.addEventListener("click", async () => {
        try {
          latestState = await callIpc("safe_hide_unproven");
        } catch (_) {}
        render();
      });
    }

    const refreshBtn = document.getElementById("dock-refresh");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", async () => {
        await refreshState();
      });
    }

    const exitBtn = document.getElementById("dock-exit");
    if (exitBtn) {
      exitBtn.addEventListener("click", async () => {
        try {
          await callIpc("exit_all");
        } catch (_) {}
      });
    }
  }

  function render() {
    if (component === "domains") {
      renderDomains(latestState, latestDomains);
    } else if (component === "mal") {
      renderMal(latestState, latestMal, latestDomains);
    } else if (component === "folder") {
      renderFolder(latestState, latestLayout);
    } else if (component === "dock") {
      renderDock(latestState);
    } else {
      renderClock(latestState);
    }
  }

  const domainController = createAuthorizedDomainRefreshController(
    () =>
      callIpc("read_authorized_domain_status_cmd", {
        expectedVersion: AUTH_DOMAIN_EXPECTED_VERSION,
      }),
    (view) => {
      latestDomains = view;
      render();
    }
  );

  const malController = createMalRefreshController(
    async () => {
      const [malRes, domainRes] = await Promise.all([
        callIpc("read_mal_live_cmd", {
          runtimeRoot: null,
          dataRoot: null,
          runtimeCommit: null,
          expectedVersion: MAL_EXPECTED_VERSION,
        }),
        callIpc("read_authorized_domain_status_cmd", {
          expectedVersion: AUTH_DOMAIN_EXPECTED_VERSION,
        }).catch(() => emptyAuthorizedDomainFallback("IPC_DISCONNECTED")),
      ]);
      if (domainRes && typeof domainRes === "object") {
        latestDomains = domainRes;
      } else {
        latestDomains = emptyAuthorizedDomainFallback("EMPTY_DOMAIN_RESPONSE");
      }
      return malRes;
    },
    (view) => {
      latestMal = view;
      render();
    }
  );

  async function refreshState() {
    try {
      latestState = await callIpc("get_poc_state");
    } catch (_) {}
    if (component === "folder") {
      try {
        latestLayout = await callIpc("get_layout_state");
      } catch (_) {}
    } else if (component === "mal") {
      await malController.refresh("manual");
      return;
    } else if (component === "domains") {
      await domainController.refresh("manual");
      return;
    }
    render();
  }

  render();
  refreshState();

  if (component === "domains") {
    setInterval(() => {
      domainController.refresh("timer");
    }, MAL_REFRESH_INTERVAL_MS);
  } else if (component === "mal") {
    setInterval(() => {
      malController.refresh("timer");
    }, MAL_REFRESH_INTERVAL_MS);
  } else if (component === "clock") {
    setInterval(() => {
      const timeEl = document.getElementById("clock-time");
      const dateEl = document.getElementById("clock-date");
      if (!timeEl || !dateEl) return;
      const now = new Date();
      timeEl.textContent = now.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      });
      dateEl.textContent = now.toLocaleDateString([], {
        weekday: "short",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
    }, 1000);
  }
})();
