export type FocusTimerStatus = 'idle' | 'running' | 'paused' | 'completed';

export interface FocusTask {
  id: string;
  title: string;
  done: boolean;
  createdAtMs: number;
}

export interface FocusTimerState {
  schemaVersion: 1;
  status: FocusTimerStatus;
  durationMs: number;
  remainingMs: number;
  endsAtMs: number | null;
  tasks: FocusTask[];
  updatedAtMs: number;
}

export interface FocusStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface FocusReadResult {
  state: FocusTimerState;
  recovered: boolean;
  error: string | null;
}

export interface FocusSaveResult {
  ok: boolean;
  error: string | null;
}

export interface FocusTimerSnapshot {
  state: FocusTimerState;
  remainingMs: number;
  isRunning: boolean;
  remainingRatio: number;
  storageError: string | null;
}

export const FOCUS_TIMER_STORAGE_KEY = 'litorbit.focus-timer.v1';
export const DEFAULT_FOCUS_DURATION_MS = 25 * 60 * 1000;
export const MAX_FOCUS_TASKS = 50;
export const MAX_FOCUS_TASK_TITLE_LENGTH = 120;

const VALID_STATUSES: ReadonlySet<FocusTimerStatus> = new Set([
  'idle',
  'running',
  'paused',
  'completed',
]);

let taskIdSeq = 0;

