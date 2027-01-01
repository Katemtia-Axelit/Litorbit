import { invoke } from '@tauri-apps/api/core';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { invokeNamedCommand } from './adapters';
import { Dock } from './components/Dock';
import { CommunicationEdgeRail } from './components/CommunicationEdgeRail';
import { CommunicationWorkspace } from './components/CommunicationWorkspace';
import { Launcher } from './components/Launcher';
import { Scene } from './components/Scene';
import {
  buildCommunicationEventSet,
  type CommunicationSelection,
} from './communication-live';
import {
  createDefaultCommunicationTransport,
  createInitialOfflineResult,
  deriveTaskOptions,
  projectMalWidgetState,
  reconcileSelection,
  type CommunicationSnapshotResult,
} from './communication-source';
import {
  COMPONENT_SURFACE_LABELS,
  COMPONENT_SURFACE_TITLES,
  createBrowserDesktopHostFallback,
  exitApplication,
  fetchSharedDesktopState,
  getDesktopHostDiagnostics,
  publishSharedState,
  readSharedCommSelection,
  reapplyDesktopLayer,
  setComponentVisibility,
  setDesktopMode,
  subscribeSharedState,
  type DesktopHostDiagnosticsSnapshot,
} from './desktop-host';
import {
  canPlaceItem,
  createDefaultWorkspaceState,
  cycleItemSize,
  getItemCoords,
  moveItem,
  sanitizeRestoredState,
  switchScene,
  validateUniqueOwnership,
} from './layout';
import { commitWithRollback, createDefaultStateStore, isTauriRuntime } from './storage';
import {
  THEME_PALETTES,
  THEME_TINTS,
  THEME_TINT_LABELS,
  THEME_TINT_STRENGTH,
  readTheme,
  resolveMaterial,
  saveTheme,
  subscribeThemeStorage,
  type ThemePaletteId,
  type ThemeSelection,
  type ThemeTint,
} from './theme';
import type {
  ContainerId,
  DragState,
  DropTarget,
  HotkeyDiagnostics,
  ItemSize,
  MoveReason,
  NamedCommand,
  NamedCommandReceipt,
  SceneId,
  WorkspaceState,
} from './types';

interface BannerState {
  kind: 'info' | 'error' | 'warn';
  text: string;
  detail?: string;
}

const HOTKEY_PRESETS = ['Ctrl+Alt+Space', 'Ctrl+Shift+Space', 'Alt+Shift+Space'] as const;

function describeRejection(reason: MoveReason): string {
  switch (reason) {
    case 'REJECTED_CYCLE':
      return 'nested folders are not allowed';
    case 'REJECTED_BOUNDS':
      return 'footprint exceeds grid row or column bounds';
    case 'REJECTED_OVERLAP':
    case 'REJECTED_CAPACITY':
      return 'target cells overlap an existing item';
    case 'CANCELLED_SAME':
      return 'dropped on same slot';
    default:
      return 'invalid drop target';
  }
}

function parseDropTargetAtPoint(x: number, y: number): DropTarget | null {
  const elements = document.elementsFromPoint(x, y);
  for (const el of elements) {
    const owner = el.getAttribute('data-drop-owner');
    const slotRaw = el.getAttribute('data-drop-slot');
    if (owner && slotRaw !== null) {
      const slot = Number(slotRaw);
      if (Number.isInteger(slot)) {
        return { ownerId: owner as ContainerId, slot };
      }
    }

    if (el.hasAttribute('data-item-slot-box')) {
      const itemOwner = el.getAttribute('data-item-owner');
      const baseCol = Number(el.getAttribute('data-item-col'));
      const baseRow = Number(el.getAttribute('data-item-row'));
      const colSpan = Number(el.getAttribute('data-item-col-span'));
      const rowSpan = Number(el.getAttribute('data-item-row-span'));
      const gridCols = Number(el.getAttribute('data-grid-cols'));
      if (
        itemOwner &&
        Number.isInteger(baseCol) &&
        Number.isInteger(baseRow) &&
        colSpan > 0 &&
        rowSpan > 0 &&
        gridCols > 0
      ) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const localCol = Math.min(
            colSpan - 1,
            Math.max(0, Math.floor(((x - rect.left) / rect.width) * colSpan)),
          );
          const localRow = Math.min(
            rowSpan - 1,
            Math.max(0, Math.floor(((y - rect.top) / rect.height) * rowSpan)),
          );
          const slot = (baseRow + localRow) * gridCols + (baseCol + localCol);
          return { ownerId: itemOwner as ContainerId, slot };
        }
      }
    }

    const gridOwner = el.getAttribute('data-drop-grid-owner');
    if (gridOwner) {
      const cols = Number(el.getAttribute('data-drop-cols'));
      const rows = Number(el.getAttribute('data-drop-rows'));
      if (cols > 0 && rows > 0) {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        const padLeft = parseFloat(style.paddingLeft) || 0;
        const padRight = parseFloat(style.paddingRight) || 0;
        const padTop = parseFloat(style.paddingTop) || 0;
        const padBottom = parseFloat(style.paddingBottom) || 0;
        const colGap = parseFloat(style.columnGap) || 0;
        const rowGap = parseFloat(style.rowGap) || 0;

        const innerW = Math.max(1, el.scrollWidth - padLeft - padRight);
        const innerH = Math.max(1, el.scrollHeight - padTop - padBottom);
        const relX = x - rect.left - padLeft + el.scrollLeft;
        const relY = y - rect.top - padTop + el.scrollTop;

        if (relX >= 0 && relY >= 0 && relX <= innerW && relY <= innerH) {
          const col = Math.min(cols - 1, Math.max(0, Math.floor(relX / ((innerW + colGap) / cols))));
          const row = Math.min(rows - 1, Math.max(0, Math.floor(relY / ((innerH + rowGap) / rows))));
          return { ownerId: gridOwner as ContainerId, slot: row * cols + col };
        }
      }
    }
  }
  return null;
}

