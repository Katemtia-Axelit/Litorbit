import type {
  ContainerId,
  ContainerSlotCell,
  DropPreviewBox,
  DropTarget,
  GridCoords,
  GridDimensions,
  GridSpan,
  ItemKind,
  ItemSize,
  KnownWidgetKey,
  LayoutItem,
  MoveReason,
  MoveResult,
  NamedCommand,
  OwnershipValidation,
  PlacementCheck,
  ResizeResult,
  RestoreResult,
  SceneId,
  WorkspaceState,
} from './types';

export const SCENE_COLS = 4;
export const SCENE_ROWS = 3;
export const SCENE_CAPACITY = SCENE_COLS * SCENE_ROWS;

export const DOCK_COLS = 6;
export const DOCK_ROWS = 1;
export const DOCK_CAPACITY = DOCK_COLS * DOCK_ROWS;

export const FOLDER_COLS = 2;
export const FOLDER_ROWS = 4;
export const FOLDER_CAPACITY = FOLDER_COLS * FOLDER_ROWS;

const SIZE_ORDER: readonly ItemSize[] = ['1x1', '2x1', '2x2'];

export const KNOWN_WIDGET_KEYS: ReadonlySet<KnownWidgetKey> = new Set([
  'mal-status',
  'pomodoro-entry',
  'gacha-entry',
]);

const VALID_KINDS: ReadonlySet<ItemKind> = new Set(['folder', 'widget', 'shortcut']);
const VALID_SIZES: ReadonlySet<ItemSize> = new Set(SIZE_ORDER);
const VALID_COMMANDS: ReadonlySet<NamedCommand> = new Set([
  'OPEN_POMODORO_ENTRY',
  'OPEN_GACHA_ENTRY',
  'MAL_REFRESH',
  'MAL_PING',
  'TOGGLE_FAULT_INJECTION',
]);

export function getContainerGrid(ownerId: ContainerId): GridDimensions {
  if (ownerId === 'dock') {
    return { cols: DOCK_COLS, rows: DOCK_ROWS, capacity: DOCK_CAPACITY };
  }
  if (ownerId.startsWith('folder:')) {
    return { cols: FOLDER_COLS, rows: FOLDER_ROWS, capacity: FOLDER_CAPACITY };
  }
  return { cols: SCENE_COLS, rows: SCENE_ROWS, capacity: SCENE_CAPACITY };
}

export function getContainerCapacity(ownerId: ContainerId): number {
  return getContainerGrid(ownerId).capacity;
}

export function getSizeSpan(size: ItemSize): GridSpan {
  switch (size) {
    case '2x1':
      return { colSpan: 2, rowSpan: 1 };
    case '2x2':
      return { colSpan: 2, rowSpan: 2 };
    default:
      return { colSpan: 1, rowSpan: 1 };
  }
}

export function getItemCoords(ownerId: ContainerId, slot: number): GridCoords {
  const { cols } = getContainerGrid(ownerId);
  return {
    col: slot % cols,
    row: Math.floor(slot / cols),
  };
}

export function getFootprintCells(
  ownerId: ContainerId,
  slot: number,
  size: ItemSize,
): number[] | null {
  const { cols, rows, capacity } = getContainerGrid(ownerId);
  if (!Number.isInteger(slot) || slot < 0 || slot >= capacity) {
    return null;
  }

  const { colSpan, rowSpan } = getSizeSpan(size);
  const col = slot % cols;
  const row = Math.floor(slot / cols);

  if (col + colSpan > cols || row + rowSpan > rows) {
    return null;
  }

  const cells: number[] = [];
  for (let r = row; r < row + rowSpan; r++) {
    for (let c = col; c < col + colSpan; c++) {
      cells.push(r * cols + c);
    }
  }
  return cells;
}

export function getOccupiedCells(
  items: readonly LayoutItem[],
  ownerId: ContainerId,
  excludeItemId?: string,
): Set<number> {
  const occupied = new Set<number>();
  const { capacity } = getContainerGrid(ownerId);

  for (const entry of items) {
    if (entry.ownerId !== ownerId || entry.id === excludeItemId) continue;
    const cells = getFootprintCells(ownerId, entry.slot, entry.size);
    if (cells) {
      for (const cell of cells) {
        occupied.add(cell);
      }
    } else if (Number.isInteger(entry.slot) && entry.slot >= 0 && entry.slot < capacity) {
      occupied.add(entry.slot);
    }
  }

  return occupied;
}