function defaultTaskId(nowMs: number): string {
  taskIdSeq += 1;
  return `task-${nowMs}-${taskIdSeq}`;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function createDefaultFocusState(
  nowMs = Date.now(),
  durationMs = DEFAULT_FOCUS_DURATION_MS,
): FocusTimerState {
  const safeDuration = isFinitePositive(durationMs) ? Math.round(durationMs) : DEFAULT_FOCUS_DURATION_MS;
  return {
    schemaVersion: 1,
    status: 'idle',
    durationMs: safeDuration,
    remainingMs: safeDuration,
    endsAtMs: null,
    tasks: [],
    updatedAtMs: isFiniteNonNegative(nowMs) ? nowMs : 0,
  };
}

export function computeRemainingMs(state: FocusTimerState, nowMs = Date.now()): number {
  const safeDuration = isFinitePositive(state.durationMs)
    ? state.durationMs
    : DEFAULT_FOCUS_DURATION_MS;
  if (
    state.status === 'running' &&
    typeof state.endsAtMs === 'number' &&
    Number.isFinite(state.endsAtMs)
  ) {
    return Math.max(0, Math.min(safeDuration, state.endsAtMs - nowMs));
  }
  const safeRemaining = isFiniteNonNegative(state.remainingMs) ? state.remainingMs : 0;
  return Math.max(0, Math.min(safeDuration, safeRemaining));
}

export function computeRemainingRatio(state: FocusTimerState, nowMs = Date.now()): number {
  const safeDuration = isFinitePositive(state.durationMs)
    ? state.durationMs
    : DEFAULT_FOCUS_DURATION_MS;
  const remaining = computeRemainingMs(state, nowMs);
  return Math.max(0, Math.min(1, remaining / safeDuration));
}

export function isFocusTimerActivelyRunning(
  state: FocusTimerState,
  nowMs = Date.now(),
): boolean {
  return (
    state.status === 'running' &&
    typeof state.endsAtMs === 'number' &&
    Number.isFinite(state.endsAtMs) &&
    state.endsAtMs > nowMs
  );
}

export function reconcileFocusTimer(
  state: FocusTimerState,
  nowMs = Date.now(),
): FocusTimerState {
  if (state.status !== 'running') {
    return state;
  }
  if (typeof state.endsAtMs !== 'number' || !Number.isFinite(state.endsAtMs)) {
    const safeRemaining = computeRemainingMs(
      { ...state, status: 'paused', endsAtMs: null },
      nowMs,
    );
    return {
      ...state,
      status: safeRemaining > 0 ? 'paused' : 'completed',
      remainingMs: safeRemaining,
      endsAtMs: null,
      updatedAtMs: nowMs,
    };
  }
  const remaining = computeRemainingMs(state, nowMs);
  if (remaining <= 0) {
    return {
      ...state,
      status: 'completed',
      remainingMs: 0,
      endsAtMs: null,
      updatedAtMs: nowMs,
    };
  }
  return state;
}

export function startFocusTimer(
  state: FocusTimerState,
  nowMs = Date.now(),
): FocusTimerState {
  const current = reconcileFocusTimer(state, nowMs);
  if (current.status === 'running') {
    return current;
  }
  const safeDuration = isFinitePositive(current.durationMs)
    ? current.durationMs
    : DEFAULT_FOCUS_DURATION_MS;
  const nextRemaining =
    current.status === 'completed' || current.remainingMs <= 0
      ? safeDuration
      : Math.min(safeDuration, current.remainingMs);

  return {
    ...current,
    status: 'running',
    durationMs: safeDuration,
    remainingMs: nextRemaining,
    endsAtMs: nowMs + nextRemaining,
    updatedAtMs: nowMs,
  };
}

export function pauseFocusTimer(
  state: FocusTimerState,
  nowMs = Date.now(),
): FocusTimerState {
  if (state.status !== 'running') {
    return reconcileFocusTimer(state, nowMs);
  }
  const remaining = computeRemainingMs(state, nowMs);
  if (remaining <= 0) {
    return {
      ...state,
      status: 'completed',
      remainingMs: 0,
      endsAtMs: null,
      updatedAtMs: nowMs,
    };
  }
  return {
    ...state,
    status: 'paused',
    remainingMs: remaining,
    endsAtMs: null,
    updatedAtMs: nowMs,
  };
}

export function resetFocusTimer(
  state: FocusTimerState,
  nowMs = Date.now(),
): FocusTimerState {
  const safeDuration = isFinitePositive(state.durationMs)
    ? state.durationMs
    : DEFAULT_FOCUS_DURATION_MS;
  return {
    ...state,
    status: 'idle',
    durationMs: safeDuration,
    remainingMs: safeDuration,
    endsAtMs: null,
    updatedAtMs: nowMs,
  };
}

export function addFocusTask(
  state: FocusTimerState,
  rawTitle: string,
  nowMs = Date.now(),
  idFactory: () => string = () => defaultTaskId(nowMs),
): FocusTimerState {
  const title = rawTitle.trim().slice(0, MAX_FOCUS_TASK_TITLE_LENGTH);
  if (!title || state.tasks.length >= MAX_FOCUS_TASKS) {
    return state;
  }
  const nextTask: FocusTask = {
    id: idFactory(),
    title,
    done: false,
    createdAtMs: nowMs,
  };
  return {
    ...state,
    tasks: [...state.tasks, nextTask],
    updatedAtMs: nowMs,
  };
}

export function toggleFocusTask(
  state: FocusTimerState,
  taskId: string,
  nowMs = Date.now(),
): FocusTimerState {
  let changed = false;
  const tasks = state.tasks.map((task) => {
    if (task.id !== taskId) return task;
    changed = true;
    return { ...task, done: !task.done };
  });
  if (!changed) return state;
  return {
    ...state,
    tasks,
    updatedAtMs: nowMs,
  };
}

export function removeFocusTask(
  state: FocusTimerState,
  taskId: string,
  nowMs = Date.now(),
): FocusTimerState {
  const tasks = state.tasks.filter((task) => task.id !== taskId);
  if (tasks.length === state.tasks.length) {
    return state;
  }
  return {
    ...state,
    tasks,
    updatedAtMs: nowMs,
  };
}

export function formatRemainingTime(remainingMs: number): string {
  const clampedMs = Math.max(0, Number.isFinite(remainingMs) ? remainingMs : 0);
  const totalSeconds = Math.ceil(clampedMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function getFocusStatusLabel(status: FocusTimerStatus): string {
  switch (status) {
    case 'running':
      return '计时中';
    case 'paused':
      return '已暂停';
    case 'completed':
      return '已到期';
    default:
      return '待开始';
  }
}

function sanitizeTasks(rawTasks: unknown): { tasks: FocusTask[]; dropped: number } {
  if (!Array.isArray(rawTasks)) {
    return { tasks: [], dropped: 1 };
  }
  const seen = new Set<string>();
  const tasks: FocusTask[] = [];
  let dropped = 0;

  for (const entry of rawTasks) {
    if (tasks.length >= MAX_FOCUS_TASKS) {
      dropped += 1;
      continue;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      dropped += 1;
      continue;
    }
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const title =
      typeof record.title === 'string'
        ? record.title.trim().slice(0, MAX_FOCUS_TASK_TITLE_LENGTH)
        : '';
    if (!id || !title || seen.has(id)) {
      dropped += 1;
      continue;
    }
    seen.add(id);
    tasks.push({
      id,
      title,
      done: record.done === true,
      createdAtMs: isFiniteNonNegative(record.createdAtMs) ? record.createdAtMs : 0,
    });
  }

  return { tasks, dropped };
}

export function parseFocusTimerState(
  raw: unknown,
  nowMs = Date.now(),
): FocusReadResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      state: createDefaultFocusState(nowMs),
      recovered: true,
      error: '计时存储格式异常，已回退到默认 25:00。',
    };
  }

  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== 1) {
    return {
      state: createDefaultFocusState(nowMs),
      recovered: true,
      error: '计时存储版本不兼容，已回退到默认 25:00。',
    };
  }

  let recovered = false;
  const durationMs = isFinitePositive(record.durationMs)
    ? Math.round(record.durationMs)
    : DEFAULT_FOCUS_DURATION_MS;
  if (durationMs !== record.durationMs) {
    recovered = true;
  }

  let status: FocusTimerStatus =
    typeof record.status === 'string' && VALID_STATUSES.has(record.status as FocusTimerStatus)
      ? (record.status as FocusTimerStatus)
      : 'idle';
  if (status !== record.status) {
    recovered = true;
  }

  let remainingMs = isFiniteNonNegative(record.remainingMs)
    ? Math.min(durationMs, record.remainingMs)
    : durationMs;
  if (remainingMs !== record.remainingMs) {
    recovered = true;
  }

  let endsAtMs: number | null =
    record.endsAtMs === null
      ? null
      : typeof record.endsAtMs === 'number' && Number.isFinite(record.endsAtMs)
        ? record.endsAtMs
        : null;

  if (status === 'running') {
    if (endsAtMs === null) {
      status = remainingMs > 0 ? 'paused' : 'completed';
      recovered = true;
    } else {
      const resolvedRemaining = Math.max(0, Math.min(durationMs, endsAtMs - nowMs));
      if (resolvedRemaining <= 0) {
        status = 'completed';
        remainingMs = 0;
        endsAtMs = null;
      } else {
        remainingMs = resolvedRemaining;
      }
    }
  } else {
    endsAtMs = null;
    if (status === 'completed') {
      remainingMs = 0;
    }
  }

  const { tasks, dropped } = sanitizeTasks(record.tasks);
  if (dropped > 0) {
    recovered = true;
  }

  const updatedAtMs = isFiniteNonNegative(record.updatedAtMs) ? record.updatedAtMs : nowMs;

  return {
    state: {
      schemaVersion: 1,
      status,
      durationMs,
      remainingMs,
      endsAtMs,
      tasks,
      updatedAtMs,
    },
    recovered,
    error: recovered ? '计时存储存在异常字段，已安全恢复可用状态。' : null,
  };
}

