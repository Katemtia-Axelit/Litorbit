import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invokeNamedCommand } from '../adapters';
import {
  buildCommunicationEventSet,
  type CommunicationSelection,
} from '../communication-live';
import {
  createDefaultCommunicationTransport,
  createInitialOfflineResult,
  deriveTaskOptions,
  projectMalWidgetState,
  reconcileSelection,
  type CommunicationSnapshotResult,
} from '../communication-source';
import {
  COMPONENT_SURFACE_TITLES,
  createLatestAsyncGuard,
  evaluateWindowDwmStatus,
  fetchSharedDesktopState,
  findWindowDwmStatus,
  getDesktopHostDiagnostics,
  publishSharedState,
  readSharedCommSelection,
  setComponentVisibility,
  showConfigWindow,
  startComponentDrag,
  subscribeNativeStatusChanged,
  subscribeSharedState,
  type DwmBackdropStatus,
} from '../desktop-host';
import { createDefaultWorkspaceState, cycleItemSize } from '../layout';
import { commitWithRollback, createDefaultStateStore } from '../storage';
import {
  readTheme,
  resolveMaterial,
  subscribeThemeStorage,
  type ThemeSelection,
} from '../theme';
import type {
  ComponentWindowLabel,
  ItemSize,
  NamedCommand,
  WorkspaceState,
} from '../types';
import { CommunicationEdgeRail } from './CommunicationEdgeRail';
import { Dock } from './Dock';
import { FocusTimer } from './FocusTimer';
import '../desktop-host.css';

interface DesktopSurfaceProps {
  surface: ComponentWindowLabel;
}

const MAL_CONNECTION_TEXT: Record<string, string> = {
  CONNECTED: '数据源已连接',
  DISCONNECTED: '数据源未连接',
  TIMEOUT: '连接超时',
};

