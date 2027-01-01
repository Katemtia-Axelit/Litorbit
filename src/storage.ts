import { invoke } from '@tauri-apps/api/core';
import { sanitizeRestoredState } from './layout';
import type { StorageErrorCode, StorageResult, WorkspaceState } from './types';

export interface StateStore {
  load(): Promise<StorageResult<WorkspaceState | null>>;
  save(state: WorkspaceState): Promise<StorageResult<WorkspaceState>>;
  setFaultInjection(enabled: boolean): void;
  getFaultInjection(): boolean;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export class MemoryStateStore implements StateStore {
  private snapshot: string | null = null;
  private injectFault = false;

  constructor(initialState?: WorkspaceState) {
    if (initialState) {
      this.snapshot = JSON.stringify(initialState);
    }
  }

  setFaultInjection(enabled: boolean): void {
    this.injectFault = enabled;
  }

  getFaultInjection(): boolean {
    return this.injectFault;
  }

  setRawSnapshotForTest(raw: string | null): void {
    this.snapshot = raw;
  }

  getRawSnapshot(): string | null {
    return this.snapshot;
  }

  async load(): Promise<StorageResult<WorkspaceState | null>> {
    if (this.snapshot === null) {
      return { ok: true, value: null, revision: 0 };
    }
    try {
      const parsed: unknown = JSON.parse(this.snapshot);
      const restored = sanitizeRestoredState(parsed);
      return { ok: true, value: restored.state, revision: restored.state.revision };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Corrupt workspace JSON',
        code: 'CORRUPT',
      };
    }
  }

  async save(state: WorkspaceState): Promise<StorageResult<WorkspaceState>> {
    if (this.injectFault) {
      return {
        ok: false,
        error: 'Simulated save fault (disk untouched)',
        code: 'INJECTED_FAULT',
      };
    }
    this.snapshot = JSON.stringify(state);
    return { ok: true, value: state, revision: state.revision };
  }
}

export class TauriStateStore implements StateStore {
  private injectFault = false;

  setFaultInjection(enabled: boolean): void {
    this.injectFault = enabled;
  }

  getFaultInjection(): boolean {
    return this.injectFault;
  }

  async load(): Promise<StorageResult<WorkspaceState | null>> {
    try {
      const raw = await invoke<string | null>('load_workspace_state');
      if (raw === null) {
        return { ok: true, value: null, revision: 0 };
      }
      const parsed: unknown = JSON.parse(raw);
      const restored = sanitizeRestoredState(parsed);
      return { ok: true, value: restored.state, revision: restored.state.revision };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code: StorageErrorCode = msg.includes('JSON') ? 'CORRUPT' : 'IO_ERROR';
      return { ok: false, error: msg, code };
    }
  }

  async save(state: WorkspaceState): Promise<StorageResult<WorkspaceState>> {
    try {
      await invoke<void>('save_workspace_state', {
        payload: JSON.stringify(state),
        injectFail: this.injectFault,
      });
      return { ok: true, value: state, revision: state.revision };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code: StorageErrorCode =
        this.injectFault || msg.includes('INJECTED_FAULT') ? 'INJECTED_FAULT' : 'IO_ERROR';
      return { ok: false, error: msg, code };
    }
  }
}

export function createDefaultStateStore(): StateStore {
  return isTauriRuntime() ? new TauriStateStore() : new MemoryStateStore();
}

export interface CommitOutcome {
  committed: WorkspaceState;
  rolledBack: boolean;
  error: string | null;
  code?: StorageErrorCode;
}

export async function commitWithRollback(
  store: StateStore,
  current: WorkspaceState,
  candidate: WorkspaceState,
): Promise<CommitOutcome> {
  const result = await store.save(candidate);
  if (!result.ok) {
    return {
      committed: current,
      rolledBack: true,
      error: `Save failed (${result.code}): ${result.error}. Rolled back to rev ${current.revision}.`,
      code: result.code,
    };
  }
  return {
    committed: result.value,
    rolledBack: false,
    error: null,
  };
}
