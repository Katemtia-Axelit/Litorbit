import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import capabilitiesRaw from '../../src-tauri/capabilities/default.json?raw';
import tauriConfRaw from '../../src-tauri/tauri.conf.json?raw';
import appCssRaw from '../App.css?raw';
import App from '../App';
import appTsxRaw from '../App.tsx?raw';
import {
  buildCommunicationEventSet,
  selectCommunicationCausalLanes,
  selectCommunicationEvidenceTable,
  selectCommunicationTimeline,
  selectCompactEdgeRail,
} from '../communication-live';
import communicationCssRaw from '../components/communication.css?raw';
import communicationEdgeRailRaw from '../components/CommunicationEdgeRail.tsx?raw';
import communicationWorkspaceRaw from '../components/CommunicationWorkspace.tsx?raw';
import { DesktopSurface } from '../components/DesktopSurface';
import desktopSurfaceRaw from '../components/DesktopSurface.tsx?raw';
import dockRaw from '../components/Dock.tsx?raw';
import focusTimerRaw from '../components/FocusTimer.tsx?raw';
import {
  COMPONENT_SURFACE_LABELS,
  NATIVE_STATUS_CHANGED_EVENT,
  buildWireSharedStatePatch,
  createBrowserDesktopHostFallback,
  createLatestAsyncGuard,
  evaluateWindowDwmStatus,
  findWindowDwmStatus,
  getDesktopHostDiagnostics,
  parseSurfaceFromSearch,
  readSharedCommSelection,
  saveSharedCommSelection,
  setDesktopMode,
  subscribeNativeStatusChanged,
  type DesktopHostDiagnosticsSnapshot,
  type DwmBackdropStatus,
} from '../desktop-host';

const testDir = dirname(fileURLToPath(import.meta.url));
const desktopHostCssText = readFileSync(resolve(testDir, '../desktop-host.css'), 'utf8');
import {
  addFocusTask,
  pauseFocusTimer,
  resetFocusTimer,
  resetFocusTimerStoreForTest,
  startFocusTimer,
  toggleFocusTask,
  updateFocusTimer,
  type FocusStorageLike,
} from '../focus-timer';
import localControlsCssRaw from '../local-controls.css?raw';
import {
  THEME_PALETTES,
  THEME_TINTS,
  THEME_TINT_STRENGTH,
  normalizeTheme,
  resolveMaterial,
} from '../theme';

function createMemoryWebStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function createFocusMemoryStorage(): FocusStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val);
    },
  };
}

