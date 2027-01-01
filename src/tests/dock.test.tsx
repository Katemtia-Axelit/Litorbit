import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Dock, getDockRunningEvidence } from '../components/Dock';
import {
  createDefaultFocusState,
  resetFocusTimerStoreForTest,
  startFocusTimer,
  type FocusStorageLike,
} from '../focus-timer';
import { createDefaultWorkspaceState } from '../layout';
import type { LayoutItem } from '../types';

class MemoryFocusStorage implements FocusStorageLike {
  data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

describe('floating compact Dock invariants and running evidence', () => {
  it('preserves dock ownership, 6 slots, and drop-preview attributes across render', () => {
    const base = createDefaultWorkspaceState();
    const dockItems = base.items.filter((item) => item.ownerId === 'dock');
    const html = renderToStaticMarkup(
      <Dock
        items={dockItems}
        draggingItem={null}
        hoverTarget={null}
        onStartDrag={() => {}}
        onResize={() => {}}
        onInvokeCommand={() => {}}
      />,
    );

    expect(html).toContain('data-drop-grid-owner="dock"');
    expect(html).toContain('data-drop-cols="6"');
    expect(html).toContain('data-drop-rows="1"');
    // 3 occupied dock items + 3 empty drop slots = 6 slots total
    expect(html.match(/data-item-owner="dock"/g)?.length).toBe(3);
    expect(html.match(/data-drop-owner="dock"/g)?.length).toBe(3);
    expect(html).toContain('aria-label="底部浮动 Dock"');
    // Accessible names on icon buttons
    expect(html).toContain('MAL Ping（无可信运行证据，点击预览）');
    expect(html).toContain('Pomodoro（无可信运行证据，点击预览）');
    expect(html).toContain('Cards（无可信运行证据，点击预览）');
    // No fake running dot when no verifiable running evidence exists
    expect(html).not.toContain('lc-dock-running-dot');
    expect(html).not.toContain('data-running-evidence="verified"');
  });

  it('renders valid and invalid drop preview overlays when dragging over dock slots', () => {
    const base = createDefaultWorkspaceState();
    const dockItems = base.items.filter((item) => item.ownerId === 'dock');
    const gachaWidget = base.items.find((item) => item.id === 'widget-gacha')!;

    const validHtml = renderToStaticMarkup(
      <Dock
        items={dockItems}
        draggingItem={gachaWidget}
        hoverTarget={{ ownerId: 'dock', slot: 4 }}
        onStartDrag={() => {}}
        onResize={() => {}}
        onInvokeCommand={() => {}}
      />,
    );
    expect(validHtml).toContain('wb-drop-preview is-valid');
    expect(validHtml).toContain('is-drop-hover');

    const invalidHtml = renderToStaticMarkup(
      <Dock
        items={dockItems}
        draggingItem={gachaWidget}
        hoverTarget={{ ownerId: 'dock', slot: 0 }}
        onStartDrag={() => {}}
        onResize={() => {}}
        onInvokeCommand={() => {}}
      />,
    );
    expect(invalidHtml).toContain('wb-drop-preview is-invalid');
    expect(invalidHtml).toContain('is-drop-invalid');
  });

  it('only grants running evidence to an actively running local pomodoro-entry widget', () => {
    const t0 = 1_700_000_000_000;
    const idleTimer = createDefaultFocusState(t0);
    const runningTimer = startFocusTimer(idleTimer, t0);

    const pomodoroShortcut: LayoutItem = {
      id: 'shortcut-pomodoro',
      kind: 'shortcut',
      label: 'Pomodoro',
      size: '1x1',
      ownerId: 'dock',
      slot: 1,
      commandName: 'OPEN_POMODORO_ENTRY',
    };
    const pomodoroWidget: LayoutItem = {
      id: 'widget-pomodoro',
      kind: 'widget',
      label: 'Pomodoro Entry',
      size: '1x1',
      ownerId: 'dock',
      slot: 3,
      widgetKey: 'pomodoro-entry',
      commandName: 'OPEN_POMODORO_ENTRY',
    };
    const offlineWidget: LayoutItem = {
      id: 'widget-offline',
      kind: 'widget',
      label: 'Unknown',
      size: '1x1',
      ownerId: 'dock',
      slot: 4,
      widgetKey: 'pomodoro-entry',
      offline: true,
    };

    expect(getDockRunningEvidence(pomodoroShortcut, runningTimer, t0).running).toBe(false);
    expect(getDockRunningEvidence(pomodoroWidget, idleTimer, t0).running).toBe(false);
    expect(getDockRunningEvidence(offlineWidget, runningTimer, t0).running).toBe(false);

    const verified = getDockRunningEvidence(pomodoroWidget, runningTimer, t0);
    expect(verified.running).toBe(true);
    expect(verified.reason).toBe('本地计时运行中');

    // Past deadline: running dot must disappear automatically
    const afterExpiry = getDockRunningEvidence(
      pomodoroWidget,
      runningTimer,
      t0 + runningTimer.durationMs + 1,
    );
    expect(afterExpiry.running).toBe(false);

    // Verify rendered Dock reflects live shared timer store accurately
    const storage = new MemoryFocusStorage();
    resetFocusTimerStoreForTest(storage, t0);
    const idleHtml = renderToStaticMarkup(
      <Dock
        items={[pomodoroShortcut, pomodoroWidget]}
        draggingItem={null}
        hoverTarget={null}
        onStartDrag={() => {}}
        onResize={() => {}}
        onInvokeCommand={() => {}}
      />,
    );
    expect(idleHtml).not.toContain('lc-dock-running-dot');
  });
});
