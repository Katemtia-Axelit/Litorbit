import type { PointerEvent as ReactPointerEvent } from 'react';
import '../local-controls.css';
import type { ItemSize, LayoutItem, MalAdapterState, NamedCommand } from '../types';
import { FocusTimer } from './FocusTimer';

const COMMAND_LABELS: Record<NamedCommand, string> = {
  OPEN_POMODORO_ENTRY: '番茄入口',
  OPEN_GACHA_ENTRY: '抽卡入口',
  MAL_REFRESH: '刷新动态',
  MAL_PING: '检查连接',
  TOGGLE_FAULT_INJECTION: '切换故障模拟',
};

const MAL_CONNECTION_LABELS: Record<MalAdapterState['connection'], string> = {
  CONNECTED: '数据源已连接',
  DISCONNECTED: '未连接',
  TIMEOUT: '连接超时',
};

const MAL_FRESHNESS_LABELS: Record<string, string> = {
  FRESH: '近期',
  STALE: '陈旧',
  UNKNOWN: '时效未知',
};

const MAL_EVIDENCE_LABELS: Record<string, string> = {
  VERIFIED_ACTIVITY: '已核实活动',
  NO_RECENT_EVIDENCE: '暂无近期证据',
  UNKNOWN: '证据未知',
};

const MAL_PROGRESS_PATTERN =
  /^(FRESH|STALE|UNKNOWN)\s+evidence=(VERIFIED_ACTIVITY|NO_RECENT_EVIDENCE|UNKNOWN)$/;

export function formatMalProgress(progress: string, showSlotMeta: boolean): string {
  if (showSlotMeta) return progress;
  const match = MAL_PROGRESS_PATTERN.exec(progress);
  if (!match) return progress;
  const freshnessLabel = MAL_FRESHNESS_LABELS[match[1]] ?? match[1];
  const evidenceLabel = MAL_EVIDENCE_LABELS[match[2]] ?? match[2];
  return `${freshnessLabel}，${evidenceLabel}`;
}

export function formatDisplayWidgetLabel(item: LayoutItem, showSlotMeta: boolean): string {
  if (showSlotMeta) return item.label;
  if (
    item.id === 'widget-mal' &&
    item.kind === 'widget' &&
    item.widgetKey === 'mal-status' &&
    item.label === 'MAL Status'
  ) {
    return 'MAL 状态';
  }
  if (
    item.id === 'widget-pomodoro' &&
    item.kind === 'widget' &&
    item.widgetKey === 'pomodoro-entry' &&
    item.label === 'Pomodoro Entry'
  ) {
    return '番茄入口';
  }
  if (
    item.id === 'widget-gacha' &&
    item.kind === 'widget' &&
    item.widgetKey === 'gacha-entry' &&
    item.label === 'Card Entry'
  ) {
    return '抽卡入口';
  }
  return item.label;
}

interface WidgetProps {
  item: LayoutItem;
  malState: MalAdapterState;
  isDragging: boolean;
  showSlotMeta?: boolean;
  onStartDrag: (itemId: string, event: ReactPointerEvent<HTMLElement>) => void;
  onResize: (itemId: string, nextSize?: ItemSize) => void;
  onInvokeCommand: (command: NamedCommand) => void;
}