export function isFolderContainer(ownerId: ContainerId): ownerId is `folder:${string}` {
  return ownerId.startsWith('folder:');
}

function isValidContainer(ownerId: string, folderIds: ReadonlySet<string>): ownerId is ContainerId {
  if (ownerId === 'scene-1' || ownerId === 'scene-2' || ownerId === 'dock') {
    return true;
  }
  if (ownerId.startsWith('folder:')) {
    const targetFolderId = ownerId.slice('folder:'.length);
    return targetFolderId.length > 0 && folderIds.has(targetFolderId);
  }
  return false;
}

export function createDefaultWorkspaceState(): WorkspaceState {
  return {
    schemaVersion: 1,
    revision: 1,
    activeScene: 'scene-1',
    hotkey: 'Ctrl+Alt+Space',
    items: [
      {
        id: 'folder-study',
        kind: 'folder',
        label: 'Study Hub',
        size: '2x1',
        ownerId: 'scene-1',
        slot: 0,
      },
      {
        id: 'widget-mal',
        kind: 'widget',
        label: 'MAL Status',
        size: '2x1',
        ownerId: 'scene-1',
        slot: 2,
        widgetKey: 'mal-status',
      },
      {
        id: 'widget-pomodoro',
        kind: 'widget',
        label: 'Pomodoro Entry',
        size: '1x1',
        ownerId: 'folder:folder-study',
        slot: 0,
        widgetKey: 'pomodoro-entry',
        commandName: 'OPEN_POMODORO_ENTRY',
      },
      {
        id: 'widget-gacha',
        kind: 'widget',
        label: 'Card Entry',
        size: '1x1',
        ownerId: 'scene-2',
        slot: 0,
        widgetKey: 'gacha-entry',
        commandName: 'OPEN_GACHA_ENTRY',
      },
      {
        id: 'shortcut-mal-ping',
        kind: 'shortcut',
        label: 'MAL Ping',
        size: '1x1',
        ownerId: 'dock',
        slot: 0,
        commandName: 'MAL_PING',
      },
      {
        id: 'shortcut-pomodoro',
        kind: 'shortcut',
        label: 'Pomodoro',
        size: '1x1',
        ownerId: 'dock',
        slot: 1,
        commandName: 'OPEN_POMODORO_ENTRY',
      },
      {
        id: 'shortcut-gacha',
        kind: 'shortcut',
        label: 'Cards',
        size: '1x1',
        ownerId: 'dock',
        slot: 2,
        commandName: 'OPEN_GACHA_ENTRY',
      },
    ],
  };
}

export function validateUniqueOwnership(state: WorkspaceState): OwnershipValidation {
  const seenIds = new Set<string>();
  const duplicates: string[] = [];
  const orphans: string[] = [];
  const invalidSlots: string[] = [];
  const cycles: string[] = [];

  const folderIds = new Set(
    state.items.filter((item) => item.kind === 'folder').map((item) => item.id),
  );
  const occupied = new Set<string>();

  for (const item of state.items) {
    if (seenIds.has(item.id)) {
      duplicates.push(item.id);
    } else {
      seenIds.add(item.id);
    }

    if (!isValidContainer(item.ownerId, folderIds)) {
      orphans.push(item.id);
      continue;
    }

    if (item.kind === 'folder' && isFolderContainer(item.ownerId)) {
      cycles.push(item.id);
    }

    const cells = getFootprintCells(item.ownerId, item.slot, item.size);
    if (!cells) {
      invalidSlots.push(item.id);
      continue;
    }

    let hasOverlap = false;
    for (const cell of cells) {
      const slotKey = `${item.ownerId}#${cell}`;
      if (occupied.has(slotKey)) {
        hasOverlap = true;
      } else {
        occupied.add(slotKey);
      }
    }

    if (hasOverlap) {
      invalidSlots.push(item.id);
    }
  }

  return {
    ok:
      duplicates.length === 0 &&
      orphans.length === 0 &&
      cycles.length === 0 &&
      invalidSlots.length === 0,
    duplicates,
    orphans,
    invalidSlots,
    cycles,
  };
}