function resolveDefaultStorage(): FocusStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function readFocusTimer(
  storage?: FocusStorageLike | null,
  nowMs = Date.now(),
): FocusReadResult {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) {
    return {
      state: createDefaultFocusState(nowMs),
      recovered: true,
      error: '计时存储不可用，当前仅保留在内存中。',
    };
  }

  let rawText: string | null = null;
  try {
    rawText = target.getItem(FOCUS_TIMER_STORAGE_KEY);
  } catch (err) {
    return {
      state: createDefaultFocusState(nowMs),
      recovered: true,
      error: `读取计时状态失败（${err instanceof Error ? err.message : String(err)}），已回退到默认值。`,
    };
  }

  if (rawText === null) {
    return {
      state: createDefaultFocusState(nowMs),
      recovered: false,
      error: null,
    };
  }

  try {
    const parsed: unknown = JSON.parse(rawText);
    return parseFocusTimerState(parsed, nowMs);
  } catch {
    return {
      state: createDefaultFocusState(nowMs),
      recovered: true,
      error: '计时存储 JSON 已损坏，已回退到默认 25:00。',
    };
  }
}

export function saveFocusTimer(
  state: FocusTimerState,
  storage?: FocusStorageLike | null,
): FocusSaveResult {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) {
    return {
      ok: false,
      error: '写入失败：存储不可用，当前计时与任务仅保留在内存中。',
    };
  }
  try {
    target.setItem(FOCUS_TIMER_STORAGE_KEY, JSON.stringify(state));
    return { ok: true, error: null };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `写入失败：${detail}。当前计时与任务仅保留在内存中。`,
    };
  }
}

