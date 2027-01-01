import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { CommunicationSelection } from './communication-live';
import { isTauriRuntime } from './storage';
import { normalizeTheme, THEME_STORAGE_KEY_V2, type ThemeSelection } from './theme';
import type { ComponentWindowLabel, DesktopSurfaceId } from './types';

export const SHARED_STATE_EVENT = 'litorbit:shared-state' as const;
export const NATIVE_STATUS_CHANGED_EVENT = 'litorbit:native-status-changed' as const;
export const SELECTED_COMM_STORAGE_KEY = 'litorbit.comm-selection.v1' as const;
export const WORKSPACE_SYNC_STORAGE_KEY = 'litorbit.workspace-sync.v1' as const;

export const COMPONENT_SURFACE_LABELS: readonly ComponentWindowLabel[] = [
  'dock',
  'timer',
  'mal',
  'comm-rail',
] as const;

export const COMPONENT_SURFACE_TITLES: Record<ComponentWindowLabel, string> = {
  dock: '底部 Dock',
  timer: '专注计时',
  mal: 'MAL 状态',
  'comm-rail': '通信边栏',
};

export interface DesktopRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DwmBackdropStatus {
  attempted: boolean;
  attribute: number;
  requestedBackdrop: number;
  hresult: number;
  hresultHex: string;
  fallbackActive: boolean;
  mode: string;
  detail: string;
}

export interface HitBoundaryResult {
  state: 'PROVEN' | 'UNKNOWN';
  reason: string;
  cssProofAccepted: boolean;
  safeHidden: boolean;
  evidence: {
    hwndValid: boolean;
    visible: boolean;
    hasWsExLayered: boolean;
    hasWsExTransparent: boolean;
    hasWsExTopmost: boolean;
    interactiveDesktopVerified: boolean;
  };
}

export interface DesktopHostInfo {
  found: boolean;
  hostClass: string;
  hwndHex: string;
  defViewHex: string;
  listViewHex: string;
  processId: number;
  processImage: string;
  processVerified: boolean;
  detail: string;
}

export interface WindowDiagnostic {
  label: string;
  visible: boolean;
  hwndHex: string;
  dpiScale: number;
  bounds: DesktopRect;
  workArea: DesktopRect;
  dwm: DwmBackdropStatus;
  hitBoundary: HitBoundaryResult;
  policy: {
    label: string;
    defaultW: number;
    defaultH: number;
    minW: number;
    minH: number;
    maxW: number;
    maxH: number;
    allowResize: boolean;
    allowTopmost: boolean;
    allowFullscreen: boolean;
    allowSystemSettingsWrite: boolean;
    focusOnShow: boolean;
    skipTaskbar: boolean;
  };
}

export interface DesktopHostDiagnosticsSnapshot {
  platform: string;
  desktopModeEnabled: boolean;
  fallbackActive: boolean;
  fallbackReason: string | null;
  zOrderStatus: string;
  zOrderDetail: string;
  desktopHost: DesktopHostInfo;
  windows: WindowDiagnostic[];
}

export interface SharedStatePatch {
  sourceSurface: DesktopSurfaceId;
  theme?: ThemeSelection;
  selectedCommTask?: CommunicationSelection | null;
  clearSelectedCommTask?: boolean;
  workspaceRevision?: number;
  commRefreshTick?: number;
}

export interface SharedStateSnapshot {
  sourceSurface: string;
  theme: ThemeSelection | null;
  selectedCommTask: CommunicationSelection | null;
  selectedCommTaskSet: boolean;
  workspaceRevision: number | null;
  commRefreshTick: number | null;
}

export function parseSurfaceFromSearch(search: string): DesktopSurfaceId {
  const cleaned = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(cleaned);
  const raw = params.get('surface');
  if (
    raw === 'dock' ||
    raw === 'timer' ||
    raw === 'mal' ||
    raw === 'comm-rail' ||
    raw === 'config'
  ) {
    return raw;
  }
  return 'config';
}