function checkFootprintPlacement(
  items: readonly LayoutItem[],
  item: Pick<LayoutItem, 'id' | 'kind'>,
  ownerId: ContainerId,
  slot: number,
  size: ItemSize,
): PlacementCheck {
  const cap = getContainerCapacity(ownerId);
  if (!Number.isInteger(slot) || slot < 0 || slot >= cap) {
    return { ok: false, reason: 'CANCELLED_INVALID', cells: null };
  }

  if (item.kind === 'folder' && isFolderContainer(ownerId)) {
    return { ok: false, reason: 'REJECTED_CYCLE', cells: null };
  }

  const cells = getFootprintCells(ownerId, slot, size);
  if (!cells) {
    return { ok: false, reason: 'REJECTED_BOUNDS', cells: null };
  }

  const anchorOccupant = items.find(
    (entry) => entry.id !== item.id && entry.ownerId === ownerId && entry.slot === slot,
  );
  if (anchorOccupant) {
    return { ok: false, reason: 'REJECTED_CAPACITY', cells };
  }

  const occupied = getOccupiedCells(items, ownerId, item.id);
  if (cells.some((cell) => occupied.has(cell))) {
    return { ok: false, reason: 'REJECTED_OVERLAP', cells };
  }

  return { ok: true, reason: 'MOVED', cells };
}

export function canPlaceItem(
  state: WorkspaceState,
  itemId: string,
  ownerId: ContainerId,
  slot: number,
  size: ItemSize,
): PlacementCheck {
  const item = state.items.find((entry) => entry.id === itemId);
  if (!item) {
    return { ok: false, reason: 'CANCELLED_INVALID', cells: null };
  }

  const folderIds = new Set(
    state.items.filter((entry) => entry.kind === 'folder').map((entry) => entry.id),
  );
  if (!isValidContainer(ownerId, folderIds)) {
    return { ok: false, reason: 'CANCELLED_INVALID', cells: null };
  }

  return checkFootprintPlacement(state.items, item, ownerId, slot, size);
}

export function buildContainerSlots(
  items: readonly LayoutItem[],
  ownerId: ContainerId,
): ContainerSlotCell[] {
  const { capacity } = getContainerGrid(ownerId);
  const containerItems = items.filter((entry) => entry.ownerId === ownerId);
  const anchorBySlot = new Map<number, LayoutItem>();
  const coveredCells = new Set<number>();

  for (const item of containerItems) {
    const cells = getFootprintCells(ownerId, item.slot, item.size);
    if (cells) {
      anchorBySlot.set(item.slot, item);
      for (const cell of cells) {
        coveredCells.add(cell);
      }
    } else if (Number.isInteger(item.slot) && item.slot >= 0 && item.slot < capacity) {
      anchorBySlot.set(item.slot, item);
      coveredCells.add(item.slot);
    }
  }

  const result: ContainerSlotCell[] = [];
  for (let slot = 0; slot < capacity; slot++) {
    const item = anchorBySlot.get(slot) ?? null;
    if (!item && coveredCells.has(slot)) {
      continue;
    }
    const { col, row } = getItemCoords(ownerId, slot);
    const { colSpan, rowSpan } = item ? getSizeSpan(item.size) : { colSpan: 1, rowSpan: 1 };
    result.push({ slot, col, row, colSpan, rowSpan, item });
  }

  return result;
}

export function computeDropPreview(
  containerItems: readonly LayoutItem[],
  draggingItem: LayoutItem | null | undefined,
  ownerId: ContainerId,
  hoverTarget: DropTarget | null,
): DropPreviewBox | null {
  if (!draggingItem || !hoverTarget || hoverTarget.ownerId !== ownerId) {
    return null;
  }

  const { cols, rows, capacity } = getContainerGrid(ownerId);
  if (!Number.isInteger(hoverTarget.slot) || hoverTarget.slot < 0 || hoverTarget.slot >= capacity) {
    return null;
  }

  const { col, row } = getItemCoords(ownerId, hoverTarget.slot);
  const { colSpan, rowSpan } = getSizeSpan(draggingItem.size);
  const visColSpan = Math.max(1, Math.min(colSpan, cols - col));
  const visRowSpan = Math.max(1, Math.min(rowSpan, rows - row));

  const fallbackCells: number[] = [];
  for (let r = row; r < row + visRowSpan; r++) {
    for (let c = col; c < col + visColSpan; c++) {
      fallbackCells.push(r * cols + c);
    }
  }

  const isSameSlot =
    draggingItem.ownerId === ownerId && draggingItem.slot === hoverTarget.slot;
  let valid = true;
  let reason: MoveReason = isSameSlot ? 'CANCELLED_SAME' : 'MOVED';
  let cells = fallbackCells;

  if (!isSameSlot) {
    const check = checkFootprintPlacement(
      containerItems,
      draggingItem,
      ownerId,
      hoverTarget.slot,
      draggingItem.size,
    );
    valid = check.ok;
    reason = check.reason;
    if (check.cells) {
      cells = check.cells;
    }
  }

  return {
    col,
    row,
    colSpan: visColSpan,
    rowSpan: visRowSpan,
    valid,
    reason,
    cells,
  };
}

