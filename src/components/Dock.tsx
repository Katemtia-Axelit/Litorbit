import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  getFocusTimerSnapshot,
  isFocusTimerActivelyRunning,
  subscribeFocusTimer,
  type FocusTimerState,
} from '../focus-timer';
import { buildContainerSlots, computeDropPreview, getContainerGrid } from '../layout';
import '../local-controls.css';
import type { DropTarget, ItemSize, LayoutItem, NamedCommand } from '../types';

interface DockProps {
  items: LayoutItem[];
  draggingItem: LayoutItem | null;
  hoverTarget: DropTarget | null;
  onStartDrag: (itemId: string, event: ReactPointerEvent<HTMLElement>) => void;
  onResize: (itemId: string, nextSize?: ItemSize) => void;
  onInvokeCommand: (command: NamedCommand) => void;
}

export interface DockRunningEvidence {
  running: boolean;
  reason: string;
}

const COMMAND_LABELS: Record<NamedCommand, string> = {
  OPEN_POMODORO_ENTRY: '番茄入口',
  OPEN_GACHA_ENTRY: '抽卡入口',
  MAL_REFRESH: '刷新动态',
  MAL_PING: '检查连接',
  TOGGLE_FAULT_INJECTION: '切换故障模拟',
};

export function getDockRunningEvidence(
  item: LayoutItem,
  timerState: FocusTimerState,
  nowMs = Date.now(),
): DockRunningEvidence {
  if (item.offline) {
    return { running: false, reason: '离线占位槽，无运行证据' };
  }
  if (item.kind === 'widget' && item.widgetKey === 'pomodoro-entry') {
    return isFocusTimerActivelyRunning(timerState, nowMs)
      ? { running: true, reason: '本地计时运行中' }
      : { running: false, reason: '本地计时未运行' };
  }
  return { running: false, reason: '无可信运行证据' };
}