export function createBrowserDesktopHostFallback(
  reason = '当前为浏览器预览环境，桌面组件窗口需要在 Windows 桌面端运行。',
): DesktopHostDiagnosticsSnapshot {
  return {
    platform: 'browser',
    desktopModeEnabled: false,
    fallbackActive: true,
    fallbackReason: reason,
    zOrderStatus: 'UNKNOWN',
    zOrderDetail: 'BROWSER_PREVIEW_UNSUPPORTED',
    desktopHost: {
      found: false,
      hostClass: 'NONE',
      hwndHex: '0x0',
      defViewHex: '0x0',
      listViewHex: '0x0',
      processId: 0,
      processImage: '',
      processVerified: false,
      detail: 'Browser preview',
    },
    windows: [],
  };
}

export interface NativeBackdropProbeState {
  status: 'available-attempted' | 'failed' | 'unavailable';
  nativeDwmAttempted: boolean;
  hresultHex: string | null;
  detail: string;
}

export function findWindowDwmStatus(
  snapshot: DesktopHostDiagnosticsSnapshot | null | undefined,
  label: ComponentWindowLabel,
): DwmBackdropStatus | null {
  if (!snapshot || !Array.isArray(snapshot.windows)) return null;
  const entry = snapshot.windows.find((win) => win.label === label);
  return entry?.dwm ?? null;
}

export function evaluateWindowDwmStatus(
  dwm: DwmBackdropStatus | null | undefined,
): NativeBackdropProbeState {
  if (!dwm) {
    return {
      status: 'unavailable',
      nativeDwmAttempted: false,
      hresultHex: null,
      detail: 'Per-window DWM backdrop status unavailable; using solid fallback.',
    };
  }
  const succeeded =
    dwm.attempted === true &&
    dwm.hresult >= 0 &&
    dwm.fallbackActive === false &&
    dwm.mode === 'DWM_SYSTEM_BACKDROP';

  if (succeeded) {
    return {
      status: 'available-attempted',
      nativeDwmAttempted: true,
      hresultHex: dwm.hresultHex,
      detail:
        'DWM backdrop request returned non-negative HRESULT; provisional native tint only (physical blur, hit-through, and contrast over unknown wallpaper remain unverified).',
    };
  }

  return {
    status: 'failed',
    nativeDwmAttempted: false,
    hresultHex: dwm.hresultHex ?? null,
    detail: dwm.detail || 'Native DWM backdrop failed or fell back; using solid fallback.',
  };
}

export interface LatestAsyncGuard {
  next: () => number;
  isCurrent: (seq: number) => boolean;
  invalidate: () => void;
}

export function createLatestAsyncGuard(): LatestAsyncGuard {
  let current = 0;
  return {
    next: () => {
      current += 1;
      return current;
    },
    isCurrent: (seq) => seq === current,
    invalidate: () => {
      current += 1;
    },
  };
}

export function subscribeNativeStatusChanged(
  handler: (snapshot: DesktopHostDiagnosticsSnapshot) => void,
): () => void {
  if (!isTauriRuntime()) {
    return () => {};
  }
  let disposed = false;
  let unlistenTauri: UnlistenFn | null = null;

  void listen<DesktopHostDiagnosticsSnapshot>(NATIVE_STATUS_CHANGED_EVENT, (event) => {
    if (disposed || !event.payload || typeof event.payload !== 'object') return;
    if (!Array.isArray(event.payload.windows)) return;
    handler(event.payload);
  })
    .then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenTauri = fn;
      }
    })
    .catch(() => {
      // Safe fallback when event API unavailable.
    });

  return () => {
    disposed = true;
    if (unlistenTauri) {
      unlistenTauri();
      unlistenTauri = null;
    }
  };
}