export default function App() {
  const store = useMemo(() => createDefaultStateStore(), []);
  const [workspace, setWorkspace] = useState<WorkspaceState>(() => createDefaultWorkspaceState());
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  const [engineeringMode, setEngineeringMode] = useState(false);
  const [openFolders, setOpenFolders] = useState<Set<string>>(() => new Set(['folder-study']));
  const [faultInjected, setFaultInjected] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>({
    kind: 'info',
    text: '工作台已就绪。',
  });

  const [hostDiag, setHostDiag] = useState<DesktopHostDiagnosticsSnapshot>(() =>
    createBrowserDesktopHostFallback(),
  );
  const [hostBusy, setHostBusy] = useState(false);

  const commTransport = useMemo(() => createDefaultCommunicationTransport(), []);
  const [commResult, setCommResult] = useState<CommunicationSnapshotResult>(() =>
    createInitialOfflineResult(),
  );
  const [commLoading, setCommLoading] = useState(false);
  const [selectedCommTask, setSelectedCommTask] = useState<CommunicationSelection | null>(() =>
    readSharedCommSelection(),
  );
  const selectedCommTaskRef = useRef<CommunicationSelection | null>(selectedCommTask);
  selectedCommTaskRef.current = selectedCommTask;

  const refreshCommunication = useCallback(
    async (broadcast = false) => {
      setCommLoading(true);
      try {
        const next = await commTransport.read();
        const options = deriveTaskOptions(next.snapshot);
        const reconciled = reconcileSelection(options, selectedCommTaskRef.current);
        setCommResult(next);
        setSelectedCommTask(reconciled);
        if (broadcast) {
          void publishSharedState({
            sourceSurface: 'config',
            selectedCommTask: reconciled,
            commRefreshTick: Date.now(),
          });
        }
      } finally {
        setCommLoading(false);
      }
    },
    [commTransport],
  );

  const handleSelectCommTask = useCallback((selection: CommunicationSelection | null) => {
    setSelectedCommTask(selection);
    void publishSharedState({
      sourceSurface: 'config',
      selectedCommTask: selection,
    });
  }, []);

  useEffect(() => {
    void refreshCommunication(false);
  }, [refreshCommunication]);

  const commTaskOptions = useMemo(
    () => deriveTaskOptions(commResult.snapshot),
    [commResult.snapshot],
  );
  const malState = useMemo(() => projectMalWidgetState(commResult), [commResult]);
  const commEventSet = useMemo(
    () => buildCommunicationEventSet(commResult.snapshot, selectedCommTask),
    [commResult.snapshot, selectedCommTask],
  );
  const handleFocusCommWorkspace = useCallback(() => {
    if (typeof document === 'undefined') return;
    document.getElementById('communication-workspace')?.scrollIntoView({
      behavior: 'auto',
      block: 'nearest',
    });
  }, []);

  const [receipts, setReceipts] = useState<NamedCommandReceipt[]>([]);
  const [selectedHotkey, setSelectedHotkey] = useState<string>('Ctrl+Alt+Space');
  const [diagnostics, setDiagnostics] = useState<HotkeyDiagnostics | null>(null);
  const [imeTestValue, setImeTestValue] = useState('');

  const [themeInit] = useState(() => readTheme());
  const [theme, setTheme] = useState<ThemeSelection>(themeInit.theme);
  const [themeNotice, setThemeNotice] = useState<string | null>(themeInit.error ?? null);
  const [systemContrast, setSystemContrast] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return { highContrast: false, forcedColors: false };
    }
    return {
      highContrast: window.matchMedia('(prefers-contrast: more)').matches,
      forcedColors: window.matchMedia('(forced-colors: active)').matches,
    };
  });

  const resolvedMaterial = useMemo(
    () =>
      resolveMaterial(theme, {
        backdropSupported: false,
        hasContrastEvidence: false,
        highContrast: systemContrast.highContrast,
        forcedColors: systemContrast.forcedColors,
      }),
    [theme, systemContrast.highContrast, systemContrast.forcedColors],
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
    root.setAttribute('data-theme-palette', theme.paletteId);
    root.setAttribute('data-theme-tint', theme.tint);
    root.setAttribute('data-theme-mode', resolvedMaterial.mode);
    for (const [name, value] of Object.entries(resolvedMaterial.cssVars)) {
      root.style.setProperty(name, value);
    }
  }, [theme.paletteId, theme.tint, resolvedMaterial]);

  const applyThemeSelection = useCallback((next: ThemeSelection) => {
    setTheme(next);
    const saved = saveTheme(next);
    if (!saved.ok) {
      setThemeNotice(saved.error ?? '主题保存失败，当前选择仅保留在内存中。');
    } else {
      setThemeNotice(null);
    }
    void publishSharedState({
      sourceSurface: 'config',
      theme: saved.theme,
    });
  }, []);

  const handleSelectPalette = useCallback(
    (paletteId: ThemePaletteId) => {
      applyThemeSelection({ paletteId, tint: theme.tint });
    },
    [applyThemeSelection, theme.tint],
  );

  const handleSelectTint = useCallback(
    (tint: ThemeTint) => {
      applyThemeSelection({ paletteId: theme.paletteId, tint });
    },
    [applyThemeSelection, theme.paletteId],
  );

  const [dragState, setDragState] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = dragState;

  const refreshDiagnostics = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const diag = await invoke<HotkeyDiagnostics>('get_hotkey_diagnostics');
      setDiagnostics(diag);
    } catch (err) {
      setBanner({
        kind: 'warn',
        text: '诊断信息暂不可用。',
        detail: `Diagnostics unavailable: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }, []);

  const loadFromStore = useCallback(
    async (label: string) => {
      const res = await store.load();
      if (!res.ok) {
        setBanner({
          kind: 'error',
          text: '工作区状态读取失败，已保留当前界面。',
          detail: `${label} failed (${res.code}): ${res.error}`,
        });
        return;
      }
      if (res.value === null) {
        const fresh = createDefaultWorkspaceState();
        setWorkspace(fresh);
        setSelectedHotkey(fresh.hotkey);
        setBanner({
          kind: 'info',
          text: '未找到历史布局，已加载默认工作区。',
          detail: `${label}: no prior state; loaded default rev ${fresh.revision}.`,
        });
        return;
      }
      const offlineCount = res.value.items.filter((item) => item.offline).length;
      setWorkspace(res.value);
      setSelectedHotkey(res.value.hotkey);
      setBanner({
        kind: offlineCount > 0 ? 'warn' : 'info',
        text:
          offlineCount > 0
            ? `已恢复工作区，保留了 ${offlineCount} 个离线占位项。`
            : '工作区已恢复。',
        detail: `${label}: restored rev ${res.value.revision}${
          offlineCount > 0 ? ` (${offlineCount} offline slot(s) preserved)` : ''
        }.`,
      });
    },
    [store],
  );

  const refreshHostDiagnostics = useCallback(async () => {
    const diag = await getDesktopHostDiagnostics();
    setHostDiag(diag);
  }, []);

  useEffect(() => {
    void loadFromStore('Startup');
    void refreshDiagnostics();
    void refreshHostDiagnostics();
    void fetchSharedDesktopState().then((snapshot) => {
      if (!snapshot) return;
      if (snapshot.theme) {
        setTheme(snapshot.theme);
      }
      if (snapshot.selectedCommTaskSet) {
        setSelectedCommTask(snapshot.selectedCommTask);
      }
    });
  }, [loadFromStore, refreshDiagnostics, refreshHostDiagnostics]);

  useEffect(() => {
    const unsubTheme = subscribeThemeStorage((nextTheme) => {
      setTheme(nextTheme);
    });
    const unsubShared = subscribeSharedState('config', {
      onTheme: (nextTheme) => setTheme(nextTheme),
      onSelectedCommTask: (nextSel) => setSelectedCommTask(nextSel),
      onWorkspaceRevision: () => {
        void loadFromStore('Synced');
      },
      onCommRefreshTick: () => {
        void refreshCommunication(false);
      },
    });
    return () => {
      unsubTheme();
      unsubShared();
    };
  }, [loadFromStore, refreshCommunication]);

  const commitCandidate = useCallback(
    async (candidate: WorkspaceState, successText: string) => {
      const outcome = await commitWithRollback(store, workspaceRef.current, candidate);
      setWorkspace(outcome.committed);
      if (outcome.rolledBack) {
        setBanner({
          kind: 'error',
          text: '布局保存失败，已自动回滚到上一状态。',
          detail: outcome.error ?? 'Save failed; rolled back.',
        });
      } else {
        void publishSharedState({
          sourceSurface: 'config',
          workspaceRevision: outcome.committed.revision,
        });
        setBanner({
          kind: 'info',
          text: '布局已保存。',
          detail: `${successText} (rev ${outcome.committed.revision})`,
        });
      }
    },
    [store],
  );

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const current = dragRef.current;
      if (!current || e.pointerId !== current.pointerId) return;

      const dist = Math.hypot(e.clientX - current.startX, e.clientY - current.startY);
      const active = current.active || dist > 6;
      const hoverTarget = active ? parseDropTargetAtPoint(e.clientX, e.clientY) : null;

      setDragState({
        ...current,
        currentX: e.clientX,
        currentY: e.clientY,
        active,
        hoverTarget,
      });
    };

    const handlePointerUp = (e: PointerEvent) => {
      const current = dragRef.current;
      if (!current || e.pointerId !== current.pointerId) return;

      setDragState(null);
      if (!current.active) return;

      const finalTarget = parseDropTargetAtPoint(e.clientX, e.clientY) ?? current.hoverTarget;
      const moved = moveItem(workspaceRef.current, current.itemId, finalTarget);
      if (!moved.changed) {
        const isRejection =
          moved.reason === 'REJECTED_CYCLE' ||
          moved.reason === 'REJECTED_CAPACITY' ||
          moved.reason === 'REJECTED_BOUNDS' ||
          moved.reason === 'REJECTED_OVERLAP';
        setBanner({
          kind: isRejection ? 'warn' : 'info',
          text: isRejection ? '无法移动到该位置，布局未更改。' : '已取消移动，位置未更改。',
          detail: `Move rejected (${moved.reason}: ${describeRejection(moved.reason)}); rev ${workspaceRef.current.revision} unchanged.`,
        });
        return;
      }

      void commitCandidate(moved.state, `Moved ${current.itemId}`);
    };

    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dragRef.current) {
        e.preventDefault();
        e.stopPropagation();
        setDragState(null);
        setBanner({
          kind: 'info',
          text: '已取消拖动，位置未更改。',
          detail: 'Drag cancelled via Escape (zero side effects).',
        });
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('keydown', handleKeyDownCapture, { capture: true });

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDownCapture, { capture: true });
    };
  }, [commitCandidate]);

  const handleStartDrag = useCallback(
    (itemId: string, event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      setDragState({
        itemId,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        currentX: event.clientX,
        currentY: event.clientY,
        active: false,
        hoverTarget: null,
      });
    },
    [],
  );

  const handleResize = useCallback(
    (itemId: string, nextSize?: ItemSize) => {
      const resized = cycleItemSize(workspaceRef.current, itemId, nextSize);
      if (!resized.changed) {
        if (resized.reason === 'REJECTED_BOUNDS' || resized.reason === 'REJECTED_OVERLAP') {
          const item = workspaceRef.current.items.find((entry) => entry.id === itemId);
          const label = item?.label ?? itemId;
          setBanner({
            kind: 'warn',
            text: `无法调整「${label}」的尺寸，布局未更改。`,
            detail: `Resize rejected for ${label} (${resized.reason}: ${describeRejection(
              resized.reason,
            )}); rev ${workspaceRef.current.revision} unchanged.`,
          });
        }
        return;
      }
      void commitCandidate(resized.state, `Resized ${itemId}`);
    },
    [commitCandidate],
  );

  const handleSwitchScene = useCallback(
    (sceneId: SceneId) => {
      const next = switchScene(workspaceRef.current, sceneId);
      if (next === workspaceRef.current) return;
      void commitCandidate(next, `Switched to ${sceneId}`);
    },
    [commitCandidate],
  );

  const handleToggleFolder = useCallback((folderId: string) => {
    setOpenFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  }, []);

  const handleToggleFault = useCallback(() => {
    const next = !faultInjected;
    store.setFaultInjection(next);
    setFaultInjected(next);
    setBanner({
      kind: next ? 'warn' : 'info',
      text: next
        ? 'Save fault injection ENABLED: layout edits will fail to save and roll back.'
        : 'Save fault injection DISABLED.',
    });
  }, [faultInjected, store]);

  const handleInvokeCommand = useCallback(
    async (command: NamedCommand) => {
      try {
        const receipt = await invokeNamedCommand(command);
        setReceipts((prev) => [receipt, ...prev].slice(0, 8));
        if (command === 'MAL_REFRESH' || command === 'MAL_PING') {
          await refreshCommunication(true);
        }
      } catch (err) {
        setBanner({
          kind: 'error',
          text: '命令执行失败。',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [refreshCommunication],
  );

  const handleSimulateOfflineSlot = useCallback(async () => {
    const rawCandidate = {
      ...workspaceRef.current,
      revision: workspaceRef.current.revision + 1,
      items: [
        ...workspaceRef.current.items.filter((entry) => entry.id !== 'widget-unknown-slot'),
        {
          id: 'widget-unknown-slot',
          kind: 'widget',
          label: 'Legacy Unknown Plugin',
          size: '1x1',
          ownerId: 'scene-1',
          slot: 11,
          widgetKey: 'unrecognized-widget-v0',
        },
      ],
    };
    const restored = sanitizeRestoredState(rawCandidate);
    await commitCandidate(
      restored.state,
      `Preserved offline slots: ${restored.recoveredOfflineSlots.join(', ') || 'none'}`,
    );
  }, [commitCandidate]);

  const handleApplyHotkey = useCallback(async () => {
    if (!isTauriRuntime()) {
      setBanner({
        kind: 'warn',
        text: '当前为浏览器预览，全局热键需要桌面端运行。',
        detail: `Browser preview: hotkey '${selectedHotkey}' requires Tauri Windows host.`,
      });
      return;
    }
    try {
      const registered = await invoke<string>('set_global_hotkey', {
        shortcut: selectedHotkey,
      });
      await commitCandidate(
        {
          ...workspaceRef.current,
          revision: workspaceRef.current.revision + 1,
          hotkey: registered,
        },
        `Registered global hotkey ${registered}`,
      );
      await refreshDiagnostics();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: '全局热键注册失败。',
        detail: `Hotkey registration failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      await refreshDiagnostics();
    }
  }, [commitCandidate, refreshDiagnostics, selectedHotkey]);

  const handleRunSelfProbe = useCallback(async () => {
    if (!isTauriRuntime()) {
      setBanner({
        kind: 'warn',
        text: '焦点自检需要桌面端运行。',
        detail: '50x HWND focus self-probe requires Tauri Windows runtime.',
      });
      return;
    }
    setBanner({
      kind: 'info',
      text: 'Running 50x internal show/hide & HWND focus probe (distinct from external physical hotkey)...',
    });
    try {
      const diag = await invoke<HotkeyDiagnostics>('run_hotkey_self_probe', { iterations: 50 });
      setDiagnostics(diag);
      setBanner({
        kind: diag.focusReturnFailures > 0 ? 'warn' : 'info',
        text:
          diag.focusReturnFailures > 0
            ? `焦点自检发现 ${diag.focusReturnFailures} 次异常。`
            : '焦点自检已完成。',
        detail: `50x self-probe finished: failures=${diag.focusReturnFailures}/${diag.focusReturnAttempts}, p50=${diag.p50LatencyMs.toFixed(
          2,
        )}ms, p95=${diag.p95LatencyMs.toFixed(2)}ms`,
      });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: '焦点自检执行失败。',
        detail: `Self-probe failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }, []);

  const handleToggleDesktopMode = useCallback(async () => {
    setHostBusy(true);
    try {
      const next = await setDesktopMode(!hostDiag.desktopModeEnabled);
      setHostDiag(next);
      if (next.fallbackActive && next.fallbackReason) {
        setBanner({
          kind: 'warn',
          text: next.fallbackReason,
          detail: `Desktop host fallback: zOrder=${next.zOrderStatus}, detail=${next.zOrderDetail}`,
        });
      } else if (next.desktopModeEnabled) {
        void publishSharedState({
          sourceSurface: 'config',
          theme,
          selectedCommTask,
          workspaceRevision: workspaceRef.current.revision,
        });
      }
    } finally {
      setHostBusy(false);
    }
  }, [hostDiag.desktopModeEnabled, selectedCommTask, theme]);

  const handleToggleComponentWindow = useCallback(
    async (label: (typeof COMPONENT_SURFACE_LABELS)[number], visible: boolean) => {
      setHostBusy(true);
      try {
        const next = await setComponentVisibility(label, visible);
        setHostDiag(next);
        if (next.fallbackActive && next.fallbackReason) {
          setBanner({
            kind: 'warn',
            text: next.fallbackReason,
            detail: `Component visibility fallback (${label}): ${next.zOrderDetail}`,
          });
        } else if (visible) {
          void publishSharedState({
            sourceSurface: 'config',
            theme,
            selectedCommTask,
            workspaceRevision: workspaceRef.current.revision,
          });
        }
      } finally {
        setHostBusy(false);
      }
    },
    [selectedCommTask, theme],
  );

  const handleReapplyDesktopLayer = useCallback(async () => {
    setHostBusy(true);
    try {
      const next = await reapplyDesktopLayer();
      setHostDiag(next);
    } finally {
      setHostBusy(false);
    }
  }, []);

  const ownership = useMemo(() => validateUniqueOwnership(workspace), [workspace]);
  const dockItems = useMemo(
    () => workspace.items.filter((item) => item.ownerId === 'dock'),
    [workspace.items],
  );
  const draggingItem = dragState?.active
    ? (workspace.items.find((item) => item.id === dragState.itemId) ?? null)
    : null;
  const ghostCheck =
    draggingItem && dragState?.hoverTarget
      ? draggingItem.ownerId === dragState.hoverTarget.ownerId &&
        draggingItem.slot === dragState.hoverTarget.slot
        ? { ok: true, reason: 'CANCELLED_SAME' as const }
        : canPlaceItem(
            workspace,
            draggingItem.id,
            dragState.hoverTarget.ownerId,
            dragState.hoverTarget.slot,
            draggingItem.size,
          )
      : null;

  const showBanner = Boolean(
    banner && (engineeringMode || banner.kind === 'error' || banner.kind === 'warn'),
  );

  return (
    <div
      className={`wb-shell ${engineeringMode ? 'is-engineering-mode' : ''}`}
      data-engineering-mode={engineeringMode ? 'on' : 'off'}
      data-theme-palette={theme.paletteId}
      data-theme-tint={theme.tint}
      data-theme-mode={resolvedMaterial.mode}
    >
      <header className="wb-topbar">
        <div className="wb-brand">
          <strong>Litorbit</strong>
          {engineeringMode && (
            <>
              <span className="wb-meta">rev {workspace.revision}</span>
              <span className="wb-meta">
                {isTauriRuntime() ? 'Tauri2/WebView2' : 'BrowserPreview'}
              </span>
            </>
          )}
        </div>

        <nav className="wb-scene-tabs" aria-label="场景">
          {(['scene-1', 'scene-2'] as const).map((sceneId) => (
            <button
              key={sceneId}
              type="button"
              className={`wb-tab ${workspace.activeScene === sceneId ? 'is-active' : ''}`}
              onClick={() => handleSwitchScene(sceneId)}
            >
              {sceneId === 'scene-1' ? '场景 1' : '场景 2'}
            </button>
          ))}
        </nav>

        <div className="wb-topbar-actions">
          <button
            type="button"
            className={`wb-btn wb-eng-toggle ${engineeringMode ? 'is-active' : ''}`}
            aria-pressed={engineeringMode}
            onClick={() => setEngineeringMode((prev) => !prev)}
          >
            {engineeringMode ? '退出工程模式' : '工程模式'}
          </button>

          {engineeringMode && (
            <details className="wb-engineering-disclosure wb-toolbar-disclosure">
              <summary className="wb-engineering-summary">工程调试</summary>
              <div className="wb-toolbar wb-engineering-body">
                <span className="wb-meta">
                  ownership={ownership.ok ? 'UNIQUE_OK' : 'INVALID'}
                </span>
                <button
                  type="button"
                  className={`wb-btn ${faultInjected ? 'is-danger' : ''}`}
                  onClick={handleToggleFault}
                >
                  {faultInjected ? 'Fault Injection: ON' : 'Fault Injection: OFF'}
                </button>
                <button
                  type="button"
                  className="wb-btn"
                  onClick={() => void loadFromStore('Manual Reload')}
                >
                  Simulate Restart Load
                </button>
                <button
                  type="button"
                  className="wb-btn"
                  onClick={() => void handleSimulateOfflineSlot()}
                >
                  Test Offline Slot
                </button>
              </div>
            </details>
          )}
        </div>
      </header>

      {showBanner && banner && (
        <div
          className={`wb-banner banner-${banner.kind}`}
          role={banner.kind === 'error' ? 'alert' : 'status'}
        >
          <div className="wb-banner-content">
            <span>{banner.text}</span>
            {engineeringMode && banner.detail && (
              <span className="wb-banner-detail">{banner.detail}</span>
            )}
          </div>
          {engineeringMode && (
            <span className="wb-meta">
              Tip: Drag card headers across Scene/Folder/Dock; press Esc to cancel without saving.
            </span>
          )}
        </div>
      )}

      <main className="wb-main">
        <div className="wb-workspace-col">
          <Scene
            sceneId={workspace.activeScene}
            allItems={workspace.items}
            openFolders={openFolders}
            malState={malState}
            draggingItem={draggingItem}
            hoverTarget={dragState?.active ? dragState.hoverTarget : null}
            showSlotMeta={engineeringMode}
            onToggleFolder={handleToggleFolder}
            onStartDrag={handleStartDrag}
            onResize={handleResize}
            onInvokeCommand={(cmd) => void handleInvokeCommand(cmd)}
          />
          <CommunicationWorkspace
            eventSet={commEventSet}
            sourceLabel={commResult.sourceLabel}
            sourceStatus={commResult.status}
            errorCode={commResult.errorCode}
            loading={commLoading}
            taskOptions={commTaskOptions}
            selectedTask={selectedCommTask}
            onSelectTask={handleSelectCommTask}
            onRefresh={() => void refreshCommunication(true)}
          />
        </div>

        <div className="wb-side-col">
          <CommunicationEdgeRail
            eventSet={commEventSet}
            sourceStatus={commResult.status}
            loading={commLoading}
            onRefresh={() => void refreshCommunication(true)}
            onOpenWorkspace={handleFocusCommWorkspace}
          />
          {engineeringMode && (
            <Launcher
              receipts={receipts}
              onInvokeCommand={(cmd) => void handleInvokeCommand(cmd)}
            />
          )}

          <section className="wb-panel wb-theme-panel" aria-label="主题设置">
            <h3>主题</h3>
            <fieldset className="wb-theme-group">
              <legend>配色</legend>
              <div className="wb-theme-options">
                {THEME_PALETTES.map((palette) => {
                  const selected = theme.paletteId === palette.id;
                  return (
                    <button
                      key={palette.id}
                      type="button"
                      className={`wb-theme-chip ${selected ? 'is-selected' : ''}`}
                      aria-pressed={selected}
                      onClick={() => handleSelectPalette(palette.id)}
                    >
                      <span
                        className="wb-theme-swatch"
                        style={{ backgroundColor: palette.baseHex }}
                        aria-hidden="true"
                      />
                      <span>{palette.name}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <fieldset className="wb-theme-group">
              <legend>染色强度</legend>
              <div className="wb-theme-options">
                {THEME_TINTS.map((tint) => {
                  const selected = theme.tint === tint;
                  return (
                    <button
                      key={tint}
                      type="button"
                      className={`wb-theme-chip ${selected ? 'is-selected' : ''}`}
                      aria-pressed={selected}
                      onClick={() => handleSelectTint(tint)}
                    >
                      <span>{THEME_TINT_LABELS[tint]}</span>
                      {engineeringMode && (
                        <span className="wb-theme-strength">{THEME_TINT_STRENGTH[tint]}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {themeNotice && (
              <p className="wb-theme-notice" role="status">
                {themeNotice}
              </p>
            )}
          </section>

          <section className="wb-panel wb-desktop-host-panel" aria-label="桌面组件窗口设置">
            <h3>桌面组件窗口</h3>
            <p className="wb-meta">
              {hostDiag.desktopModeEnabled
                ? '独立桌面组件已开启（非置顶，正常应用窗口保持在上方）。'
                : hostDiag.fallbackActive
                  ? hostDiag.fallbackReason ?? '当前处于主窗口安全模式。'
                  : '独立桌面组件未开启，仅在当前主窗口运行。'}
            </p>
            <div className="wb-btn-wrap">
              <button
                type="button"
                className={`wb-btn ${hostDiag.desktopModeEnabled ? 'is-active' : ''}`}
                disabled={hostBusy || !isTauriRuntime()}
                onClick={() => void handleToggleDesktopMode()}
              >
                {hostDiag.desktopModeEnabled ? '关闭桌面组件' : '开启桌面组件'}
              </button>
              {hostDiag.desktopModeEnabled && (
                <button
                  type="button"
                  className="wb-btn"
                  disabled={hostBusy}
                  onClick={() => void handleReapplyDesktopLayer()}
                >
                  重新对齐层级
                </button>
              )}
              {isTauriRuntime() && (
                <button
                  type="button"
                  className="wb-btn"
                  onClick={() => void exitApplication()}
                >
                  退出应用
                </button>
              )}
            </div>

            {isTauriRuntime() && (
              <div className="wb-theme-options" role="group" aria-label="组件窗口开关">
                {COMPONENT_SURFACE_LABELS.map((label) => {
                  const winDiag = hostDiag.windows.find((w) => w.label === label);
                  const visible = winDiag?.visible ?? false;
                  return (
                    <button
                      key={label}
                      type="button"
                      className={`wb-theme-chip ${visible ? 'is-selected' : ''}`}
                      aria-pressed={visible}
                      disabled={hostBusy}
                      onClick={() => void handleToggleComponentWindow(label, !visible)}
                    >
                      <span>{COMPONENT_SURFACE_TITLES[label]}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {engineeringMode && (
            <details className="wb-panel wb-engineering-disclosure">
              <summary className="wb-engineering-summary">工程诊断与热键设置</summary>
              <section className="wb-engineering-body" aria-label="Windows Hotkey and IME Diagnostics">
                <h3>Desktop Host Diagnostics</h3>
                <dl className="wb-diag-grid">
                  <dt>Desktop Host</dt>
                  <dd>
                    {hostDiag.desktopHost.found
                      ? `${hostDiag.desktopHost.hostClass} (${hostDiag.desktopHost.hwndHex}) verified=${String(hostDiag.desktopHost.processVerified)}`
                      : `UNKNOWN (${hostDiag.desktopHost.detail})`}
                  </dd>
                  <dt>Z-Order</dt>
                  <dd>
                    {hostDiag.zOrderStatus} ({hostDiag.zOrderDetail})
                  </dd>
                  <dt>Physical Proof</dt>
                  <dd>UNKNOWN (DWM/style probes do not prove physical hit-test, blur, focus, or multi-DPI)</dd>
                </dl>
                {hostDiag.windows.length > 0 && (
                  <ul className="wb-receipt-log">
                    {hostDiag.windows.map((w) => (
                      <li key={w.label}>
                        {w.label}: visible={String(w.visible)}, hwnd={w.hwndHex}, dpi={w.dpiScale.toFixed(2)}, bounds={w.bounds.width}x{w.bounds.height}@{w.bounds.x},{w.bounds.y}, dwm={w.dwm.mode} ({w.dwm.hresultHex}), hit={w.hitBoundary.state}
                      </li>
                    ))}
                  </ul>
                )}

                <h3>Hotkey, Focus & IME Probe</h3>
                <div className="wb-hotkey-row">
                  <select
                    value={selectedHotkey}
                    onChange={(e) => setSelectedHotkey(e.target.value)}
                    aria-label="Global Hotkey Preset"
                  >
                    {HOTKEY_PRESETS.map((preset) => (
                      <option key={preset} value={preset}>
                        {preset}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="wb-btn" onClick={() => void handleApplyHotkey()}>
                    Apply Hotkey
                  </button>
                </div>
                <div className="wb-btn-wrap">
                  <button type="button" className="wb-btn" onClick={() => void handleRunSelfProbe()}>
                    Run 50x Self-Probe
                  </button>
                  <button type="button" className="wb-btn" onClick={() => void refreshDiagnostics()}>
                    Refresh Diagnostics
                  </button>
                </div>
                <input
                  type="text"
                  className="wb-ime-input"
                  value={imeTestValue}
                  onChange={(e) => setImeTestValue(e.target.value)}
                  placeholder="IME composition check (中文输入法组字测试)"
                />
                {diagnostics ? (
                  <dl className="wb-diag-grid">
                    <dt>Shortcut</dt>
                    <dd>{diagnostics.shortcut}</dd>
                    <dt>Source</dt>
                    <dd>{diagnostics.lastSource}</dd>
                    <dt>Invocations</dt>
                    <dd>{diagnostics.totalInvocations}</dd>
                    <dt>Focus Failures</dt>
                    <dd>
                      {diagnostics.focusReturnFailures}/{diagnostics.focusReturnAttempts} (
                      {(diagnostics.failureRate * 100).toFixed(1)}%)
                    </dd>
                    <dt>Latency p50 / p95</dt>
                    <dd>
                      {diagnostics.p50LatencyMs.toFixed(2)}ms / {diagnostics.p95LatencyMs.toFixed(2)}ms
                    </dd>
                    <dt>Last Focus</dt>
                    <dd>{diagnostics.lastFocusResult}</dd>
                    <dt>DPI / Monitors</dt>
                    <dd>{diagnostics.dpiInfo}</dd>
                    <dt>Platform</dt>
                    <dd>{diagnostics.platform}</dd>
                    {diagnostics.lastError && (
                      <>
                        <dt>Last Error</dt>
                        <dd className="wb-err-text">{diagnostics.lastError}</dd>
                      </>
                    )}
                  </dl>
                ) : (
                  <p className="wb-meta">
                    Host diagnostics: UNKNOWN (start via Tauri desktop window to inspect Windows HWND/DPI).
                  </p>
                )}
              </section>
            </details>
          )}
        </div>
      </main>

      <Dock
        items={dockItems}
        draggingItem={draggingItem}
        hoverTarget={dragState?.active ? dragState.hoverTarget : null}
        onStartDrag={handleStartDrag}
        onResize={handleResize}
        onInvokeCommand={(cmd) => void handleInvokeCommand(cmd)}
      />

      {dragState?.active && draggingItem && (
        <div
          className="wb-drag-ghost"
          style={{ left: dragState.currentX + 12, top: dragState.currentY + 12 }}
        >
          {engineeringMode ? (
            <>
              Dragging: <strong>{draggingItem.label}</strong> ({draggingItem.size})
              {dragState.hoverTarget
                ? (() => {
                    const coords = getItemCoords(
                      dragState.hoverTarget.ownerId,
                      dragState.hoverTarget.slot,
                    );
                    const coordText = `${dragState.hoverTarget.ownerId}#${dragState.hoverTarget.slot} r${
                      coords.row + 1
                    }c${coords.col + 1}`;
                    if (!ghostCheck) return ` -> ${coordText}`;
                    if (ghostCheck.reason === 'CANCELLED_SAME') return ` -> ${coordText} (same slot)`;
                    return ghostCheck.ok
                      ? ` -> ${coordText} (valid)`
                      : ` -> ${coordText} (BLOCKED: ${ghostCheck.reason})`;
                  })()
                : ' (invalid target, Esc to cancel)'}
            </>
          ) : (
            <>
              拖动中：<strong>{draggingItem.label}</strong>
              {dragState.hoverTarget
                ? !ghostCheck
                  ? '（移至目标区域）'
                  : ghostCheck.reason === 'CANCELLED_SAME'
                    ? '（原位置）'
                    : ghostCheck.ok
                      ? '（可放置）'
                      : '（无法放置）'
                : '（移至目标区域，按 Esc 取消）'}
            </>
          )}
        </div>
      )}
    </div>
  );
}