// --- Shared cross-scene in-memory store synced with localStorage ---

interface SharedFocusStore {
  initialized: boolean;
  state: FocusTimerState;
  storageError: string | null;
  storageOverride: FocusStorageLike | null | undefined;
  listeners: Set<() => void>;
  storageListenerAttached: boolean;
}

const sharedStore: SharedFocusStore = {
  initialized: false,
  state: createDefaultFocusState(0),
  storageError: null,
  storageOverride: undefined,
  listeners: new Set(),
  storageListenerAttached: false,
};

function notifyListeners(): void {
  for (const listener of sharedStore.listeners) {
    listener();
  }
}

function attachWindowStorageListener(): void {
  if (sharedStore.storageListenerAttached) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  sharedStore.storageListenerAttached = true;
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== FOCUS_TIMER_STORAGE_KEY && event.key !== null) return;
    if (sharedStore.storageOverride !== undefined) return;
    syncFocusTimerFromStorage(Date.now());
  });
}

function ensureInitialized(nowMs = Date.now()): void {
  if (!sharedStore.initialized) {
    const loaded = readFocusTimer(sharedStore.storageOverride, nowMs);
    sharedStore.state = loaded.state;
    sharedStore.storageError = loaded.error;
    sharedStore.initialized = true;
    attachWindowStorageListener();
  }
}

export function getFocusTimerState(nowMs = Date.now()): FocusTimerState {
  ensureInitialized(nowMs);
  const reconciled = reconcileFocusTimer(sharedStore.state, nowMs);
  if (reconciled !== sharedStore.state) {
    sharedStore.state = reconciled;
    const saved = saveFocusTimer(reconciled, sharedStore.storageOverride);
    if (!saved.ok) {
      sharedStore.storageError = saved.error;
    }
  }
  return sharedStore.state;
}

export function getFocusTimerSnapshot(nowMs = Date.now()): FocusTimerSnapshot {
  const state = getFocusTimerState(nowMs);
  const remainingMs = computeRemainingMs(state, nowMs);
  return {
    state,
    remainingMs,
    isRunning: isFocusTimerActivelyRunning(state, nowMs),
    remainingRatio: computeRemainingRatio(state, nowMs),
    storageError: sharedStore.storageError,
  };
}

export function subscribeFocusTimer(listener: () => void): () => void {
  ensureInitialized(Date.now());
  sharedStore.listeners.add(listener);
  return () => {
    sharedStore.listeners.delete(listener);
  };
}

export function updateFocusTimer(
  updater: (prev: FocusTimerState, nowMs: number) => FocusTimerState,
  nowMs = Date.now(),
): FocusTimerSnapshot {
  ensureInitialized(nowMs);
  const current = reconcileFocusTimer(sharedStore.state, nowMs);
  const next = updater(current, nowMs);
  if (next === current && current === sharedStore.state) {
    return getFocusTimerSnapshot(nowMs);
  }
  sharedStore.state = next;
  const saved = saveFocusTimer(next, sharedStore.storageOverride);
  sharedStore.storageError = saved.ok ? null : saved.error;
  notifyListeners();
  return {
    state: sharedStore.state,
    remainingMs: computeRemainingMs(sharedStore.state, nowMs),
    isRunning: isFocusTimerActivelyRunning(sharedStore.state, nowMs),
    remainingRatio: computeRemainingRatio(sharedStore.state, nowMs),
    storageError: sharedStore.storageError,
  };
}

export function syncFocusTimerFromStorage(nowMs = Date.now()): FocusTimerSnapshot {
  const loaded = readFocusTimer(sharedStore.storageOverride, nowMs);
  sharedStore.state = loaded.state;
  sharedStore.storageError = loaded.error;
  sharedStore.initialized = true;
  notifyListeners();
  return {
    state: sharedStore.state,
    remainingMs: computeRemainingMs(sharedStore.state, nowMs),
    isRunning: isFocusTimerActivelyRunning(sharedStore.state, nowMs),
    remainingRatio: computeRemainingRatio(sharedStore.state, nowMs),
    storageError: sharedStore.storageError,
  };
}

export function resetFocusTimerStoreForTest(
  storage?: FocusStorageLike | null,
  nowMs = Date.now(),
): void {
  sharedStore.storageOverride = storage;
  sharedStore.initialized = false;
  sharedStore.storageError = null;
  ensureInitialized(nowMs);
  notifyListeners();
}