export function Widget({
  item,
  malState,
  isDragging,
  showSlotMeta = false,
  onStartDrag,
  onResize,
  onInvokeCommand,
}: WidgetProps) {
  const isOffline = item.offline === true;
  const isFocusTimer = !isOffline && item.widgetKey === 'pomodoro-entry';
  const displayLabel = formatDisplayWidgetLabel(item, showSlotMeta);

  return (
    <div
      className={`wb-card wb-widget size-${item.size} ${isFocusTimer ? 'is-focus-timer' : ''} ${
        isOffline ? 'is-offline' : ''
      } ${isDragging ? 'is-dragging' : ''}`}
      data-item-id={item.id}
      data-item-size={item.size}
    >
      <div
        className="wb-card-header"
        onPointerDown={(e) => onStartDrag(item.id, e)}
        title={showSlotMeta ? 'Drag to move (Esc to cancel)' : '拖拽移动（Esc 取消）'}
      >
        {(showSlotMeta || isOffline) && (
          <span className="wb-badge">
            {showSlotMeta
              ? isOffline
                ? 'OFFLINE'
                : item.kind.toUpperCase()
              : '离线'}
          </span>
        )}
        <span className="wb-title">{displayLabel}</span>
        <div className="wb-btn-group">
          <button
            type="button"
            className="wb-mini-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onResize(item.id)}
            title={showSlotMeta ? 'Cycle widget size' : '切换组件尺寸'}
            aria-label={`调整尺寸（当前 ${item.size}）`}
          >
            {showSlotMeta ? item.size : '调整尺寸'}
          </button>
          {item.size !== '1x1' && (
            <button
              type="button"
              className="wb-mini-btn"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onResize(item.id, '1x1')}
              title={showSlotMeta ? 'Shrink to 1x1' : '缩小为最小尺寸'}
              aria-label={showSlotMeta ? '缩小为 1x1' : '缩小为最小尺寸'}
            >
              {showSlotMeta ? '1x1' : '缩小'}
            </button>
          )}
        </div>
      </div>

      <div className="wb-card-body">
        {isOffline ? (
          <div className="wb-offline-box">
            <strong>{showSlotMeta ? 'Preserved Offline Slot' : '离线占位槽'}</strong>
            {showSlotMeta ? (
              <>
                <span>widgetKey: {item.widgetKey ?? 'missing'}</span>
                <span>Slot kept safely across restore (offline: true)</span>
              </>
            ) : (
              <span>该位置已保留，待组件恢复后可用</span>
            )}
          </div>
        ) : item.widgetKey === 'mal-status' ? (
          <div className="wb-mal-box">
            <div className="wb-mal-status-row">
              <span
                className={`wb-pill ${
                  malState.status === 'OK' ? 'pill-ok' : 'pill-unknown'
                }`}
              >
                {showSlotMeta
                  ? malState.status
                  : malState.status === 'OK'
                    ? '正常'
                    : '未知'}
              </span>
              <span className="wb-meta">
                {showSlotMeta
                  ? `${malState.connection} | seq=${malState.lastAppliedSeq} | dropped=${malState.staleEventsDropped}`
                  : MAL_CONNECTION_LABELS[malState.connection]}
              </span>
            </div>
            {showSlotMeta && malState.lastReason && (
              <div className="wb-reason">{malState.lastReason}</div>
            )}
            {malState.items.length === 0 ? (
              <div className="wb-meta">
                {showSlotMeta
                  ? 'No verified read-only MAL records.'
                  : '暂无可核实的只读记录。'}
              </div>
            ) : (
              <ul className="wb-mal-list">
                {malState.items.map((entry) => (
                  <li key={entry.id}>
                    <span>{entry.title}</span>
                    <span>{formatMalProgress(entry.progress, showSlotMeta)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : item.widgetKey === 'pomodoro-entry' ? (
          <FocusTimer
            size={item.size}
            commandName={item.commandName}
            onInvokeCommand={onInvokeCommand}
          />
        ) : (
          <div className="wb-stub-box">
            <p className="wb-meta">
              {showSlotMeta
                ? item.commandName
                  ? `Named entry: ${item.commandName}`
                  : 'Read-only workbench slot'
                : item.commandName
                  ? COMMAND_LABELS[item.commandName]
                  : '只读工作台组件'}
            </p>
            {item.commandName && (
              <button
                type="button"
                className="wb-action-btn"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onInvokeCommand(item.commandName!)}
                aria-label={
                  showSlotMeta
                    ? `Trigger ${item.commandName}`
                    : `执行${COMMAND_LABELS[item.commandName]}`
                }
              >
                {showSlotMeta
                  ? `Trigger ${item.commandName}`
                  : COMMAND_LABELS[item.commandName]}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
