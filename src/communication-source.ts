import { invoke } from '@tauri-apps/api/core';
import type { CommunicationSelection } from './communication-live';
import { emptyMalSnapshot, projectMalSnapshot, type MalSnapshot } from './mal-live';
import { isTauriRuntime } from './storage';
import type { MalAdapterState, MalFeedItem } from './types';

export const READ_COMMUNICATION_COMMAND = 'read_communication_snapshot' as const;

export type CommunicationSourceStatus = 'ONLINE' | 'OFFLINE' | 'ERROR';

export interface CommunicationSnapshotResult {
  snapshot: MalSnapshot;
  status: CommunicationSourceStatus;
  sourceLabel: string;
  errorCode: string | null;
  observedAt: string;
}

export interface CommunicationTransport {
  readonly mode: 'tauri' | 'browser-offline';
  read(): Promise<CommunicationSnapshotResult>;
}

export interface CommunicationTaskOption {
  optionKey: string;
  label: string;
  selection: CommunicationSelection;
  freshness: MalSnapshot['freshness'];
}

export type TauriInvoker = (cmd: string) => Promise<unknown>;

function safeWarningCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return /^[A-Z0-9_:-]{1,64}$/.test(trimmed) ? trimmed : null;
}

function extractPrimaryWarning(snapshot: MalSnapshot): string | null {
  if (!Array.isArray(snapshot.warnings) || snapshot.warnings.length === 0) return null;
  return safeWarningCode(snapshot.warnings[0]);
}

function resolveStatusFromSnapshot(snapshot: MalSnapshot): CommunicationSourceStatus {
  return snapshot.connectivity === 'ONLINE' ? 'ONLINE' : 'OFFLINE';
}

export function createBrowserOfflineTransport(): CommunicationTransport {
  return {
    mode: 'browser-offline',
    async read(): Promise<CommunicationSnapshotResult> {
      const now = Date.now();
      const snapshot = emptyMalSnapshot('NATIVE_TRANSPORT_UNAVAILABLE', now);
      return {
        snapshot,
        status: 'OFFLINE',
        sourceLabel: '浏览器预览（无本地只读通道）',
        errorCode: 'NATIVE_TRANSPORT_UNAVAILABLE',
        observedAt: snapshot.observed_at,
      };
    },
  };
}

export function createTauriCommunicationTransport(
  invoker: TauriInvoker = (cmd) => invoke<unknown>(cmd),
): CommunicationTransport {
  return {
    mode: 'tauri',
    async read(): Promise<CommunicationSnapshotResult> {
      const now = Date.now();
      try {
        // Never send paths, env values, or commands from the frontend.
        const raw = await invoker(READ_COMMUNICATION_COMMAND);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          const snapshot = emptyMalSnapshot('BRIDGE_INVALID_RESPONSE', now);
          return {
            snapshot,
            status: 'ERROR',
            sourceLabel: '本地只读桥接（响应无效）',
            errorCode: 'BRIDGE_INVALID_RESPONSE',
            observedAt: snapshot.observed_at,
          };
        }

        const snapshot = projectMalSnapshot(raw, now);
        const status = resolveStatusFromSnapshot(snapshot);
        const warningCode = status === 'ONLINE' ? null : extractPrimaryWarning(snapshot);
        const sourceLabel =
          status === 'ONLINE'
            ? snapshot.runtime.root_label
              ? `本地只读桥接 (${snapshot.runtime.root_label})`
              : '本地只读桥接'
            : '本地只读桥接（离线）';

        return {
          snapshot,
          status,
          sourceLabel,
          errorCode: warningCode,
          observedAt: snapshot.observed_at,
        };
      } catch {
        const snapshot = emptyMalSnapshot('BRIDGE_INVOKE_FAILED', now);
        return {
          snapshot,
          status: 'ERROR',
          sourceLabel: '本地只读桥接（读取失败）',
          errorCode: 'BRIDGE_INVOKE_FAILED',
          observedAt: snapshot.observed_at,
        };
      }
    },
  };
}

export function createDefaultCommunicationTransport(): CommunicationTransport {
  return isTauriRuntime()
    ? createTauriCommunicationTransport()
    : createBrowserOfflineTransport();
}

