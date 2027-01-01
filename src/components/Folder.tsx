import type { PointerEvent as ReactPointerEvent } from 'react';
import { buildContainerSlots, computeDropPreview, getContainerGrid } from '../layout';
import type { DropTarget, ItemSize, LayoutItem, MalAdapterState, NamedCommand } from '../types';
import { Widget, formatDisplayWidgetLabel } from './Widget';

export function formatDisplayFolderLabel(folder: LayoutItem, showSlotMeta: boolean): string {
  if (showSlotMeta) return folder.label;
  if (folder.id === 'folder-study' && folder.kind === 'folder' && folder.label === 'Study Hub') {
    return '学习中心';
  }
  return folder.label;
}

interface FolderProps {
  folder: LayoutItem;
  childrenItems: LayoutItem[];
  isOpen: boolean;
  malState: MalAdapterState;
  draggingItem: LayoutItem | null;
  hoverTarget: DropTarget | null;
  showSlotMeta?: boolean;
  onToggleOpen: (folderId: string) => void;
  onStartDrag: (itemId: string, event: ReactPointerEvent<HTMLElement>) => void;
  onResize: (itemId: string, nextSize?: ItemSize) => void;
  onInvokeCommand: (command: NamedCommand) => void;
}

export function Folder({
  folder,
  childrenItems,
  isOpen,
  malState,
  draggingItem,
  hoverTarget,
  showSlotMeta = false,
  onToggleOpen,
  onStartDrag,
  onResize,
  onInvokeCommand,
}: FolderProps) {
  const folderOwner = `folder:${folder.id}` as const;
  const grid = getContainerGrid(folderOwner);
  const slots = buildContainerSlots(childrenItems, folderOwner);
  const preview = computeDropPreview(childrenItems, draggingItem, folderOwner, hoverTarget);
  const displayLabel = formatDisplayFolderLabel(folder, showSlotMeta);

  return (
    <div
      className={`wb-card wb-folder size-${folder.size} ${isOpen ? 'is-open' : ''} ${
        draggingItem?.id === folder.id ? 'is-dragging' : ''
      }`}
      data-item-id={folder.id}
      data-item-size={folder.size}
    >
      <div
        className="wb-card-header"
        onPointerDown={(e) => onStartDrag(folder.id, e)}
        title={
          showSlotMeta
            ? 'Drag folder to Scene or Dock (nested folders rejected)'
            : '拖拽文件夹到场景或 Dock（不支持嵌套文件夹）'
        }
      >
        <span className="wb-badge">
          {showSlotMeta
            ? `FOLDER (${childrenItems.length})`
            : childrenItems.length > 0
              ? `${childrenItems.length} 项`
              : '空'}
        </span>
        <span className="wb-title">{displayLabel}</span>
        <div className="wb-btn-group">
          <button
            type="button"
            className="wb-mini-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onResize(folder.id)}
            title={showSlotMeta ? 'Cycle folder size' : '切换文件夹尺寸'}
            aria-label={`调整文件夹尺寸（当前 ${folder.size}）`}
          >
            {showSlotMeta ? folder.size : '调整尺寸'}
          </button>
          {folder.size !== '1x1' && (
            <button
              type="button"
              className="wb-mini-btn"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onResize(folder.id, '1x1')}
              title={showSlotMeta ? 'Shrink to 1x1' : '缩小为最小尺寸'}
              aria-label={showSlotMeta ? '缩小为 1x1' : '缩小文件夹为最小尺寸'}
            >
              {showSlotMeta ? '1x1' : '缩小'}
            </button>
          )}
          <button
            type="button"
            className="wb-mini-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onToggleOpen(folder.id)}
            aria-expanded={isOpen}
            aria-label={
              showSlotMeta
                ? `${isOpen ? 'Close' : 'Open'} folder ${folder.label}`
                : `${isOpen ? '收起' : '展开'}文件夹 ${displayLabel}`
            }
          >
            {showSlotMeta ? (isOpen ? 'Close' : 'Open') : isOpen ? '收起' : '展开'}
          </button>
        </div>
      </div>

      <div className="wb-card-body">
        {!isOpen ? (
          <div className="wb-folder-preview">
            {childrenItems.length === 0 ? (
              <span className="wb-meta">
                {showSlotMeta
                  ? 'Empty folder — Open to drop items inside'
                  : '空文件夹 — 展开后可拖入项目'}
              </span>
            ) : (
              childrenItems.map((child) => (
                <span key={child.id} className="wb-chip">
                  {formatDisplayWidgetLabel(child, showSlotMeta)}
                </span>
              ))
            )}
          </div>
        ) : (
          <div
            className="wb-folder-drawer"
            data-drop-grid-owner={folderOwner}
            data-drop-cols={grid.cols}
            data-drop-rows={grid.rows}
          >
            {slots.map((cell) => {
              const child = cell.item;
              const isPreviewCell = preview ? preview.cells.includes(cell.slot) : false;
              const hoverClass = isPreviewCell
                ? preview?.valid
                  ? 'is-drop-hover'
                  : 'is-drop-invalid'
                : '';

              return (
                <div
                  key={child ? child.id : `empty-${cell.slot}`}
                  className={`wb-slot wb-folder-slot ${child ? `span-${child.size}` : ''} ${hoverClass}`}
                  style={{
                    gridColumn: `${cell.col + 1} / span ${cell.colSpan}`,
                    gridRow: `${cell.row + 1} / span ${cell.rowSpan}`,
                  }}
                  {...(child
                    ? {
                        'data-item-slot-box': 'true',
                        'data-item-owner': folderOwner,
                        'data-item-col': cell.col,
                        'data-item-row': cell.row,
                        'data-item-col-span': cell.colSpan,
                        'data-item-row-span': cell.rowSpan,
                        'data-grid-cols': grid.cols,
                        'data-item-slot': cell.slot,
                        'data-item-size': child.size,
                      }
                    : {
                        'data-drop-owner': folderOwner,
                        'data-drop-slot': cell.slot,
                      })}
                >
                  {child ? (
                    <Widget
                      item={child}
                      malState={malState}
                      isDragging={draggingItem?.id === child.id}
                      showSlotMeta={showSlotMeta}
                      onStartDrag={onStartDrag}
                      onResize={onResize}
                      onInvokeCommand={onInvokeCommand}
                    />
                  ) : showSlotMeta ? (
                    <span className="wb-empty-slot">
                      r{cell.row + 1}c{cell.col + 1} (#{cell.slot})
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
        )}
      </div>
    </div>
  );
}
