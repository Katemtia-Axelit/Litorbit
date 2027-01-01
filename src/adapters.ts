import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './storage';
import type {
  LearningToolEntry,
  MalAdapterState,
  MalEvent,
  MalFeedItem,
  NamedCommand,
  NamedCommandReceipt,
} from './types';

export const ALLOWED_NAMED_COMMANDS: ReadonlySet<NamedCommand> = new Set([
  'OPEN_POMODORO_ENTRY',
  'OPEN_GACHA_ENTRY',
  'MAL_REFRESH',
  'MAL_PING',
  'TOGGLE_FAULT_INJECTION',
]);

export const LEARNING_TOOL_ENTRIES: readonly LearningToolEntry[] = [
  {
    id: 'pomodoro',
    label: 'Pomodoro Entry',
    commandName: 'OPEN_POMODORO_ENTRY',
    summary: 'Named entry stub only; no timer or session business logic.',
  },
  {
    id: 'gacha',
    label: 'Card Draw Entry',
    commandName: 'OPEN_GACHA_ENTRY',
    summary: 'Named entry stub only; no card deck or draw business logic.',
  },
];

export function isNamedCommand(value: string): value is NamedCommand {
  return ALLOWED_NAMED_COMMANDS.has(value as NamedCommand);
}

export function createInitialMalState(): MalAdapterState {
  return {
    connection: 'CONNECTED',
    status: 'OK',
    lastAppliedSeq: 0,
    items: [
      {
        id: 'mal-1',
        title: 'Synthetic Reading Queue #1',
        progress: 'ep 3 / 12 (read-only)',
        updatedAtMs: 1000,
      },
    ],
    staleEventsDropped: 0,
    lastReason: 'Initialized synthetic read-only MAL status',
  };
}

function upsertFeedItem(items: readonly MalFeedItem[], patch: MalFeedItem): MalFeedItem[] {
  const exists = items.some((entry) => entry.id === patch.id);
  if (!exists) {
    return [...items, patch];
  }
  return items.map((entry) => (entry.id === patch.id ? patch : entry));
}

export function applyMalEvent(state: MalAdapterState, event: MalEvent): MalAdapterState {
  switch (event.type) {
    case 'SNAPSHOT': {
      if (event.seq <= state.lastAppliedSeq) {
        return {
          ...state,
          staleEventsDropped: state.staleEventsDropped + 1,
          lastReason: `Dropped stale SNAPSHOT seq=${event.seq} <= ${state.lastAppliedSeq}`,
        };
      }
      return {
        ...state,
        connection: 'CONNECTED',
        status: 'OK',
        lastAppliedSeq: event.seq,
        items: [...event.snapshot],
        lastReason: `Applied SNAPSHOT seq=${event.seq}`,
      };
    }

    case 'DELTA': {
      if (event.seq <= state.lastAppliedSeq) {
        return {
          ...state,
          staleEventsDropped: state.staleEventsDropped + 1,
          lastReason: `Dropped duplicate/stale DELTA seq=${event.seq} <= ${state.lastAppliedSeq}`,
        };
      }
      if (state.connection !== 'CONNECTED' && event.baseSeq !== state.lastAppliedSeq) {
        return {
          ...state,
          status: 'UNKNOWN',
          staleEventsDropped: state.staleEventsDropped + 1,
          lastReason: `Ignored DELTA seq=${event.seq} while ${state.connection} (baseSeq=${event.baseSeq} != ${state.lastAppliedSeq})`,
        };
      }
      return {
        ...state,
        connection: 'CONNECTED',
        status: 'OK',
        lastAppliedSeq: event.seq,
        items: upsertFeedItem(state.items, event.patch),
        lastReason: `Applied DELTA seq=${event.seq} (${event.patch.id})`,
      };
    }

    case 'DISCONNECT': {
      return {
        ...state,
        connection: 'DISCONNECTED',
        status: 'UNKNOWN',
        lastReason: `DISCONNECT -> UNKNOWN (${event.reason})`,
      };
    }

    case 'TIMEOUT': {
      return {
        ...state,
        connection: 'TIMEOUT',
        status: 'UNKNOWN',
        lastReason: `TIMEOUT (${event.timeoutMs}ms) -> UNKNOWN`,
      };
    }
  }
}

export function createSyntheticMalFeed(): MalEvent[] {
  return [
    {
      type: 'SNAPSHOT',
      seq: 1,
      snapshot: [
        {
          id: 'mal-1',
          title: 'Synthetic Series A',
          progress: 'ep 4 / 12',
          updatedAtMs: 2000,
        },
        {
          id: 'mal-2',
          title: 'Synthetic Series B',
          progress: 'ep 1 / 24',
          updatedAtMs: 2000,
        },
      ],
    },
    {
      type: 'DELTA',
      seq: 2,
      baseSeq: 1,
      updatedAtMs: 2500,
      patch: {
        id: 'mal-1',
        title: 'Synthetic Series A',
        progress: 'ep 5 / 12',
        updatedAtMs: 2500,
      },
    },
    {
      type: 'SNAPSHOT',
      seq: 1,
      snapshot: [
        {
          id: 'mal-1',
          title: 'Stale Series A',
          progress: 'ep 1 / 12',
          updatedAtMs: 1000,
        },
      ],
    },
    {
      type: 'DELTA',
      seq: 2,
      baseSeq: 1,
      updatedAtMs: 2500,
      patch: {
        id: 'mal-1',
        title: 'Duplicate Series A',
        progress: 'ep 5 / 12',
        updatedAtMs: 2500,
      },
    },
    { type: 'TIMEOUT', timeoutMs: 1500 },
    { type: 'DISCONNECT', reason: 'synthetic link closed' },
    {
      type: 'SNAPSHOT',
      seq: 3,
      snapshot: [
        {
          id: 'mal-1',
          title: 'Synthetic Series A',
          progress: 'ep 6 / 12',
          updatedAtMs: 3200,
        },
        {
          id: 'mal-2',
          title: 'Synthetic Series B',
          progress: 'ep 2 / 24',
          updatedAtMs: 3200,
        },
      ],
    },
  ];
}

export async function invokeNamedCommand(command: string): Promise<NamedCommandReceipt> {
  if (!isNamedCommand(command)) {
    throw new Error(`Rejected unlisted named command: ${command}`);
  }

  if (isTauriRuntime()) {
    return invoke<NamedCommandReceipt>('invoke_named_command', { name: command });
  }

  return {
    command,
    accepted: true,
    timestampMs: Date.now(),
    detail: `Synthetic browser receipt for ${command} (no real tool business)`,
  };
}
