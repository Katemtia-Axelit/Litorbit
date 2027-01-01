import { describe, expect, it } from 'vitest';
import {
  canPlaceItem,
  createDefaultWorkspaceState,
  cycleItemSize,
  getFootprintCells,
  moveItem,
  sanitizeRestoredState,
  switchScene,
  validateUniqueOwnership,
} from '../layout';
import { commitWithRollback, MemoryStateStore } from '../storage';

describe('layout engine and storage invariants', () => {
  it('validates unique ownership and rejects duplicates, orphans, and folder cycles', () => {
    const base = createDefaultWorkspaceState();
    expect(validateUniqueOwnership(base).ok).toBe(true);

    const dup = {
      ...base,
      items: [...base.items, { ...base.items[0] }],
    };
    const dupCheck = validateUniqueOwnership(dup);
    expect(dupCheck.ok).toBe(false);
    expect(dupCheck.duplicates).toContain(base.items[0].id);

    const orphan = {
      ...base,
      items: base.items.map((item) =>
        item.id === 'widget-pomodoro'
          ? { ...item, ownerId: 'folder:missing-folder' as const }
          : item,
      ),
    };
    const orphanCheck = validateUniqueOwnership(orphan);
    expect(orphanCheck.ok).toBe(false);
    expect(orphanCheck.orphans).toContain('widget-pomodoro');

    const cycle = {
      ...base,
      items: [
        ...base.items,
        {
          id: 'folder-nested',
          kind: 'folder' as const,
          label: 'Nested',
          size: '1x1' as const,
          ownerId: 'folder:folder-study' as const,
          slot: 1,
        },
      ],
    };
    const cycleCheck = validateUniqueOwnership(cycle);
    expect(cycleCheck.ok).toBe(false);
    expect(cycleCheck.cycles).toContain('folder-nested');
  });

  it('moves items across scenes, dock, and folders while blocking cycles and occupied slots', () => {
    const base = createDefaultWorkspaceState();

    const toScene2 = moveItem(base, 'widget-mal', { ownerId: 'scene-2', slot: 4 });
    expect(toScene2.changed).toBe(true);
    expect(toScene2.reason).toBe('MOVED');
    expect(toScene2.state.revision).toBe(base.revision + 1);
    expect(validateUniqueOwnership(toScene2.state).ok).toBe(true);

    const toFolder = moveItem(toScene2.state, 'widget-gacha', {
      ownerId: 'folder:folder-study',
      slot: 2,
    });
    expect(toFolder.changed).toBe(true);
    expect(validateUniqueOwnership(toFolder.state).ok).toBe(true);

    const folderIntoFolder = moveItem(toFolder.state, 'folder-study', {
      ownerId: 'folder:folder-study',
      slot: 4,
    });
    expect(folderIntoFolder.changed).toBe(false);
    expect(folderIntoFolder.reason).toBe('REJECTED_CYCLE');

    const occupied = moveItem(toFolder.state, 'widget-gacha', {
      ownerId: 'dock',
      slot: 0,
    });
    expect(occupied.changed).toBe(false);
    expect(occupied.reason).toBe('REJECTED_CAPACITY');
  });

  it('cancels invalid or same-slot drops with zero state or revision side effects', async () => {
    const base = createDefaultWorkspaceState();
    const store = new MemoryStateStore(base);
    const snapshotBefore = store.getRawSnapshot();

    for (const target of [
      null,
      { ownerId: 'scene-1' as const, slot: 99 },
      { ownerId: 'folder:nonexistent' as const, slot: 0 },
      { ownerId: 'scene-1' as const, slot: 0 },
    ]) {
      const res = moveItem(base, 'folder-study', target);
      expect(res.changed).toBe(false);
      expect(res.state).toBe(base);
      expect(res.state.revision).toBe(base.revision);
    }

    expect(store.getRawSnapshot()).toBe(snapshotBefore);
  });

  it('cycles folder and widget sizes and increments revision', () => {
    const base = createDefaultWorkspaceState();
    const resized1 = cycleItemSize(base, 'widget-gacha');
    expect(resized1.changed).toBe(true);
    expect(resized1.state.items.find((i) => i.id === 'widget-gacha')?.size).toBe('2x1');

    const resized2 = cycleItemSize(resized1.state, 'widget-gacha');
    expect(resized2.state.items.find((i) => i.id === 'widget-gacha')?.size).toBe('2x2');

    const resized3 = cycleItemSize(resized2.state, 'widget-gacha');
    expect(resized3.state.items.find((i) => i.id === 'widget-gacha')?.size).toBe('1x1');
  });

  it('rolls back to last committed snapshot when store save fails', async () => {
    const initial = createDefaultWorkspaceState();
    const store = new MemoryStateStore(initial);
    const snapshotBefore = store.getRawSnapshot();

    const candidate = switchScene(initial, 'scene-2');
    store.setFaultInjection(true);

    const outcome = await commitWithRollback(store, initial, candidate);
    expect(outcome.rolledBack).toBe(true);
    expect(outcome.code).toBe('INJECTED_FAULT');
    expect(outcome.error).toContain('Rolled back');
    expect(outcome.committed).toBe(initial);
    expect(outcome.committed.activeScene).toBe('scene-1');
    expect(store.getRawSnapshot()).toBe(snapshotBefore);
  });

  it('restores committed layout after restart and preserves unknown widgets as offline slots', async () => {
    const store = new MemoryStateStore();
    const rawWithUnknown = {
      ...createDefaultWorkspaceState(),
      revision: 7,
      activeScene: 'scene-2',
      items: [
        ...createDefaultWorkspaceState().items,
        {
          id: 'widget-legacy',
          kind: 'widget',
          label: 'Future Plugin Widget',
          size: '2x1',
          ownerId: 'scene-2',
          slot: 4,
          widgetKey: 'unknown-future-widget',
        },
      ],
    };

    store.setRawSnapshotForTest(JSON.stringify(rawWithUnknown));
    const loaded = await store.load();
    expect(loaded.ok).toBe(true);
    if (loaded.ok && loaded.value) {
      expect(loaded.value.revision).toBe(7);
      expect(loaded.value.activeScene).toBe('scene-2');
      const preserved = loaded.value.items.find((i) => i.id === 'widget-legacy');
      expect(preserved).toBeDefined();
      expect(preserved?.offline).toBe(true);
      expect(preserved?.slot).toBe(4);
      expect(validateUniqueOwnership(loaded.value).ok).toBe(true);
    }

    const directSanitize = sanitizeRestoredState(rawWithUnknown);
    expect(directSanitize.recoveredOfflineSlots).toEqual(['widget-legacy']);
  });

  it('places default items without 2D footprint overlap and computes footprints accurately', () => {
    const base = createDefaultWorkspaceState();
    const folder = base.items.find((i) => i.id === 'folder-study')!;
    const mal = base.items.find((i) => i.id === 'widget-mal')!;

    expect(folder.slot).toBe(0);
    expect(mal.slot).toBe(2);
    expect(getFootprintCells('scene-1', folder.slot, folder.size)).toEqual([0, 1]);
    expect(getFootprintCells('scene-1', mal.slot, mal.size)).toEqual([2, 3]);
    expect(validateUniqueOwnership(base).ok).toBe(true);
  });

  it('rejects overlapping footprints and row/grid boundary violations in validation and moveItem', () => {
    const base = createDefaultWorkspaceState();

    // Footprint overlap in validation: 2x1 at slot 0 covers [0,1], overlapping item at slot 1
    const overlapping = {
      ...base,
      items: base.items.map((item) =>
        item.id === 'widget-mal' ? { ...item, slot: 1 } : item,
      ),
    };
    const overlapValidation = validateUniqueOwnership(overlapping);
    expect(overlapValidation.ok).toBe(false);
    expect(overlapValidation.invalidSlots).toContain('widget-mal');

    // Row-wrap boundary violation in validation: 2x1 at col 3 (slot 3) on 4-col scene
    const rowWrapped = {
      ...base,
      items: base.items.map((item) =>
        item.id === 'widget-mal' ? { ...item, slot: 3 } : item,
      ),
    };
    const wrapValidation = validateUniqueOwnership(rowWrapped);
    expect(wrapValidation.ok).toBe(false);
    expect(wrapValidation.invalidSlots).toContain('widget-mal');

    // Moving a 2x1 item to col 3 (slot 7 on 4-col scene) wraps row boundary -> REJECTED_BOUNDS
    const wrapMove = moveItem(base, 'folder-study', { ownerId: 'scene-1', slot: 7 });
    expect(wrapMove.changed).toBe(false);
    expect(wrapMove.reason).toBe('REJECTED_BOUNDS');
    expect(wrapMove.state).toBe(base);
    expect(wrapMove.state.revision).toBe(base.revision);

    // Moving a 1x1 item onto cell 3 covered by widget-mal (2x1 at slot 2) -> REJECTED_OVERLAP
    const intoSpanMove = moveItem(base, 'widget-gacha', { ownerId: 'scene-1', slot: 3 });
    expect(intoSpanMove.changed).toBe(false);
    expect(intoSpanMove.reason).toBe('REJECTED_OVERLAP');
    expect(intoSpanMove.state).toBe(base);
    expect(intoSpanMove.state.revision).toBe(base.revision);

    // Moving a 2x1 item onto slot 1 so its second cell overlaps widget-mal at slot 2 -> REJECTED_OVERLAP
    const shiftToRow1 = moveItem(base, 'folder-study', { ownerId: 'scene-1', slot: 4 });
    expect(shiftToRow1.changed).toBe(true);
    const overlapMove = moveItem(shiftToRow1.state, 'folder-study', {
      ownerId: 'scene-1',
      slot: 1,
    });
    expect(overlapMove.changed).toBe(false);
    expect(overlapMove.reason).toBe('REJECTED_OVERLAP');
    expect(overlapMove.state.revision).toBe(shiftToRow1.state.revision);

    // Self-shift: moving a 2x1 item from scene-2#0 to scene-2#1 succeeds cleanly (cell 1 was self)
    const resizedGacha = cycleItemSize(base, 'widget-gacha', '2x1');
    expect(resizedGacha.changed).toBe(true);
    const selfShift = moveItem(resizedGacha.state, 'widget-gacha', {
      ownerId: 'scene-2',
      slot: 1,
    });
    expect(selfShift.changed).toBe(true);
    expect(selfShift.reason).toBe('MOVED');
    expect(selfShift.state.items.find((i) => i.id === 'widget-gacha')?.slot).toBe(1);
    expect(validateUniqueOwnership(selfShift.state).ok).toBe(true);
  });

  it('rejects resize when bounds or occupied cells conflict without changing revision', () => {
    const base = createDefaultWorkspaceState();

    // widget-mal is 2x1 at scene-1#2, folder-study is 2x1 at scene-1#0.
    // Resizing folder-study to 2x2 is valid because [0,1,4,5] are free:
    const growFolder = cycleItemSize(base, 'folder-study', '2x2');
    expect(growFolder.changed).toBe(true);
    expect(growFolder.reason).toBe('RESIZED');
    expect(validateUniqueOwnership(growFolder.state).ok).toBe(true);

    // Place widget-gacha at scene-1#6 (below widget-mal at 2). Now resizing widget-mal to 2x2 ([2,3,6,7]) overlaps!
    const moveGacha = moveItem(growFolder.state, 'widget-gacha', { ownerId: 'scene-1', slot: 6 });
    expect(moveGacha.changed).toBe(true);
    const overlapResize = cycleItemSize(moveGacha.state, 'widget-mal', '2x2');
    expect(overlapResize.changed).toBe(false);
    expect(overlapResize.reason).toBe('REJECTED_OVERLAP');
    expect(overlapResize.state).toBe(moveGacha.state);
    expect(overlapResize.state.revision).toBe(moveGacha.state.revision);

    // Move widget-gacha to scene-1#7 (col 3): resizing 1x1 -> 2x1 exceeds row boundary -> REJECTED_BOUNDS
    const moveToCol3 = moveItem(moveGacha.state, 'widget-gacha', { ownerId: 'scene-1', slot: 7 });
    expect(moveToCol3.changed).toBe(true);
    const boundsResize = cycleItemSize(moveToCol3.state, 'widget-gacha');
    expect(boundsResize.changed).toBe(false);
    expect(boundsResize.reason).toBe('REJECTED_BOUNDS');
    expect(boundsResize.state.revision).toBe(moveToCol3.state.revision);

    // Dock (6x1): 2x1 fits when space is free, but 2x2 is rejected with REJECTED_BOUNDS
    const dockGrow = cycleItemSize(base, 'shortcut-gacha', '2x1');
    expect(dockGrow.changed).toBe(true);
    expect(validateUniqueOwnership(dockGrow.state).ok).toBe(true);

    const dock2x2 = cycleItemSize(dockGrow.state, 'shortcut-gacha');
    expect(dock2x2.changed).toBe(false);
    expect(dock2x2.reason).toBe('REJECTED_BOUNDS');
    expect(dock2x2.state.revision).toBe(dockGrow.state.revision);

    // Direct shrink back to 1x1 always succeeds
    const dockShrink = cycleItemSize(dockGrow.state, 'shortcut-gacha', '1x1');
    expect(dockShrink.changed).toBe(true);
    expect(dockShrink.state.items.find((i) => i.id === 'shortcut-gacha')?.size).toBe('1x1');

    // Folder (2x4): odd slot rejects 2x1 resize (row boundary), even slot allows 2x1
    const moveIntoFolderOdd = moveItem(base, 'widget-gacha', {
      ownerId: 'folder:folder-study',
      slot: 1,
    });
    expect(moveIntoFolderOdd.changed).toBe(true);
    const folderOddResize = cycleItemSize(moveIntoFolderOdd.state, 'widget-gacha');
    expect(folderOddResize.changed).toBe(false);
    expect(folderOddResize.reason).toBe('REJECTED_BOUNDS');

    const checkEven = canPlaceItem(
      moveIntoFolderOdd.state,
      'widget-gacha',
      'folder:folder-study',
      2,
      '2x1',
    );
    expect(checkEven.ok).toBe(true);
  });

  it('repairs colliding and out-of-bounds footprints on restore while preserving offline slots', () => {
    const base = createDefaultWorkspaceState();
    const rawCorrupted = {
      ...base,
      revision: 12,
      items: [
        // Legacy overlapping widget-mal at slot 1 colliding with folder-study (2x1 at slot 0)
        ...base.items.map((item) =>
          item.id === 'widget-mal' ? { ...item, slot: 1 } : item,
        ),
        // Unknown widget overlapping widget-mal's repaired slot and out-of-row-bounds at slot 3 (2x1)
        {
          id: 'widget-unknown-2x1',
          kind: 'widget',
          label: 'Legacy 2x1 Plugin',
          size: '2x1',
          ownerId: 'scene-1',
          slot: 3,
          widgetKey: 'unknown-plugin-v2',
        },
        // Oversized 2x2 item in dock (6x1) should shrink to fit rather than be dropped
        {
          id: 'shortcut-oversized-dock',
          kind: 'shortcut',
          label: 'Oversized Dock Item',
          size: '2x2',
          ownerId: 'dock',
          slot: 3,
          commandName: 'MAL_PING',
        },
      ],
    };

    const restored = sanitizeRestoredState(rawCorrupted);
    expect(validateUniqueOwnership(restored.state).ok).toBe(true);
    expect(restored.state.revision).toBe(12);
    expect(restored.recoveredOfflineSlots).toEqual(['widget-unknown-2x1']);

    const repairedMal = restored.state.items.find((i) => i.id === 'widget-mal');
    expect(repairedMal?.slot).toBe(2);

    const preservedOffline = restored.state.items.find((i) => i.id === 'widget-unknown-2x1');
    expect(preservedOffline).toBeDefined();
    expect(preservedOffline?.offline).toBe(true);
    expect(preservedOffline?.slot).toBe(4);

    const repairedDock = restored.state.items.find((i) => i.id === 'shortcut-oversized-dock');
    expect(repairedDock).toBeDefined();
    expect(repairedDock?.size).toBe('2x1');
    expect(repairedDock?.slot).toBe(3);
  });
});