describe('root desktop host integration', () => {
  it('routes surface query parameters safely and defaults unknown values to config', () => {
    expect(parseSurfaceFromSearch('')).toBe('config');
    expect(parseSurfaceFromSearch('?surface=config')).toBe('config');
    expect(parseSurfaceFromSearch('?surface=dock')).toBe('dock');
    expect(parseSurfaceFromSearch('?surface=timer')).toBe('timer');
    expect(parseSurfaceFromSearch('?surface=mal')).toBe('mal');
    expect(parseSurfaceFromSearch('?surface=comm-rail')).toBe('comm-rail');
    expect(parseSurfaceFromSearch('?surface=m13')).toBe('config');
    expect(parseSurfaceFromSearch('?surface=unknown')).toBe('config');
  });

  it('returns honest safe fallback when running outside Tauri Windows desktop host', async () => {
    const fallback = createBrowserDesktopHostFallback();
    expect(fallback.desktopModeEnabled).toBe(false);
    expect(fallback.fallbackActive).toBe(true);
    expect(fallback.zOrderStatus).toBe('UNKNOWN');

    const diag = await getDesktopHostDiagnostics();
    expect(diag.desktopModeEnabled).toBe(false);
    expect(diag.fallbackActive).toBe(true);

    const toggled = await setDesktopMode(true);
    expect(toggled.desktopModeEnabled).toBe(false);
    expect(toggled.fallbackActive).toBe(true);
  });

  it('sanitizes shared state patches and storage-synced communication selection', () => {
    const mem = createMemoryWebStorage();
    saveSharedCommSelection(
      { task_token: 'TOK_SYNTH_1', task_id: 'TASK-01', run_id: 'RUN-01' },
      mem,
    );
    expect(readSharedCommSelection(mem)).toEqual({
      task_token: 'TOK_SYNTH_1',
      task_id: 'TASK-01',
      run_id: 'RUN-01',
    });

    saveSharedCommSelection(
      { task_token: 'C:\\secret\\token', task_id: 'bad value with space', run_id: null },
      mem,
    );
    expect(readSharedCommSelection(mem)).toBeNull();

    const patch = buildWireSharedStatePatch({
      sourceSurface: 'config',
      theme: { paletteId: '05', tint: 'light' },
      selectedCommTask: { task_token: 'TOK_2', task_id: 'TASK-2', run_id: null },
      workspaceRevision: 3,
      commRefreshTick: 100,
    });
    expect(patch).toEqual({
      sourceSurface: 'config',
      theme: { paletteId: '05', tint: 'light' },
      selectedCommTask: { task_token: 'TOK_2', task_id: 'TASK-2', run_id: null },
      clearSelectedCommTask: false,
      workspaceRevision: 3,
      commRefreshTick: 100,
    });

    const clearPatch = buildWireSharedStatePatch({
      sourceSurface: 'dock',
      selectedCommTask: null,
    });
    expect(clearPatch.clearSelectedCommTask).toBe(true);
  });

  it('preserves all 5 selected palettes x 2 tints, original HEX, and contrast fallbacks', () => {
    expect(THEME_PALETTES.map((p) => p.id)).toEqual(['01', '02', '04', '05', '07']);
    expect(THEME_TINTS).toEqual(['light', 'standard']);
    expect(THEME_TINT_STRENGTH).toEqual({ light: 0.38, standard: 0.57 });

    const expectedHex: Record<string, [string, string, string]> = {
      '01': ['#74C7F5', '#1A45B8', '#FF6B9D'],
      '02': ['#0F524C', '#1E7E74', '#FF5A1F'],
      '04': ['#D2E2EE', '#15294A', '#FF2414'],
      '05': ['#CBF1E0', '#0E3B32', '#7B3FF2'],
      '07': ['#C9E2F6', '#038DEC', '#F5A623'],
    };

    for (const palette of THEME_PALETTES) {
      expect([palette.baseHex, palette.secondaryHex, palette.accentHex]).toEqual(
        expectedHex[palette.id],
      );
      for (const tint of THEME_TINTS) {
        const solid = resolveMaterial({ paletteId: palette.id, tint });
        expect(solid.mode).toBe('solid');
        expect(solid.contrastRatio).toBeGreaterThanOrEqual(4.5);

        const highContrast = resolveMaterial(
          { paletteId: palette.id, tint },
          { highContrast: true },
        );
        expect(highContrast.mode).toBe('high-contrast');
        expect(highContrast.contrastRatio).toBeGreaterThanOrEqual(4.5);
      }
    }

    expect(normalizeTheme({ paletteId: '03', tint: 'dark' })).toEqual({
      paletteId: '04',
      tint: 'standard',
    });
  });

  it('shares one read-only communication selection across M06 three views and M07 edge rail without causal fabrication', () => {
    const now = Date.parse('2027-01-02T03:00:00.000Z');
    const syntheticSnapshot = {
      schema_version: 'litorbit.mal.readonly.v1',
      snapshot_id: 'snap-synth-1',
      observed_at: '2027-01-02T02:59:50.000Z',
      connectivity: 'ONLINE',
      freshness: 'FRESH',
      execution_evidence: 'NO_RECENT_EVIDENCE',
      rows: [
        {
          key: 'B:TOK_A|TASK_A',
          task_token: 'TOK_A',
          task_id: 'TASK_A',
          run_id: 'RUN_A',
          freshness: 'FRESH',
          execution_evidence: 'NO_RECENT_EVIDENCE',
          communication_events: [
            {
              at: '2027-01-02T02:59:40.000Z',
              task_token: 'TOK_A',
              task_id: 'TASK_A',
              run_id: 'RUN_A',
              source: 'dispatcher',
              event_type: 'DISPATCH_SEND',
              reference: 'evt-synth-001',
              id_stable: true,
              send_state: 'SENT',
              recipient_received: false,
              recipient_received_explicit: false,
              recipient_processed: false,
              recipient_processed_explicit: false,
            },
          ],
        },
      ],
    };

    const eventSet = buildCommunicationEventSet(
      syntheticSnapshot,
      { task_token: 'TOK_A', task_id: 'TASK_A', run_id: 'RUN_A' },
      now,
    );
    expect(eventSet.bindingState).toBe('EXACT');
    expect(eventSet.events).toHaveLength(1);
    expect(eventSet.events[0].received).toBe('UNKNOWN');
    expect(eventSet.events[0].processed).toBe('UNKNOWN');

    const timeline = selectCommunicationTimeline(eventSet);
    const lanes = selectCommunicationCausalLanes(eventSet);
    const table = selectCommunicationEvidenceTable(eventSet);
    const rail = selectCompactEdgeRail(eventSet);

    expect(timeline).toHaveLength(1);
    expect(lanes[0].links).toEqual([]);
    expect(lanes[0].causalLinkState).toBe('UNKNOWN');
    expect(table).toHaveLength(1);
    expect(rail.edges).toEqual([]);
    expect(rail.edgeEvidenceState).toBe('UNKNOWN');
  });

  it('transitions L04 focus timer and local tasks deterministically', () => {
    resetFocusTimerStoreForTest(createFocusMemoryStorage(), 1000);
    const started = updateFocusTimer((prev, now) => startFocusTimer(prev, now), 2000);
    expect(started.state.status).toBe('running');
    expect(started.isRunning).toBe(true);

    const withTask = updateFocusTimer(
      (prev, now) => addFocusTask(prev, '核对主机方案', now),
      3000,
    );
    expect(withTask.state.tasks).toHaveLength(1);

    const toggled = updateFocusTimer(
      (prev, now) => toggleFocusTask(prev, withTask.state.tasks[0].id, now),
      4000,
    );
    expect(toggled.state.tasks[0].done).toBe(true);

    const paused = updateFocusTimer((prev, now) => pauseFocusTimer(prev, now), 5000);
    expect(paused.state.status).toBe('paused');
    expect(paused.isRunning).toBe(false);

    const reset = updateFocusTimer((prev, now) => resetFocusTimer(prev, now), 6000);
    expect(reset.state.status).toBe('idle');
    expect(reset.state.tasks).toHaveLength(1);
  });

  it('renders root App and all desktop component surfaces without throwing or emitting U+00B7', () => {
    const configHtml = renderToStaticMarkup(createElement(App));
    expect(configHtml).toContain('Litorbit');
    expect(configHtml).toContain('桌面组件窗口');
    expect(configHtml).not.toContain('\u00b7');

    for (const surface of COMPONENT_SURFACE_LABELS) {
      const surfaceHtml = renderToStaticMarkup(
        createElement(DesktopSurface, { surface }),
      );
      expect(surfaceHtml.length).toBeGreaterThan(0);
      expect(surfaceHtml).not.toContain('\u00b7');
    }
  });

  it('uses localized scene labels and hides numeric tint strength outside engineering mode', () => {
    const configHtml = renderToStaticMarkup(createElement(App));
    expect(configHtml).toContain('aria-label="场景"');
    expect(configHtml).toContain('场景 1');
    expect(configHtml).toContain('场景 2');
    expect(configHtml).not.toContain('aria-label="Scenes"');
    expect(configHtml).not.toContain('Scene 1');
    expect(configHtml).not.toContain('Scene 2');

    const tintFieldsetMatch = configHtml.match(
      /<fieldset class="wb-theme-group"><legend>染色强度<\/legend>[\s\S]*?<\/fieldset>/,
    );
    expect(tintFieldsetMatch).not.toBeNull();
    const tintFieldsetHtml = tintFieldsetMatch?.[0] ?? '';
    expect(tintFieldsetHtml).not.toContain('wb-theme-strength');
    expect(tintFieldsetHtml).not.toContain(String(THEME_TINT_STRENGTH.light));
    expect(tintFieldsetHtml).not.toContain(String(THEME_TINT_STRENGTH.standard));

    expect(appTsxRaw).toMatch(
      /engineeringMode\s*&&\s*\(\s*<span className="wb-theme-strength">\{THEME_TINT_STRENGTH\[tint\]\}<\/span>\s*\)/,
    );
  });

  it('enforces static Tauri window, capability, and UI purity contracts', () => {
    const tauriConf = JSON.parse(tauriConfRaw) as {
      build: { frontendDist: string };
      app: { windows: Array<Record<string, unknown>> };
      bundle: { resources: Record<string, string> };
    };
    expect(tauriConf.build.frontendDist).toBe('../dist');
    expect(tauriConf.bundle.resources['../integrations/mal-readonly.cjs']).toBe(
      'integrations/mal-readonly.cjs',
    );
    expect(tauriConf.bundle.resources['../integrations/read-communication-snapshot.cjs']).toBe(
      'integrations/read-communication-snapshot.cjs',
    );

    const componentWindows = tauriConf.app.windows.filter((w) => w.label !== 'main');
    expect(componentWindows.map((w) => w.label)).toEqual([
      'dock',
      'timer',
      'mal',
      'comm-rail',
    ]);
    for (const win of componentWindows) {
      expect(win.transparent).toBe(true);
      expect(win.alwaysOnTop).toBe(false);
      expect(win.skipTaskbar).toBe(true);
      expect(win.focus).toBe(false);
      expect(win.visible).toBe(false);
      expect(win.decorations).toBe(false);
    }

    const cap = JSON.parse(capabilitiesRaw) as { windows: string[] };
    expect(cap.windows).toEqual(['main', 'dock', 'timer', 'mal', 'comm-rail']);

    const checkedSources = [
      appTsxRaw,
      desktopSurfaceRaw,
      communicationWorkspaceRaw,
      communicationEdgeRailRaw,
      dockRaw,
      focusTimerRaw,
      desktopHostCssText,
      appCssRaw,
      localControlsCssRaw,
      communicationCssRaw,
    ];
    for (const text of checkedSources) {
      expect(text.includes('\u00b7')).toBe(false);
    }

    // DesktopSurface must consume per-window native DWM status and refresh on native lifecycle events.
    expect(desktopSurfaceRaw).not.toContain('backdropSupported: false');
    expect(desktopSurfaceRaw).not.toContain('setInterval(');
    expect(desktopSurfaceRaw).toContain('getDesktopHostDiagnostics');
    expect(desktopSurfaceRaw).toContain('findWindowDwmStatus');
    expect(desktopSurfaceRaw).toContain('evaluateWindowDwmStatus');
    expect(desktopSurfaceRaw).toContain('subscribeNativeStatusChanged');
    expect(desktopSurfaceRaw).toContain('createLatestAsyncGuard');
    expect(desktopSurfaceRaw).toContain("'visibilitychange'");
    expect(desktopSurfaceRaw).toContain("'focus'");
    expect(desktopSurfaceRaw).toContain("root.setAttribute('data-physical-glass-proven', 'false')");

    // CSS must be read directly from disk (non-empty) and keep outer surfaces translucent.
    expect(desktopHostCssText.length).toBeGreaterThan(0);
    const highContrastMarker = '@media (prefers-contrast: more), (forced-colors: active)';
    const reducedMotionMarker = '@media (prefers-reduced-motion: reduce)';
    const highContrastIndex = desktopHostCssText.indexOf(highContrastMarker);
    const reducedMotionIndex = desktopHostCssText.indexOf(reducedMotionMarker);
    expect(highContrastIndex).toBeGreaterThan(0);
    expect(reducedMotionIndex).toBeGreaterThan(highContrastIndex);

    const normalStateCss = desktopHostCssText.slice(0, highContrastIndex);
    const highContrastCss = desktopHostCssText.slice(highContrastIndex, reducedMotionIndex);

    expect(normalStateCss).toContain(
      "html[data-native-material-status='provisional-dwm-attempted'] .dh-card-body,\nhtml[data-native-material-status='provisional-dwm-attempted'] .dh-card-body .wb-mal-box,\nhtml[data-native-material-status='provisional-dwm-attempted'] .dh-dock-row .lc-dock-shell {\n  background: transparent;\n}",
    );
    expect(normalStateCss).not.toMatch(
      /html\[data-native-material-status='provisional-dwm-attempted'\]\s+\.dh-card-body\s*\{\s*background:\s*var\(--theme-text-backing\)/,
    );
    expect(normalStateCss).not.toMatch(
      /html\[data-native-material-status='provisional-dwm-attempted'\]\s+\.dh-dock-row\s+\.lc-dock-shell\s*\{\s*background:\s*var\(--theme-text-backing\)/,
    );
    expect(normalStateCss).toContain(
      "html[data-native-material-status='provisional-dwm-attempted'] .dh-card-title",
    );
    expect(normalStateCss).toContain(
      "html[data-native-material-status='provisional-dwm-attempted'] .dh-dock-row .lc-dock-shell button",
    );
    expect(desktopHostCssText).toContain(highContrastMarker);
    expect(highContrastCss).toMatch(
      /html\[data-native-material-status='provisional-dwm-attempted'\]\s+\.dh-card,\s*html\[data-native-material-status='provisional-dwm-attempted'\]\s+\.dh-dock-row,\s*html\[data-native-material-status='provisional-dwm-attempted'\]\s+\.dh-card-body\s*\{\s*background:\s*var\(--theme-text-backing\);/,
    );
    expect(desktopHostCssText).toContain(reducedMotionMarker);
  });

  it('guards async DWM status refreshes against stale updates and handles non-Tauri subscriptions safely', () => {
    expect(NATIVE_STATUS_CHANGED_EVENT).toBe('litorbit:native-status-changed');

    const guard = createLatestAsyncGuard();
    const mountReq = guard.next();
    expect(guard.isCurrent(mountReq)).toBe(true);

    // Newer activation/reapplication request supersedes in-flight mount probe.
    const activateReq = guard.next();
    expect(guard.isCurrent(mountReq)).toBe(false);
    expect(guard.isCurrent(activateReq)).toBe(true);

    // Authoritative native status event or unmount invalidates any in-flight request.
    guard.invalidate();
    expect(guard.isCurrent(activateReq)).toBe(false);

    // Browser/non-Tauri subscription returns a safe no-op unsubscribe.
    const unsub = subscribeNativeStatusChanged(() => {});
    expect(typeof unsub).toBe('function');
    expect(() => unsub()).not.toThrow();
  });

  it('transitions material mode fail-closed across mount, activation, and failure lifecycle events', () => {
    const okDwm: DwmBackdropStatus = {
      attempted: true,
      attribute: 38,
      requestedBackdrop: 3,
      hresult: 0,
      hresultHex: '0x00000000',
      fallbackActive: false,
      mode: 'DWM_SYSTEM_BACKDROP',
      detail: 'DWMWA_SYSTEMBACKDROP_TYPE (Transient) requested; physical blur/hit/DPI unverified',
    };
    const failedDwm: DwmBackdropStatus = {
      ...okDwm,
      hresult: -2147024809,
      hresultHex: '0x80070057',
      fallbackActive: true,
      mode: 'CSS_TRANSLUCENT_FALLBACK',
      detail: 'DwmSetWindowAttribute returned failure HRESULT; using CSS fallback',
    };

    const resolveFromDwm = (dwm: DwmBackdropStatus | null) => {
      const probe = evaluateWindowDwmStatus(dwm);
      return resolveMaterial(
        { paletteId: '04', tint: 'light' },
        {
          backdropSupported: probe.nativeDwmAttempted,
          hasContrastEvidence: false,
          nativeDwmAttempted: probe.nativeDwmAttempted,
        },
      );
    };

    // 1. Initial mount before set_desktop_mode applies DWM: solid fallback.
    const beforeActivation = resolveFromDwm(null);
    expect(beforeActivation.mode).toBe('solid');
    expect(beforeActivation.provisionalNativeMaterial).toBe(false);

    // 2. After activation event with non-negative HRESULT: provisional tinted.
    const afterActivation = resolveFromDwm(okDwm);
    expect(afterActivation.mode).toBe('tinted');
    expect(afterActivation.provisionalNativeMaterial).toBe(true);
    expect(afterActivation.physicalGlassProven).toBe(false);

    // 3. After visibility/reapply failure event: reverts to solid fallback.
    const afterFailure = resolveFromDwm(failedDwm);
    expect(afterFailure.mode).toBe('solid');
    expect(afterFailure.provisionalNativeMaterial).toBe(false);
    expect(afterFailure.physicalGlassProven).toBe(false);
  });

  it('maps per-window DWM attempt status fail-closed without claiming physical glass proof', () => {
    const unavailable = evaluateWindowDwmStatus(null);
    expect(unavailable.status).toBe('unavailable');
    expect(unavailable.nativeDwmAttempted).toBe(false);

    const browserFallback = createBrowserDesktopHostFallback();
    expect(findWindowDwmStatus(browserFallback, 'dock')).toBeNull();

    const attemptedOk: DwmBackdropStatus = {
      attempted: true,
      attribute: 38,
      requestedBackdrop: 3,
      hresult: 0,
      hresultHex: '0x00000000',
      fallbackActive: false,
      mode: 'DWM_SYSTEM_BACKDROP',
      detail: 'DWMWA_SYSTEMBACKDROP_TYPE (Transient) requested; physical blur/hit/DPI unverified',
    };
    const failedHr: DwmBackdropStatus = {
      ...attemptedOk,
      hresult: -2147024809,
      hresultHex: '0x80070057',
      fallbackActive: true,
      mode: 'CSS_TRANSLUCENT_FALLBACK',
      detail: 'DwmSetWindowAttribute returned failure HRESULT; using CSS fallback',
    };
    const notAttempted: DwmBackdropStatus = {
      ...attemptedOk,
      attempted: false,
      hresult: -1,
      hresultHex: '0xFFFFFFFF',
      fallbackActive: true,
      mode: 'CSS_TRANSLUCENT_FALLBACK',
    };
    const wrongMode: DwmBackdropStatus = {
      ...attemptedOk,
      mode: 'CSS_TRANSLUCENT_FALLBACK',
    };

    const syntheticDiag: DesktopHostDiagnosticsSnapshot = {
      ...browserFallback,
      platform: 'windows/x86_64',
      windows: [
        {
          label: 'dock',
          visible: true,
          hwndHex: '0x1234',
          dpiScale: 1,
          bounds: { x: 0, y: 0, width: 440, height: 76 },
          workArea: { x: 0, y: 0, width: 1280, height: 720 },
          dwm: attemptedOk,
          hitBoundary: {
            state: 'UNKNOWN',
            reason: 'UNVERIFIED',
            cssProofAccepted: false,
            safeHidden: false,
            evidence: {
              hwndValid: true,
              visible: true,
              hasWsExLayered: false,
              hasWsExTransparent: false,
              hasWsExTopmost: false,
              interactiveDesktopVerified: false,
            },
          },
          policy: {
            label: 'dock',
            defaultW: 440,
            defaultH: 76,
            minW: 320,
            minH: 64,
            maxW: 680,
            maxH: 104,
            allowResize: false,
            allowTopmost: false,
            allowFullscreen: false,
            allowSystemSettingsWrite: false,
            focusOnShow: false,
            skipTaskbar: true,
          },
        },
        {
          label: 'mal',
          visible: true,
          hwndHex: '0x5678',
          dpiScale: 1,
          bounds: { x: 0, y: 0, width: 288, height: 220 },
          workArea: { x: 0, y: 0, width: 1280, height: 720 },
          dwm: failedHr,
          hitBoundary: {
            state: 'UNKNOWN',
            reason: 'UNVERIFIED',
            cssProofAccepted: false,
            safeHidden: false,
            evidence: {
              hwndValid: true,
              visible: true,
              hasWsExLayered: false,
              hasWsExTransparent: false,
              hasWsExTopmost: false,
              interactiveDesktopVerified: false,
            },
          },
          policy: {
            label: 'mal',
            defaultW: 288,
            defaultH: 220,
            minW: 220,
            minH: 150,
            maxW: 440,
            maxH: 360,
            allowResize: false,
            allowTopmost: false,
            allowFullscreen: false,
            allowSystemSettingsWrite: false,
            focusOnShow: false,
            skipTaskbar: true,
          },
        },
      ],
    };

    const dockState = evaluateWindowDwmStatus(findWindowDwmStatus(syntheticDiag, 'dock'));
    expect(dockState.status).toBe('available-attempted');
    expect(dockState.nativeDwmAttempted).toBe(true);
    expect(dockState.detail.toLowerCase()).toContain('provisional');
    expect(dockState.detail.toLowerCase()).toContain('unverified');

    const malState = evaluateWindowDwmStatus(findWindowDwmStatus(syntheticDiag, 'mal'));
    expect(malState.status).toBe('failed');
    expect(malState.nativeDwmAttempted).toBe(false);

    const timerState = evaluateWindowDwmStatus(findWindowDwmStatus(syntheticDiag, 'timer'));
    expect(timerState.status).toBe('unavailable');
    expect(timerState.nativeDwmAttempted).toBe(false);

    expect(evaluateWindowDwmStatus(notAttempted).nativeDwmAttempted).toBe(false);
    expect(evaluateWindowDwmStatus(wrongMode).nativeDwmAttempted).toBe(false);

    // Connect evaluated per-window status into resolveMaterial across all 5 palettes x 2 tints.
    for (const palette of THEME_PALETTES) {
      for (const tint of THEME_TINTS) {
        const provisional = resolveMaterial(
          { paletteId: palette.id, tint },
          {
            backdropSupported: dockState.nativeDwmAttempted,
            hasContrastEvidence: false,
            nativeDwmAttempted: dockState.nativeDwmAttempted,
          },
        );
        expect(provisional.mode).toBe('tinted');
        expect(provisional.provisionalNativeMaterial).toBe(true);
        expect(provisional.physicalGlassProven).toBe(false);
        expect(provisional.opacity).toBe(THEME_TINT_STRENGTH[tint]);
        expect(provisional.contrastRatio).toBeGreaterThanOrEqual(4.5);

        const failedFallback = resolveMaterial(
          { paletteId: palette.id, tint },
          {
            backdropSupported: malState.nativeDwmAttempted,
            hasContrastEvidence: false,
            nativeDwmAttempted: malState.nativeDwmAttempted,
          },
        );
        expect(failedFallback.mode).toBe('solid');
        expect(failedFallback.provisionalNativeMaterial).toBe(false);
        expect(failedFallback.physicalGlassProven).toBe(false);
        expect(failedFallback.opacity).toBe(1);
      }
    }
  });
});