export function DesktopSurface({ surface }: DesktopSurfaceProps) {
  const store = useMemo(() => createDefaultStateStore(), []);
  const commTransport = useMemo(() => createDefaultCommunicationTransport(), []);

  const [theme, setTheme] = useState<ThemeSelection>(() => readTheme().theme);
  const [systemContrast, setSystemContrast] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return { highContrast: false, forcedColors: false };
    }
    return {
      highContrast: window.matchMedia('(prefers-contrast: more)').matches,
      forcedColors: window.matchMedia('(forced-colors: active)').matches,
    };
  });

  const [workspace, setWorkspace] = useState<WorkspaceState>(() => createDefaultWorkspaceState());
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  const [commResult, setCommResult] = useState<CommunicationSnapshotResult>(() =>
    createInitialOfflineResult(),
  );
  const [commLoading, setCommLoading] = useState(false);
  const [selectedCommTask, setSelectedCommTask] = useState<CommunicationSelection | null>(() =>
    readSharedCommSelection(),
  );
  const [dwmStatus, setDwmStatus] = useState<DwmBackdropStatus | null>(null);
  const dwmGuardRef = useRef(createLatestAsyncGuard());

  const nativeBackdrop = useMemo(
    () => evaluateWindowDwmStatus(dwmStatus),
    [dwmStatus],
  );

  const resolvedMaterial = useMemo(
    () =>
      resolveMaterial(theme, {
        backdropSupported: nativeBackdrop.nativeDwmAttempted,
        hasContrastEvidence: false,
        nativeDwmAttempted: nativeBackdrop.nativeDwmAttempted,
        highContrast: systemContrast.highContrast,
        forcedColors: systemContrast.forcedColors,
      }),
    [
      theme,
      nativeBackdrop.nativeDwmAttempted,
      systemContrast.highContrast,
      systemContrast.forcedColors,
    ],
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const moreQuery = window.matchMedia('(prefers-contrast: more)');
    const forcedQuery = window.matchMedia('(forced-colors: active)');
    const update = () => {
      setSystemContrast({
        highContrast: moreQuery.matches,
        forcedColors: forcedQuery.matches,
      });
    };
    moreQuery.addEventListener?.('change', update);
    forcedQuery.addEventListener?.('change', update);
    return () => {
      moreQuery.removeEventListener?.('change', update);
      forcedQuery.removeEventListener?.('change', update);
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.setAttribute('data-desktop-surface', surface);
    root.setAttribute('data-theme-palette', theme.paletteId);
    root.setAttribute('data-theme-tint', theme.tint);
    root.setAttribute('data-theme-mode', resolvedMaterial.mode);
    root.setAttribute(
      'data-native-material-status',
      resolvedMaterial.provisionalNativeMaterial
        ? 'provisional-dwm-attempted'
        : resolvedMaterial.mode === 'high-contrast'
          ? 'high-contrast-solid'
          : 'solid-fallback',
    );
    root.setAttribute('data-physical-glass-proven', 'false');
    for (const [name, value] of Object.entries(resolvedMaterial.cssVars)) {
      root.style.setProperty(name, value);
    }
  }, [surface, theme.paletteId, theme.tint, resolvedMaterial]);

  const loadWorkspace = useCallback(async () => {
    const res = await store.load();
    if (res.ok && res.value !== null) {
      setWorkspace(res.value);
    }
  }, [store]);

  const refreshCommunication = useCallback(
    async (broadcast = false) => {
      setCommLoading(true);
      try {
        const next = await commTransport.read();
        const options = deriveTaskOptions(next.snapshot);
        setCommResult(next);
        setSelectedCommTask((prev) => reconcileSelection(options, prev));
        if (broadcast) {
          void publishSharedState({
            sourceSurface: surface,
            commRefreshTick: Date.now(),
          });
        }
      } finally {
        setCommLoading(false);
      }
    },
    [commTransport, surface],
  );

  const refreshDwmStatus = useCallback(() => {
    const guard = dwmGuardRef.current;
    const seq = guard.next();
    void getDesktopHostDiagnostics()
      .then((diag) => {
        if (!guard.isCurrent(seq)) return;
        setDwmStatus(findWindowDwmStatus(diag, surface));
      })
      .catch(() => {
        if (!guard.isCurrent(seq)) return;
        setDwmStatus(null);
      });
  }, [surface]);

  const handleHideSurface = useCallback(async () => {
    const guard = dwmGuardRef.current;
    const seq = guard.next();
    const snap = await setComponentVisibility(surface, false);
    if (!guard.isCurrent(seq)) return;
    setDwmStatus(findWindowDwmStatus(snap, surface));
  }, [surface]);

  useEffect(() => {
    let cancelled = false;
    const guard = dwmGuardRef.current;
    void loadWorkspace();
    void refreshCommunication(false);
    refreshDwmStatus();
    void fetchSharedDesktopState().then((snapshot) => {
      if (cancelled || !snapshot) return;
      if (snapshot.theme) {
        setTheme(snapshot.theme);
      }
      if (snapshot.selectedCommTaskSet) {
        setSelectedCommTask(snapshot.selectedCommTask);
      }
    });

    const unsubNativeStatus = subscribeNativeStatusChanged((snapshot) => {
      if (cancelled) return;
      guard.invalidate();
      setDwmStatus(findWindowDwmStatus(snapshot, surface));
    });

    const handleVisibilityOrFocus = () => {
      if (cancelled) return;
      refreshDwmStatus();
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('focus', handleVisibilityOrFocus);
    }

    return () => {
      cancelled = true;
      guard.invalidate();
      unsubNativeStatus();
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('focus', handleVisibilityOrFocus);
      }
    };
  }, [surface, loadWorkspace, refreshCommunication, refreshDwmStatus]);

  useEffect(() => {
    const unsubTheme = subscribeThemeStorage((nextTheme) => {
      setTheme(nextTheme);
    });
    const unsubShared = subscribeSharedState(surface, {
      onTheme: (nextTheme) => setTheme(nextTheme),
      onSelectedCommTask: (nextSel) => setSelectedCommTask(nextSel),
      onWorkspaceRevision: () => {
        void loadWorkspace();
      },
      onCommRefreshTick: () => {
        void refreshCommunication(false);
      },
    });
    return () => {
      unsubTheme();
      unsubShared();
    };
  }, [surface, loadWorkspace, refreshCommunication]);

  const handleDockResize = useCallback(
    async (itemId: string, nextSize?: ItemSize) => {
      const resized = cycleItemSize(workspaceRef.current, itemId, nextSize);
      if (!resized.changed) return;
      const outcome = await commitWithRollback(store, workspaceRef.current, resized.state);
      setWorkspace(outcome.committed);
      if (!outcome.rolledBack) {
        void publishSharedState({
          sourceSurface: surface,
          workspaceRevision: outcome.committed.revision,
        });
      }
    },
    [store, surface],
  );

  const handleInvokeCommand = useCallback(
    async (cmd: NamedCommand) => {
      try {
        await invokeNamedCommand(cmd);
        if (cmd === 'MAL_REFRESH' || cmd === 'MAL_PING') {
          await refreshCommunication(true);
        }
      } catch {
        // Ignore command rejection in compact surface.
      }
    },
    [refreshCommunication],
  );

  const dockItems = useMemo(
    () => workspace.items.filter((item) => item.ownerId === 'dock'),
    [workspace.items],
  );
  const malState = useMemo(() => projectMalWidgetState(commResult), [commResult]);
  const commEventSet = useMemo(
    () => buildCommunicationEventSet(commResult.snapshot, selectedCommTask),
    [commResult.snapshot, selectedCommTask],
  );

  const title = COMPONENT_SURFACE_TITLES[surface];

  if (surface === 'dock') {
    return (
      <div className="dh-surface dh-surface-dock" data-surface={surface}>
        <div className="dh-dock-row">
          <button
            type="button"
            className="dh-drag-grip"
            aria-label="拖动底部 Dock 窗口"
            title="拖动移动窗口"
            onPointerDown={() => void startComponentDrag()}
          >
            移动
          </button>
          <Dock
            items={dockItems}
            draggingItem={null}
            hoverTarget={null}
            onStartDrag={() => {}}
            onResize={(id, next) => void handleDockResize(id, next)}
            onInvokeCommand={(cmd) => void handleInvokeCommand(cmd)}
          />
          <button
            type="button"
            className="dh-mini-ctrl"
            aria-label="打开配置窗口"
            onClick={() => void showConfigWindow()}
          >
            设置
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="dh-surface" data-surface={surface}>
      <div className="dh-card">
        <header
          className="dh-card-head"
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            void startComponentDrag();
          }}
        >
          <span className="dh-card-title">{title}</span>
          <div className="dh-card-actions">
            <button
              type="button"
              className="dh-mini-ctrl"
              onClick={() => void showConfigWindow()}
              aria-label="打开主配置窗口"
            >
              设置
            </button>
            <button
              type="button"
              className="dh-mini-ctrl"
              onClick={() => void handleHideSurface()}
              aria-label={`隐藏${title}`}
            >
              隐藏
            </button>
          </div>
        </header>

        <div className="dh-card-body">
          {surface === 'timer' && (
            <FocusTimer
              size="2x1"
              commandName="OPEN_POMODORO_ENTRY"
              onInvokeCommand={(cmd) => void handleInvokeCommand(cmd)}
            />
          )}

          {surface === 'mal' && (
            <div className="wb-mal-box">
              <div className="wb-mal-status-row">
                <span
                  className={`wb-pill ${
                    malState.status === 'OK' ? 'pill-ok' : 'pill-unknown'
                  }`}
                >
                  {malState.status === 'OK' ? '正常' : '未知'}
                </span>
                <span className="wb-meta">
                  {MAL_CONNECTION_TEXT[malState.connection] ?? '状态未知'}
                </span>
                <button
                  type="button"
                  className="dh-mini-ctrl"
                  onClick={() => void refreshCommunication(true)}
                  disabled={commLoading}
                >
                  {commLoading ? '刷新中...' : '刷新'}
                </button>
              </div>
              {malState.items.length === 0 ? (
                <p className="wb-meta">暂无可核实的只读记录。</p>
              ) : (
                <ul className="wb-mal-list">
                  {malState.items.slice(0, 4).map((entry) => (
                    <li key={entry.id}>
                      <span>{entry.title}</span>
                      <span className="wb-meta">{commResult.snapshot.freshness}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {surface === 'comm-rail' && (
            <CommunicationEdgeRail
              eventSet={commEventSet}
              sourceStatus={commResult.status}
              sourceLabel={commResult.sourceLabel}
              loading={commLoading}
              onRefresh={() => void refreshCommunication(true)}
              onOpenWorkspace={() => void showConfigWindow()}
            />
          )}
        </div>
      </div>
    </div>
  );
}