export function moveItem(
  state: WorkspaceState,
  itemId: string,
  target: DropTarget | null,
): MoveResult {
  if (!target) {
    return { state, changed: false, reason: 'CANCELLED_INVALID' };
  }

  const item = state.items.find((entry) => entry.id === itemId);
  if (!item) {
    return { state, changed: false, reason: 'CANCELLED_INVALID' };
  }

  if (item.ownerId === target.ownerId && item.slot === target.slot) {
    return { state, changed: false, reason: 'CANCELLED_SAME' };
  }

  const check = canPlaceItem(state, itemId, target.ownerId, target.slot, item.size);
  if (!check.ok) {
    return { state, changed: false, reason: check.reason };
  }

  const nextItems = state.items.map((entry) =>
    entry.id === itemId ? { ...entry, ownerId: target.ownerId, slot: target.slot } : entry,
  );

  return {
    state: {
      ...state,
      revision: state.revision + 1,
      items: nextItems,
    },
    changed: true,
    reason: 'MOVED',
  };
}

export function cycleItemSize(
  state: WorkspaceState,
  itemId: string,
  nextSize?: ItemSize,
): ResizeResult {
  const item = state.items.find((entry) => entry.id === itemId);
  if (!item) {
    return { state, changed: false, reason: 'NOT_FOUND' };
  }

  const currentIdx = SIZE_ORDER.indexOf(item.size);
  const resolvedSize = nextSize ?? SIZE_ORDER[(currentIdx + 1) % SIZE_ORDER.length];
  if (resolvedSize === item.size) {
    return { state, changed: false, reason: 'UNCHANGED' };
  }

  const cells = getFootprintCells(item.ownerId, item.slot, resolvedSize);
  if (!cells) {
    return { state, changed: false, reason: 'REJECTED_BOUNDS' };
  }

  const occupied = getOccupiedCells(state.items, item.ownerId, item.id);
  if (cells.some((cell) => occupied.has(cell))) {
    return { state, changed: false, reason: 'REJECTED_OVERLAP' };
  }

  return {
    state: {
      ...state,
      revision: state.revision + 1,
      items: state.items.map((entry) =>
        entry.id === itemId ? { ...entry, size: resolvedSize } : entry,
      ),
    },
    changed: true,
    reason: 'RESIZED',
  };
}

export function switchScene(state: WorkspaceState, activeScene: SceneId): WorkspaceState {
  if (state.activeScene === activeScene) {
    return state;
  }
  return {
    ...state,
    revision: state.revision + 1,
    activeScene,
  };
}

function canFitCells(
  occupied: ReadonlySet<string>,
  ownerId: ContainerId,
  slot: number,
  size: ItemSize,
): number[] | null {
  const cells = getFootprintCells(ownerId, slot, size);
  if (!cells) return null;
  for (const cell of cells) {
    if (occupied.has(`${ownerId}#${cell}`)) {
      return null;
    }
  }
  return cells;
}

function findPlacementForRestore(
  occupied: ReadonlySet<string>,
  ownerId: ContainerId,
  preferredSlot: number,
  preferredSize: ItemSize,
): { slot: number; size: ItemSize; cells: number[] } | null {
  const cap = getContainerCapacity(ownerId);
  const sizesToTry: ItemSize[] =
    preferredSize === '2x2'
      ? ['2x2', '2x1', '1x1']
      : preferredSize === '2x1'
        ? ['2x1', '1x1']
        : ['1x1'];

  for (const size of sizesToTry) {
    if (Number.isInteger(preferredSlot) && preferredSlot >= 0 && preferredSlot < cap) {
      const preferredCells = canFitCells(occupied, ownerId, preferredSlot, size);
      if (preferredCells) {
        return { slot: preferredSlot, size, cells: preferredCells };
      }
    }
    for (let s = 0; s < cap; s++) {
      const cells = canFitCells(occupied, ownerId, s, size);
      if (cells) {
        return { slot: s, size, cells };
      }
    }
  }

  return null;
}

