import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FOCUS_DURATION_MS,
  FOCUS_TIMER_STORAGE_KEY,
  addFocusTask,
  computeRemainingMs,
  createDefaultFocusState,
  formatRemainingTime,
  getFocusTimerSnapshot,
  isFocusTimerActivelyRunning,
  parseFocusTimerState,
  pauseFocusTimer,
  readFocusTimer,
  removeFocusTask,
  resetFocusTimer,
  resetFocusTimerStoreForTest,
  saveFocusTimer,
  startFocusTimer,
  toggleFocusTask,
  updateFocusTimer,
  type FocusStorageLike,
} from '../focus-timer';

class MemoryFocusStorage implements FocusStorageLike {
  data = new Map<string, string>();
  failWrite = false;
  failRead = false;

  getItem(key: string): string | null {
    if (this.failRead) {
      throw new Error('Synthetic read failure');
    }
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failWrite) {
      throw new Error('Synthetic quota exceeded');
    }
    this.data.set(key, value);
  }
}

describe('focus timer state and persistence', () => {
  it('starts from 25:00 and derives remaining time from absolute deadline across sleep', () => {
    const t0 = 1_700_000_000_000;
    const idle = createDefaultFocusState(t0);
    expect(idle.durationMs).toBe(DEFAULT_FOCUS_DURATION_MS);
    expect(formatRemainingTime(idle.remainingMs)).toBe('25:00');
    expect(isFocusTimerActivelyRunning(idle, t0)).toBe(false);

    const running = startFocusTimer(idle, t0);
    expect(running.status).toBe('running');
    expect(running.endsAtMs).toBe(t0 + DEFAULT_FOCUS_DURATION_MS);
    expect(isFocusTimerActivelyRunning(running, t0)).toBe(true);

    // Simulate 10 minutes of background sleep / reload without ticking
    const tSleep = t0 + 10 * 60 * 1000;
    expect(computeRemainingMs(running, tSleep)).toBe(15 * 60 * 1000);
    expect(formatRemainingTime(computeRemainingMs(running, tSleep))).toBe('15:00');

    // Recover from persisted JSON after sleep
    const storage = new MemoryFocusStorage();
    expect(saveFocusTimer(running, storage).ok).toBe(true);
    const restored = readFocusTimer(storage, tSleep);
    expect(restored.recovered).toBe(false);
    expect(restored.state.status).toBe('running');
    expect(restored.state.remainingMs).toBe(15 * 60 * 1000);
    expect(restored.state.endsAtMs).toBe(running.endsAtMs);
  });

  it('stops cleanly at 00:00 when deadline has passed and never goes negative', () => {
    const t0 = 1_700_000_000_000;
    const running = startFocusTimer(createDefaultFocusState(t0), t0);
    const pastDeadline = t0 + DEFAULT_FOCUS_DURATION_MS + 90_000;

    expect(computeRemainingMs(running, pastDeadline)).toBe(0);
    expect(formatRemainingTime(computeRemainingMs(running, pastDeadline))).toBe('00:00');
    expect(isFocusTimerActivelyRunning(running, pastDeadline)).toBe(false);

    const storage = new MemoryFocusStorage();
    saveFocusTimer(running, storage);
    const restored = readFocusTimer(storage, pastDeadline);
    expect(restored.state.status).toBe('completed');
    expect(restored.state.remainingMs).toBe(0);
    expect(restored.state.endsAtMs).toBeNull();

    // Starting again after completion restarts a fresh 25:00 session
    const restarted = startFocusTimer(restored.state, pastDeadline);
    expect(restarted.status).toBe('running');
    expect(restarted.remainingMs).toBe(DEFAULT_FOCUS_DURATION_MS);
    expect(restarted.endsAtMs).toBe(pastDeadline + DEFAULT_FOCUS_DURATION_MS);
  });

  it('supports pause, resume, and reset without losing tasks', () => {
    const t0 = 1_700_000_000_000;
    let state = createDefaultFocusState(t0);
    state = addFocusTask(state, '  整理笔记  ', t0, () => 'task-1');
    state = addFocusTask(state, '   ', t0, () => 'task-empty');
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].title).toBe('整理笔记');

    state = startFocusTimer(state, t0);
    const tPause = t0 + 5 * 60 * 1000;
    state = pauseFocusTimer(state, tPause);
    expect(state.status).toBe('paused');
    expect(state.endsAtMs).toBeNull();
    expect(state.remainingMs).toBe(20 * 60 * 1000);
    expect(isFocusTimerActivelyRunning(state, tPause)).toBe(false);

    // Waiting while paused must not reduce remaining time
    const tResume = tPause + 30 * 60 * 1000;
    expect(computeRemainingMs(state, tResume)).toBe(20 * 60 * 1000);

    state = startFocusTimer(state, tResume);
    expect(state.status).toBe('running');
    expect(state.endsAtMs).toBe(tResume + 20 * 60 * 1000);

    // Toggle and reset
    state = toggleFocusTask(state, 'task-1', tResume);
    expect(state.tasks[0].done).toBe(true);

    state = resetFocusTimer(state, tResume + 1000);
    expect(state.status).toBe('idle');
    expect(state.remainingMs).toBe(DEFAULT_FOCUS_DURATION_MS);
    expect(state.endsAtMs).toBeNull();
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].done).toBe(true);

    state = removeFocusTask(state, 'task-1', tResume + 2000);
    expect(state.tasks).toHaveLength(0);
  });

  it('falls back safely on corrupt JSON or invalid schema fields', () => {
    const storage = new MemoryFocusStorage();
    storage.data.set(FOCUS_TIMER_STORAGE_KEY, '{not-valid-json');
    const corrupt = readFocusTimer(storage, 1000);
    expect(corrupt.recovered).toBe(true);
    expect(corrupt.error).toBeTruthy();
    expect(corrupt.state.status).toBe('idle');
    expect(corrupt.state.remainingMs).toBe(DEFAULT_FOCUS_DURATION_MS);

    const badSchema = parseFocusTimerState(
      {
        schemaVersion: 99,
        status: 'running',
        durationMs: -10,
      },
      2000,
    );
    expect(badSchema.recovered).toBe(true);
    expect(badSchema.state.status).toBe('idle');
    expect(badSchema.state.durationMs).toBe(DEFAULT_FOCUS_DURATION_MS);

    const partial = parseFocusTimerState(
      {
        schemaVersion: 1,
        status: 'running',
        durationMs: DEFAULT_FOCUS_DURATION_MS,
        remainingMs: 60_000,
        endsAtMs: null,
        tasks: [
          { id: 'ok-1', title: 'Valid', done: true, createdAtMs: 10 },
          { id: '', title: 'Missing id', done: false },
          'bad-entry',
        ],
        updatedAtMs: 50,
      },
      2000,
    );
    expect(partial.recovered).toBe(true);
    expect(partial.state.status).toBe('paused');
    expect(partial.state.tasks).toEqual([
      { id: 'ok-1', title: 'Valid', done: true, createdAtMs: 10 },
    ]);
  });

  it('keeps in-memory state and reports error clearly when storage write fails', () => {
    const storage = new MemoryFocusStorage();
    const t0 = 1_700_000_000_000;
    resetFocusTimerStoreForTest(storage, t0);

    storage.failWrite = true;
    const afterStart = updateFocusTimer((prev, now) => startFocusTimer(prev, now), t0);
    expect(afterStart.isRunning).toBe(true);
    expect(afterStart.storageError).toContain('写入失败');
    expect(afterStart.storageError).toContain('内存中');

    const snapshot = getFocusTimerSnapshot(t0 + 60_000);
    expect(snapshot.isRunning).toBe(true);
    expect(snapshot.remainingMs).toBe(24 * 60 * 1000);
    expect(snapshot.storageError).toContain('写入失败');

    // Recover write capability and verify next update clears error
    storage.failWrite = false;
    const afterPause = updateFocusTimer((prev, now) => pauseFocusTimer(prev, now), t0 + 60_000);
    expect(afterPause.isRunning).toBe(false);
    expect(afterPause.storageError).toBeNull();
  });
});
