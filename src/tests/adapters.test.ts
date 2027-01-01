import { describe, expect, it } from 'vitest';
import {
  applyMalEvent,
  createInitialMalState,
  createSyntheticMalFeed,
  invokeNamedCommand,
} from '../adapters';

describe('synthetic MAL adapter and named command allowlist', () => {
  it('applies monotonic deltas, drops stale snapshots/duplicates, and reports UNKNOWN on timeout/disconnect', () => {
    const feed = createSyntheticMalFeed();
    let state = createInitialMalState();

    // 1. SNAPSHOT seq=1
    state = applyMalEvent(state, feed[0]);
    expect(state.status).toBe('OK');
    expect(state.lastAppliedSeq).toBe(1);
    expect(state.items).toHaveLength(2);

    // 2. DELTA seq=2
    state = applyMalEvent(state, feed[1]);
    expect(state.status).toBe('OK');
    expect(state.lastAppliedSeq).toBe(2);
    expect(state.items.find((i) => i.id === 'mal-1')?.progress).toBe('ep 5 / 12');

    // 3. Stale SNAPSHOT seq=1 dropped
    state = applyMalEvent(state, feed[2]);
    expect(state.lastAppliedSeq).toBe(2);
    expect(state.staleEventsDropped).toBe(1);
    expect(state.items.find((i) => i.id === 'mal-1')?.progress).toBe('ep 5 / 12');

    // 4. Duplicate DELTA seq=2 dropped
    state = applyMalEvent(state, feed[3]);
    expect(state.lastAppliedSeq).toBe(2);
    expect(state.staleEventsDropped).toBe(2);

    // 5. TIMEOUT -> UNKNOWN
    state = applyMalEvent(state, feed[4]);
    expect(state.connection).toBe('TIMEOUT');
    expect(state.status).toBe('UNKNOWN');

    // 6. DISCONNECT -> UNKNOWN
    state = applyMalEvent(state, feed[5]);
    expect(state.connection).toBe('DISCONNECTED');
    expect(state.status).toBe('UNKNOWN');

    // 7. Reconnect SNAPSHOT seq=3 -> OK
    state = applyMalEvent(state, feed[6]);
    expect(state.connection).toBe('CONNECTED');
    expect(state.status).toBe('OK');
    expect(state.lastAppliedSeq).toBe(3);
    expect(state.items.find((i) => i.id === 'mal-1')?.progress).toBe('ep 6 / 12');
  });

  it('ignores out-of-order delta while disconnected without claiming OK', () => {
    let state = createInitialMalState();
    state = applyMalEvent(state, {
      type: 'SNAPSHOT',
      seq: 5,
      snapshot: [{ id: 'mal-1', title: 'S', progress: 'ep 1', updatedAtMs: 1 }],
    });
    state = applyMalEvent(state, { type: 'DISCONNECT', reason: 'lost' });
    expect(state.status).toBe('UNKNOWN');

    state = applyMalEvent(state, {
      type: 'DELTA',
      seq: 6,
      baseSeq: 2,
      updatedAtMs: 2,
      patch: { id: 'mal-1', title: 'S', progress: 'ep 2', updatedAtMs: 2 },
    });
    expect(state.status).toBe('UNKNOWN');
    expect(state.staleEventsDropped).toBe(1);
  });

  it('allows only allowlisted named commands and rejects arbitrary commands', async () => {
    const okPomodoro = await invokeNamedCommand('OPEN_POMODORO_ENTRY');
    expect(okPomodoro.accepted).toBe(true);
    expect(okPomodoro.command).toBe('OPEN_POMODORO_ENTRY');

    const okGacha = await invokeNamedCommand('OPEN_GACHA_ENTRY');
    expect(okGacha.accepted).toBe(true);

    await expect(invokeNamedCommand('EXEC_SHELL')).rejects.toThrow(/Rejected unlisted/);
    await expect(invokeNamedCommand('')).rejects.toThrow(/Rejected unlisted/);
  });
});