export function sanitizeRestoredState(raw: unknown): RestoreResult {
  if (!raw || typeof raw !== 'object') {
    return {
      state: createDefaultWorkspaceState(),
      recoveredOfflineSlots: [],
      droppedInvalid: ['root'],
    };
  }

  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1 || !Array.isArray(obj.items)) {
    return {
      state: createDefaultWorkspaceState(),
      recoveredOfflineSlots: [],
      droppedInvalid: ['schema'],
    };
  }

  const activeScene: SceneId = obj.activeScene === 'scene-2' ? 'scene-2' : 'scene-1';
  const revision =
    typeof obj.revision === 'number' && Number.isInteger(obj.revision) && obj.revision >= 1
      ? obj.revision
      : 1;
  const hotkey =
    typeof obj.hotkey === 'string' && obj.hotkey.trim().length > 0
      ? obj.hotkey.trim()
      : 'Ctrl+Alt+Space';

  const droppedInvalid: string[] = [];
  const recoveredOfflineSlots: string[] = [];
  const seenIds = new Set<string>();
  const prelimItems: LayoutItem[] = [];

  for (let idx = 0; idx < obj.items.length; idx++) {
    const candidate = obj.items[idx] as Record<string, unknown> | null;
    if (!candidate || typeof candidate !== 'object') {
      droppedInvalid.push(`index:${idx}`);
      continue;
    }

    const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
    const kind = candidate.kind as ItemKind;
    const label = typeof candidate.label === 'string' ? candidate.label : id;
    const size = VALID_SIZES.has(candidate.size as ItemSize)
      ? (candidate.size as ItemSize)
      : '1x1';
    const ownerId = typeof candidate.ownerId === 'string' ? candidate.ownerId : '';
    const slot = typeof candidate.slot === 'number' ? candidate.slot : -1;

    if (!id || !VALID_KINDS.has(kind) || !ownerId) {
      droppedInvalid.push(id || `index:${idx}`);
      continue;
    }
    if (seenIds.has(id)) {
      droppedInvalid.push(id);
      continue;
    }
    seenIds.add(id);

    const widgetKey = typeof candidate.widgetKey === 'string' ? candidate.widgetKey : undefined;
    const commandName =
      typeof candidate.commandName === 'string' && VALID_COMMANDS.has(candidate.commandName as NamedCommand)
        ? (candidate.commandName as NamedCommand)
        : undefined;

    let offline = false;
    if (kind === 'widget') {
      if (!widgetKey || !KNOWN_WIDGET_KEYS.has(widgetKey as KnownWidgetKey)) {
        offline = true;
      }
    }

    prelimItems.push({
      id,
      kind,
      label,
      size,
      ownerId: ownerId as ContainerId,
      slot,
      ...(widgetKey !== undefined ? { widgetKey } : {}),
      ...(commandName !== undefined ? { commandName } : {}),
      ...(kind === 'widget' ? { offline } : {}),
    });
  }

  const validFolderIds = new Set(
    prelimItems
      .filter((item) => item.kind === 'folder' && !isFolderContainer(item.ownerId))
      .map((item) => item.id),
  );

  const occupied = new Set<string>();
  const finalItems: LayoutItem[] = [];

  for (const item of prelimItems) {
    if (!isValidContainer(item.ownerId, validFolderIds)) {
      droppedInvalid.push(item.id);
      continue;
    }
    if (item.kind === 'folder' && isFolderContainer(item.ownerId)) {
      droppedInvalid.push(item.id);
      continue;
    }

    const placement = findPlacementForRestore(occupied, item.ownerId, item.slot, item.size);
    if (!placement) {
      droppedInvalid.push(item.id);
      continue;
    }

    for (const cell of placement.cells) {
      occupied.add(`${item.ownerId}#${cell}`);
    }
    if (item.offline) {
      recoveredOfflineSlots.push(item.id);
    }
    finalItems.push({ ...item, slot: placement.slot, size: placement.size });
  }

  return {
    state: {
      schemaVersion: 1,
      revision,
      activeScene,
      hotkey,
      items: finalItems,
    },
    recoveredOfflineSlots,
    droppedInvalid,
  };
}
