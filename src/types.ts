export type SceneId = 'scene-1' | 'scene-2';
export type ComponentWindowLabel = 'dock' | 'timer' | 'mal' | 'comm-rail';
export type DesktopSurfaceId = 'config' | ComponentWindowLabel;
export type ItemSize = '1x1' | '2x1' | '2x2';
export type ItemKind = 'folder' | 'widget' | 'shortcut';
export type ContainerId = SceneId | 'dock' | `folder:${string}`;

export type KnownWidgetKey = 'mal-status' | 'pomodoro-entry' | 'gacha-entry';

export type NamedCommand =
  | 'OPEN_POMODORO_ENTRY'
  | 'OPEN_GACHA_ENTRY'
  | 'MAL_REFRESH'
  | 'MAL_PING'
  | 'TOGGLE_FAULT_INJECTION';

export interface LayoutItem {
  id: string;
  kind: ItemKind;
  label: string;
  size: ItemSize;
  ownerId: ContainerId;
  slot: number;
  widgetKey?: string;
  commandName?: NamedCommand;
  offline?: boolean;
}

export interface WorkspaceState {
  schemaVersion: 1;
  revision: number;
  activeScene: SceneId;
  items: LayoutItem[];
  hotkey: string;
}

export interface DropTarget {
  ownerId: ContainerId;
  slot: number;
}

export type StorageErrorCode = 'IO_ERROR' | 'CORRUPT' | 'INJECTED_FAULT';

export type StorageResult<T> =
  | { ok: true; value: T; revision: number }
  | { ok: false; error: string; code: StorageErrorCode };

export interface OwnershipValidation {
  ok: boolean;
  duplicates: string[];
  orphans: string[];
  invalidSlots: string[];
  cycles: string[];
}

export type MoveReason =
  | 'MOVED'
  | 'CANCELLED_INVALID'
  | 'CANCELLED_SAME'
  | 'REJECTED_CYCLE'
  | 'REJECTED_CAPACITY'
  | 'REJECTED_BOUNDS'
  | 'REJECTED_OVERLAP';

export interface GridDimensions {
  cols: number;
  rows: number;
  capacity: number;
}

export interface GridSpan {
  colSpan: number;
  rowSpan: number;
}

export interface GridCoords {
  col: number;
  row: number;
}

export interface PlacementCheck {
  ok: boolean;
  reason: MoveReason;
  cells: number[] | null;
}

export interface ContainerSlotCell {
  slot: number;
  col: number;
  row: number;
  colSpan: number;
  rowSpan: number;
  item: LayoutItem | null;
}

export interface DropPreviewBox {
  col: number;
  row: number;
  colSpan: number;
  rowSpan: number;
  valid: boolean;
  reason: MoveReason;
  cells: number[];
}

export interface MoveResult {
  state: WorkspaceState;
  changed: boolean;
  reason: MoveReason;
}

export interface ResizeResult {
  state: WorkspaceState;
  changed: boolean;
  reason: 'RESIZED' | 'UNCHANGED' | 'NOT_FOUND' | 'REJECTED_BOUNDS' | 'REJECTED_OVERLAP';
}

export interface RestoreResult {
  state: WorkspaceState;
  recoveredOfflineSlots: string[];
  droppedInvalid: string[];
}

export interface MalFeedItem {
  id: string;
  title: string;
  progress: string;
  updatedAtMs: number;
}

export type MalEvent =
  | { type: 'SNAPSHOT'; seq: number; snapshot: MalFeedItem[] }
  | { type: 'DELTA'; seq: number; baseSeq: number; updatedAtMs: number; patch: MalFeedItem }
  | { type: 'DISCONNECT'; reason: string }
  | { type: 'TIMEOUT'; timeoutMs: number };

export interface MalAdapterState {
  connection: 'CONNECTED' | 'DISCONNECTED' | 'TIMEOUT';
  status: 'OK' | 'UNKNOWN';
  lastAppliedSeq: number;
  items: MalFeedItem[];
  staleEventsDropped: number;
  lastReason: string | null;
}

export interface NamedCommandReceipt {
  command: NamedCommand;
  accepted: boolean;
  timestampMs: number;
  detail: string;
}

export interface LearningToolEntry {
  id: 'pomodoro' | 'gacha';
  label: string;
  commandName: Extract<NamedCommand, 'OPEN_POMODORO_ENTRY' | 'OPEN_GACHA_ENTRY'>;
  summary: string;
}

export interface HotkeyDiagnostics {
  shortcut: string;
  totalInvocations: number;
  focusReturnAttempts: number;
  focusReturnFailures: number;
  failureRate: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  lastFocusResult: string;
  lastSource: 'EXTERNAL_HOTKEY' | 'INTERNAL_SELF_PROBE' | 'NONE';
  dpiInfo: string;
  platform: string;
  lastError: string | null;
}

export interface DragState {
  itemId: string;
  pointerId: number;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  active: boolean;
  hoverTarget: DropTarget | null;
}