export async function getDesktopHostDiagnostics(): Promise<DesktopHostDiagnosticsSnapshot> {
  if (!isTauriRuntime()) {
    return createBrowserDesktopHostFallback();
  }
  try {
    return await invoke<DesktopHostDiagnosticsSnapshot>('get_desktop_host_diagnostics');
  } catch (err) {
    return createBrowserDesktopHostFallback(
      `桌面宿主状态读取失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function setDesktopMode(enabled: boolean): Promise<DesktopHostDiagnosticsSnapshot> {
  if (!isTauriRuntime()) {
    return createBrowserDesktopHostFallback();
  }
  try {
    return await invoke<DesktopHostDiagnosticsSnapshot>('set_desktop_mode', { enabled });
  } catch (err) {
    return createBrowserDesktopHostFallback(
      `切换桌面组件模式失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function setComponentVisibility(
  label: ComponentWindowLabel,
  visible: boolean,
): Promise<DesktopHostDiagnosticsSnapshot> {
  if (!isTauriRuntime()) {
    return createBrowserDesktopHostFallback();
  }
  try {
    return await invoke<DesktopHostDiagnosticsSnapshot>('set_component_visibility', {
      label,
      visible,
    });
  } catch (err) {
    return createBrowserDesktopHostFallback(
      `更新组件窗口可见性失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function reapplyDesktopLayer(): Promise<DesktopHostDiagnosticsSnapshot> {
  if (!isTauriRuntime()) {
    return createBrowserDesktopHostFallback();
  }
  try {
    return await invoke<DesktopHostDiagnosticsSnapshot>('reapply_desktop_layer');
  } catch (err) {
    return createBrowserDesktopHostFallback(
      `重新对齐桌面层级失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function startComponentDrag(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>('start_component_drag');
  } catch {
    // Ignore drag rejection outside component windows.
  }
}

export async function showConfigWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>('show_config_window');
  } catch {
    // Ignore in unsupported contexts.
  }
}

export async function exitApplication(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>('exit_application');
  } catch {
    // Ignore if unavailable.
  }
}

function sanitizeCommSelection(raw: unknown): CommunicationSelection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const safeCode = (val: unknown, max: number): string | null => {
    if (typeof val !== 'string') return null;
    const trimmed = val.trim();
    if (!trimmed || trimmed.length > max) return null;
    if (/[/\\]/.test(trimmed) && trimmed.includes('\\')) return null;
    return /^[A-Za-z0-9_.:-]{1,110}$/.test(trimmed) ? trimmed : null;
  };
  const task_token = safeCode(record.task_token, 110);
  const task_id = safeCode(record.task_id, 64);
  const run_id = safeCode(record.run_id, 64);
  if (!task_token && !task_id && !run_id) return null;
  return { task_token, task_id, run_id };
}

export function readSharedCommSelection(
  storage?: Pick<Storage, 'getItem'> | null,
): CommunicationSelection | null {
  const target =
    storage === undefined
      ? typeof window !== 'undefined'
        ? window.localStorage
        : null
      : storage;
  if (!target) return null;
  try {
    const raw = target.getItem(SELECTED_COMM_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeCommSelection(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveSharedCommSelection(
  selection: CommunicationSelection | null,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  const target =
    storage === undefined
      ? typeof window !== 'undefined'
        ? window.localStorage
        : null
      : storage;
  if (!target) return;
  try {
    const clean = sanitizeCommSelection(selection);
    if (!clean) {
      target.removeItem(SELECTED_COMM_STORAGE_KEY);
    } else {
      target.setItem(SELECTED_COMM_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage quota/security errors; Tauri broadcast still synchronizes live windows.
  }
}

export function recordWorkspaceRevisionSync(
  revision: number,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const target =
    storage === undefined
      ? typeof window !== 'undefined'
        ? window.localStorage
        : null
      : storage;
  if (!target) return;
  try {
    target.setItem(WORKSPACE_SYNC_STORAGE_KEY, String(revision));
  } catch {
    // Best-effort cross-window notification.
  }
}

export function buildWireSharedStatePatch(patch: SharedStatePatch): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    sourceSurface: patch.sourceSurface,
  };
  if (patch.theme) {
    payload.theme = normalizeTheme(patch.theme);
  }
  if ('selectedCommTask' in patch) {
    const clean = sanitizeCommSelection(patch.selectedCommTask);
    if (clean) {
      payload.selectedCommTask = clean;
      payload.clearSelectedCommTask = false;
    } else {
      payload.clearSelectedCommTask = true;
    }
  }
  if (typeof patch.workspaceRevision === 'number') {
    payload.workspaceRevision = patch.workspaceRevision;
  }
  if (typeof patch.commRefreshTick === 'number') {
    payload.commRefreshTick = patch.commRefreshTick;
  }
  return payload;
}

export async function publishSharedState(patch: SharedStatePatch): Promise<void> {
  if ('selectedCommTask' in patch) {
    saveSharedCommSelection(patch.selectedCommTask ?? null);
  }
  if (typeof patch.workspaceRevision === 'number') {
    recordWorkspaceRevisionSync(patch.workspaceRevision);
  }
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>('broadcast_shared_state', {
      patch: buildWireSharedStatePatch(patch),
    });
  } catch {
    // Fail softly; localStorage storage event still syncs same-origin windows.
  }
}

export async function fetchSharedDesktopState(): Promise<SharedStateSnapshot | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<SharedStateSnapshot>('get_shared_desktop_state');
  } catch {
    return null;
  }
}

export interface SharedStateHandlers {
  onTheme?: (theme: ThemeSelection) => void;
  onSelectedCommTask?: (selection: CommunicationSelection | null) => void;
  onWorkspaceRevision?: (revision: number) => void;
  onCommRefreshTick?: (tick: number) => void;
}

export function subscribeSharedState(
  currentSurface: DesktopSurfaceId,
  handlers: SharedStateHandlers,
): () => void {
  let disposed = false;
  let unlistenTauri: UnlistenFn | null = null;

  const handleStorage = (event: StorageEvent) => {
    if (disposed) return;
    if (event.key === THEME_STORAGE_KEY_V2 && event.newValue) {
      try {
        handlers.onTheme?.(normalizeTheme(JSON.parse(event.newValue)));
      } catch {
        // Ignore malformed storage payload.
      }
    } else if (event.key === SELECTED_COMM_STORAGE_KEY) {
      handlers.onSelectedCommTask?.(readSharedCommSelection());
    } else if (event.key === WORKSPACE_SYNC_STORAGE_KEY && event.newValue) {
      const rev = Number(event.newValue);
      if (Number.isInteger(rev) && rev >= 1) {
        handlers.onWorkspaceRevision?.(rev);
      }
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', handleStorage);
  }

  if (isTauriRuntime()) {
    void listen<Record<string, unknown>>(SHARED_STATE_EVENT, (event) => {
      if (disposed || !event.payload || typeof event.payload !== 'object') return;
      const p = event.payload;
      if (p.sourceSurface === currentSurface) return;
      if (p.theme) {
        handlers.onTheme?.(normalizeTheme(p.theme));
      }
      if (p.clearSelectedCommTask === true) {
        handlers.onSelectedCommTask?.(null);
      } else if (p.selectedCommTask) {
        handlers.onSelectedCommTask?.(sanitizeCommSelection(p.selectedCommTask));
      }
      if (typeof p.workspaceRevision === 'number') {
        handlers.onWorkspaceRevision?.(p.workspaceRevision);
      }
      if (typeof p.commRefreshTick === 'number') {
        handlers.onCommRefreshTick?.(p.commRefreshTick);
      }
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenTauri = fn;
        }
      })
      .catch(() => {
        // Safe fallback when event API unavailable.
      });
  }

  return () => {
    disposed = true;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', handleStorage);
    }
    if (unlistenTauri) {
      unlistenTauri();
      unlistenTauri = null;
    }
  };
}