function DockIcon({ item }: { item: LayoutItem }) {
  if (item.offline) {
    return (
      <svg className="lc-dock-icon-svg" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 4 3 20h18L12 4Zm0 6v4m0 3h.01"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (item.kind === 'folder') {
    return (
      <svg className="lc-dock-icon-svg" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (item.widgetKey === 'pomodoro-entry' || item.commandName === 'OPEN_POMODORO_ENTRY') {
    return (
      <svg className="lc-dock-icon-svg" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="13" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M12 9v4l2.5 2M9.5 3h5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (item.widgetKey === 'gacha-entry' || item.commandName === 'OPEN_GACHA_ENTRY') {
    return (
      <svg className="lc-dock-icon-svg" viewBox="0 0 24 24" aria-hidden="true">
        <rect
          x="5"
          y="4"
          width="14"
          height="16"
          rx="2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        />
        <path d="M9 9h6M9 13h6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (
    item.widgetKey === 'mal-status' ||
    item.commandName === 'MAL_PING' ||
    item.commandName === 'MAL_REFRESH'
  ) {
    return (
      <svg className="lc-dock-icon-svg" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M3 12h4l2.5-6 5 12L17 12h4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg className="lc-dock-icon-svg" viewBox="0 0 24 24" aria-hidden="true">
      <rect
        x="6"
        y="6"
        width="12"
        height="12"
        rx="2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      />
    </svg>
  );
}

export function Dock({
  items,
  draggingItem,
  hoverTarget,
  onStartDrag,
  onResize,
  onInvokeCommand,
}: DockProps) {
  const grid = getContainerGrid('dock');
  const slots = buildContainerSlots(items, 'dock');
  const preview = computeDropPreview(items, draggingItem, 'dock', hoverTarget);

  const [timerState, setTimerState] = useState<FocusTimerState>(() => getFocusTimerSnapshot().state);
  const [previewItemId, setPreviewItemId] = useState<string | null>(null);
  const popoverIdPrefix = useId();
  const dockRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setTimerState(getFocusTimerSnapshot().state);
    return subscribeFocusTimer(() => {
      setTimerState(getFocusTimerSnapshot().state);
    });
  }, []);

  useEffect(() => {
    if (previewItemId && !items.some((entry) => entry.id === previewItemId)) {
      setPreviewItemId(null);
    }
  }, [items, previewItemId]);

  useEffect(() => {
    if (draggingItem) {
      setPreviewItemId(null);
    }
  }, [draggingItem]);

  useEffect(() => {
    if (!previewItemId) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPreviewItemId(null);
      }
    };

    const handlePointerDownOutside = (event: PointerEvent) => {
      if (!dockRef.current) return;
      if (!dockRef.current.contains(event.target as Node)) {
        setPreviewItemId(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handlePointerDownOutside);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handlePointerDownOutside);
    };
  }, [previewItemId]);

  const nowMs = Date.now();
  const activePreviewItem = previewItemId
    ? (items.find((entry) => entry.id === previewItemId) ?? null)
    : null;
  const activeEvidence = activePreviewItem
    ? getDockRunningEvidence(activePreviewItem, timerState, nowMs)
    : null;

  return (
    <footer
      ref={dockRef}
      className="lc-dock-shell"
      aria-label="底部浮动 Dock"
    >
      {activePreviewItem && activeEvidence && (
        <div
          id={`${popoverIdPrefix}-${activePreviewItem.id}`}
          className="lc-dock-popover"
          role="dialog"
          aria-label={`${activePreviewItem.label} 预览`}
        >
          <div className="lc-dock-popover-head">
            <span className="lc-dock-popover-title">{activePreviewItem.label}</span>
            <span className="wb-meta">{activePreviewItem.size}</span>
          </div>
          <p
            className={`lc-dock-popover-state ${activePreviewItem.offline ? 'is-offline' : ''}`}
          >
            {activePreviewItem.offline
              ? '离线占位槽，未连接'
              : activeEvidence.reason}
          </p>
          <div className="lc-dock-popover-actions">
            {activePreviewItem.commandName && (
              <button
                type="button"
                className="wb-action-btn"
                onClick={() => {
                  onInvokeCommand(activePreviewItem.commandName!);
                }}
                aria-label={`发送${COMMAND_LABELS[activePreviewItem.commandName]}请求（回执不代表已运行）`}
              >
                发送请求
              </button>
            )}
            <button
              type="button"
              className="wb-mini-btn"
              onClick={() => onResize(activePreviewItem.id)}
              title="切换槽位尺寸"
            >
              尺寸 {activePreviewItem.size}
            </button>
            {activePreviewItem.size !== '1x1' && (
              <button
                type="button"
                className="wb-mini-btn"
                onClick={() => onResize(activePreviewItem.id, '1x1')}
                title="缩小为 1x1"
              >
                缩为 1x1
              </button>
            )}
            <button
              type="button"
              className="wb-mini-btn"
              onClick={() => setPreviewItemId(null)}
            >
              关闭
            </button>
          </div>
          {activePreviewItem.commandName && (
            <p className="lc-dock-popover-note">
              {COMMAND_LABELS[activePreviewItem.commandName]}（仅发送请求，回执不代表已运行）
            </p>
          )}
        </div>
      )}

      <div
        className="lc-dock-grid"
        data-drop-grid-owner="dock"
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

          if (!item) {
            return (
              <div
                key={`empty-${cell.slot}`}
                className={`lc-dock-slot ${hoverClass}`}
                style={{
                  gridColumn: `${cell.col + 1} / span ${cell.colSpan}`,
                  gridRow: `${cell.row + 1} / span ${cell.rowSpan}`,
                }}
                data-drop-owner="dock"
                data-drop-slot={cell.slot}
                aria-label={`Dock 空槽 ${cell.slot + 1}`}
              >
                <span className="lc-dock-empty-label" aria-hidden="true">
                  {cell.slot + 1}
                </span>
              </div>
            );
          }

          const evidence = getDockRunningEvidence(item, timerState, nowMs);
          const isExpanded = previewItemId === item.id;
          const popoverId = `${popoverIdPrefix}-${item.id}`;
          const accessibleName = `${item.label}（${evidence.reason}，点击预览）`;

          return (
            <div
              key={item.id}
              className={`lc-dock-slot is-occupied ${hoverClass}`}
              style={{
                gridColumn: `${cell.col + 1} / span ${cell.colSpan}`,
                gridRow: `${cell.row + 1} / span ${cell.rowSpan}`,
              }}
              data-item-slot-box="true"
              data-item-owner="dock"
              data-item-col={cell.col}
              data-item-row={cell.row}
              data-item-col-span={cell.colSpan}
              data-item-row-span={cell.rowSpan}
              data-grid-cols={grid.cols}
              data-item-slot={cell.slot}
              data-item-size={item.size}
            >
              <div
                className={`lc-dock-item size-${item.size} ${
                  draggingItem?.id === item.id ? 'is-dragging' : ''
                } ${item.offline ? 'is-offline' : ''}`}
                data-item-id={item.id}
                data-item-size={item.size}
                data-running-evidence={evidence.running ? 'verified' : 'none'}
                onPointerDown={(e) => onStartDrag(item.id, e)}
                title={`${item.label}（拖拽移动，点击预览）`}
              >
                <button
                  type="button"
                  className="lc-dock-icon-btn"
                  aria-label={accessibleName}
                  aria-expanded={isExpanded}
                  aria-controls={isExpanded ? popoverId : undefined}
                  onClick={() => {
                    if (draggingItem) return;
                    setPreviewItemId((prev) => (prev === item.id ? null : item.id));
                  }}
                >
                  <DockIcon item={item} />
                  {item.size !== '1x1' && (
                    <span className="lc-dock-inline-label">{item.label}</span>
                  )}
                </button>
                {evidence.running && (
                  <span
                    className="lc-dock-running-dot"
                    role="status"
                    aria-label="本地计时运行中"
                    data-testid={`running-dot-${item.id}`}
                  />
                )}
              </div>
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
    </footer>
  );
}
