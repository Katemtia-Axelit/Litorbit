import type { PointerEvent as ReactPointerEvent } from 'react';
import { buildContainerSlots, computeDropPreview, getContainerGrid } from '../layout';
import type {
  DropTarget,
  ItemSize,
  LayoutItem,
  MalAdapterState,
  NamedCommand,
  SceneId,
} from '../types';
import { Folder } from './Folder';
import { Widget } from './Widget';

interface SceneProps {
  sceneId: SceneId;
  allItems: LayoutItem[];
  openFolders: ReadonlySet<string>;
  malState: MalAdapterState;
  draggingItem: LayoutItem | null;
  hoverTarget: DropTarget | null;
  showSlotMeta?: boolean;
  onToggleFolder: (folderId: string) => void;
  onStartDrag: (itemId: string, event: ReactPointerEvent<HTMLElement>) => void;
  onResize: (itemId: string, nextSize?: ItemSize) => void;
  onInvokeCommand: (command: NamedCommand) => void;
}

export function Scene({
  sceneId,
  allItems,
  openFolders,
  malState,
  draggingItem,
  hoverTarget,
  showSlotMeta = false,
  onToggleFolder,
  onStartDrag,
  onResize,
  onInvokeCommand,
}: SceneProps) {
  const grid = getContainerGrid(sceneId);
  const slots = buildContainerSlots(allItems, sceneId);
  const preview = computeDropPreview(allItems, draggingItem, sceneId, hoverTarget);

  return (
    <section className="wb-scene" aria-label={sceneId}>
      <div
        className={`wb-scene-grid ${draggingItem ? 'is-drag-active' : ''}`}
        data-drop-grid-owner={sceneId}
        data-drop-cols={grid.cols}
        data-drop-rows={grid.rows}
      >
        {slots.map((cell) => {
          const item = cell.item;
          const isPreviewCell = preview ? preview.cells.includes(cell.slot) : false;
          const hoverClass = isPreviewCell
            ? preview?.valid
              ? 'is-drop-hover'
              : 'is-drop-invalid'
            : '';

          return (
            <div
              key={item ? item.id : `empty-${cell.slot}`}
              className={`wb-slot wb-scene-slot ${item ? `span-${item.size}` : ''} ${hoverClass}`}
              style={{
                gridColumn: `${cell.col + 1} / span ${cell.colSpan}`,
                gridRow: `${cell.row + 1} / span ${cell.rowSpan}`,
              }}
              {...(item
                ? {
                    'data-item-slot-box': 'true',
                    'data-item-owner': sceneId,
                    'data-item-col': cell.col,
                    'data-item-row': cell.row,
                    'data-item-col-span': cell.colSpan,
                    'data-item-row-span': cell.rowSpan,
                    'data-grid-cols': grid.cols,
                    'data-item-slot': cell.slot,
                    'data-item-size': item.size,
                  }
                : {
                    'data-drop-owner': sceneId,
                    'data-drop-slot': cell.slot,
                  })}
            >
              {item ? (
                item.kind === 'folder' ? (
                  <Folder
                    folder={item}
                    childrenItems={allItems.filter(
                      (child) => child.ownerId === `folder:${item.id}`,
                    )}
                    isOpen={openFolders.has(item.id)}
                    malState={malState}
                    draggingItem={draggingItem}
                    hoverTarget={hoverTarget}
                    showSlotMeta={showSlotMeta}
                    onToggleOpen={onToggleFolder}
                    onStartDrag={onStartDrag}
                    onResize={onResize}
                    onInvokeCommand={onInvokeCommand}
                  />
                ) : (
                  <Widget
                    item={item}
                    malState={malState}
                    isDragging={draggingItem?.id === item.id}
                    showSlotMeta={showSlotMeta}
                    onStartDrag={onStartDrag}
                    onResize={onResize}
                    onInvokeCommand={onInvokeCommand}
                  />
                )
              ) : showSlotMeta ? (
                <span className="wb-empty-slot">
                  {sceneId} r{cell.row + 1}c{cell.col + 1} (#{cell.slot})
                </span>
              ) : null}
            </div>
          );
        })}

        {preview && (
          <div
            className={`wb-drop-preview ${preview.valid ? 'is-valid' : 'is-invalid'}`}
            style={{
              gridColumn: `${preview.col + 1} / span ${preview.colSpan}`,
              gridRow: `${preview.row + 1} / span ${preview.rowSpan}`,
            }}
            aria-hidden="true"
          />
        )}
      </div>
    </section>
  );
}