export function createInitialOfflineResult(now: number = Date.now()): CommunicationSnapshotResult {
  const snapshot = emptyMalSnapshot('NOT_LOADED', now);
  return {
    snapshot,
    status: 'OFFLINE',
    sourceLabel: isTauriRuntime() ? '本地只读桥接（待刷新）' : '浏览器预览（无本地只读通道）',
    errorCode: isTauriRuntime() ? 'NOT_LOADED' : 'NATIVE_TRANSPORT_UNAVAILABLE',
    observedAt: snapshot.observed_at,
  };
}

function buildOptionKey(selection: CommunicationSelection): string {
  return `${selection.task_token ?? ''}|${selection.task_id ?? ''}|${selection.run_id ?? ''}`;
}

export function deriveTaskOptions(snapshot: MalSnapshot): CommunicationTaskOption[] {
  const seen = new Set<string>();
  const options: CommunicationTaskOption[] = [];

  for (const row of snapshot.rows) {
    const taskToken = row.task_token ?? null;
    const taskId = row.task_id ?? null;
    const runId = row.run_id ?? null;
    if (!taskToken && !taskId) continue;

    const selection: CommunicationSelection = {
      task_token: taskToken,
      task_id: taskId,
      run_id: runId,
    };
    const optionKey = buildOptionKey(selection);
    if (seen.has(optionKey)) continue;
    seen.add(optionKey);

    const primaryId = taskId ?? taskToken ?? '未知任务';
    const label = runId ? `${primaryId} (${runId})` : primaryId;

    options.push({
      optionKey,
      label,
      selection,
      freshness: row.freshness,
    });
  }

  return options;
}

export function selectionsMatch(
  a: CommunicationSelection | null | undefined,
  b: CommunicationSelection | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    (a.task_token ?? null) === (b.task_token ?? null) &&
    (a.task_id ?? null) === (b.task_id ?? null) &&
    (a.run_id ?? null) === (b.run_id ?? null)
  );
}

export function reconcileSelection(
  options: CommunicationTaskOption[],
  previous: CommunicationSelection | null,
): CommunicationSelection | null {
  const hasPreviousIdentity = Boolean(
    previous && (previous.task_token || previous.task_id || previous.run_id),
  );
  if (hasPreviousIdentity && previous) {
    const exact = options.find((opt) => selectionsMatch(opt.selection, previous));
    return exact ? exact.selection : previous;
  }
  return options.length > 0 ? options[0].selection : null;
}

/**
 * Projects the shared read-only communication snapshot into the existing
 * MalAdapterState shape for the legacy MAL status widget.
 * Never invents synthetic activity and never treats ONLINE as execution proof.
 */
export function projectMalWidgetState(result: CommunicationSnapshotResult): MalAdapterState {
  const { snapshot, status, sourceLabel, errorCode } = result;
  const isOnline = status === 'ONLINE' && snapshot.connectivity === 'ONLINE';
  const hasVerifiedActivity =
    isOnline &&
    snapshot.freshness === 'FRESH' &&
    snapshot.execution_evidence === 'VERIFIED_ACTIVITY';

  if (!isOnline) {
    const codePart = errorCode ? ` (${errorCode})` : '';
    const prefix = status === 'ERROR' ? 'Read-only source error' : 'Offline';
    return {
      connection: 'DISCONNECTED',
      status: 'UNKNOWN',
      lastAppliedSeq: 0,
      items: [],
      staleEventsDropped: 0,
      lastReason: `${prefix}: ${sourceLabel}${codePart}`,
    };
  }

  const items: MalFeedItem[] = snapshot.rows.map((row, idx) => {
    const parsedTime = Date.parse(row.source_at ?? snapshot.observed_at);
    const title = row.task_id ?? row.task_token ?? 'UNKNOWN';
    const progress = `${row.freshness} evidence=${row.execution_evidence}`;
    return {
      id: row.key || row.task_id || row.task_token || `row-${idx}`,
      title,
      progress,
      updatedAtMs: Number.isFinite(parsedTime) ? parsedTime : 0,
    };
  });

  const lastReason =
    snapshot.rows.length === 0
      ? `Source connected (${snapshot.freshness}), evidence=${snapshot.execution_evidence}, 0 rows`
      : hasVerifiedActivity
        ? `Source connected (${snapshot.freshness}), evidence=${snapshot.execution_evidence}`
        : `Source connected (${snapshot.freshness}), evidence=${snapshot.execution_evidence} (ONLINE is not execution proof)`;

  return {
    connection: 'CONNECTED',
    status: hasVerifiedActivity ? 'OK' : 'UNKNOWN',
    lastAppliedSeq: 0,
    items,
    staleEventsDropped: 0,
    lastReason,
  };
}
