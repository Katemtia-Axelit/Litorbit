import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  selectCommunicationCausalLanes,
  selectCommunicationEvidenceTable,
  selectCommunicationTimeline,
  type CommunicationBindingState,
  type CommunicationEventSet,
  type CommunicationProcessedStatus,
  type CommunicationReceiptStatus,
  type CommunicationSelection,
  type CommunicationSendStatus,
  type CommunicationState,
} from '../communication-live';
import type {
  CommunicationSourceStatus,
  CommunicationTaskOption,
} from '../communication-source';
import type { MalFreshness } from '../mal-live';
import './communication.css';

export type CommunicationViewId = 'avatar-timeline' | 'causal-lanes' | 'evidence-table';

export const COMMUNICATION_VIEWS: readonly { id: CommunicationViewId; label: string }[] = [
  { id: 'avatar-timeline', label: '头像时间线' },
  { id: 'causal-lanes', label: '角色与因果泳道' },
  { id: 'evidence-table', label: '关联证据表' },
] as const;

export function nextCommunicationView(
  current: CommunicationViewId,
  key: string,
): CommunicationViewId | null {
  const idx = COMMUNICATION_VIEWS.findIndex((v) => v.id === current);
  if (idx < 0) return null;
  if (key === 'ArrowRight') {
    return COMMUNICATION_VIEWS[(idx + 1) % COMMUNICATION_VIEWS.length].id;
  }
  if (key === 'ArrowLeft') {
    return COMMUNICATION_VIEWS[(idx - 1 + COMMUNICATION_VIEWS.length) % COMMUNICATION_VIEWS.length].id;
  }
  if (key === 'Home') {
    return COMMUNICATION_VIEWS[0].id;
  }
  if (key === 'End') {
    return COMMUNICATION_VIEWS[COMMUNICATION_VIEWS.length - 1].id;
  }
  return null;
}

export function formatCommunicationStateLabel(state: CommunicationState): string {
  switch (state) {
    case 'SEND_RECORDED':
      return '已记录发送';
    case 'RECEIVED_PROCESSING_UNKNOWN':
      return '已接收（处理未知）';
    case 'RECEIVED_NOT_PROCESSED':
      return '已接收未处理';
    case 'PROCESSED':
      return '已处理';
    case 'FAILURE':
      return '失败';
    case 'UNKNOWN':
      return '未知';
  }
}

export function formatSendStatusLabel(status: CommunicationSendStatus): string {
  switch (status) {
    case 'SENT':
      return '已发送';
    case 'ACCEPTED_LOCAL_NOT_SENT':
      return '本地受理未发送';
    case 'NOT_SENT':
      return '未发送';
    case 'FAILED':
      return '发送失败';
    case 'UNKNOWN':
      return '未知';
  }
}

function formatReceiptLabel(status: CommunicationReceiptStatus): string {
  switch (status) {
    case 'RECEIVED':
      return '已接收';
    case 'NOT_RECEIVED':
      return '未接收';
    case 'UNKNOWN':
      return '未知';
  }
}

function formatProcessedLabel(status: CommunicationProcessedStatus): string {
  switch (status) {
    case 'PROCESSED':
      return '已处理';
    case 'NOT_PROCESSED':
      return '未处理';
    case 'UNKNOWN':
      return '未知';
  }
}

export function formatFreshnessLabel(freshness: MalFreshness): string {
  switch (freshness) {
    case 'FRESH':
      return '新鲜';
    case 'STALE':
      return '陈旧';
    case 'UNKNOWN':
      return '未知';
  }
}

export function formatBindingStateLabel(state: CommunicationBindingState): string {
  switch (state) {
    case 'EXACT':
      return '精确匹配';
    case 'PARTIAL':
      return '部分匹配';
    case 'MISMATCH':
      return '不匹配';
    case 'UNKNOWN':
      return '未知';
  }
}

export function formatSourceConnectivityLabel(
  status: CommunicationSourceStatus,
  offline: boolean,
): string {
  if (status === 'ERROR') return '数据源读取异常';
  if (offline || status === 'OFFLINE') return '数据源离线';
  return '数据源已连接';
}

export function formatCommSourceLabel(source: string | null): string {
  if (!source || source === 'UNKNOWN') return '未知来源';
  if (source === 'dispatcher') return '调度器';
  if (source === 'queue') return '队列';
  return source;
}

export function formatTimestamp(at: string | null): string {
  if (!at) return '时间未知';
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return '时间未知';
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatTaskContextLabel(selection: CommunicationSelection | null): string {
  if (!selection) return '未选择任务';
  return selection.task_id ?? selection.task_token ?? selection.run_id ?? '未知任务';
}

function hasSelectionIdentity(selection: CommunicationSelection | null): boolean {
  return Boolean(selection && (selection.task_token || selection.task_id || selection.run_id));
}

function buildOptionKey(selection: CommunicationSelection | null): string {
  if (!selection) return '';
  return `${selection.task_token ?? ''}|${selection.task_id ?? ''}|${selection.run_id ?? ''}`;
}

function formatUnavailableSelectionLabel(selection: CommunicationSelection): string {
  const primaryId = selection.task_id ?? selection.task_token ?? '未知任务';
  const identity = selection.run_id ? `${primaryId} (${selection.run_id})` : primaryId;
  return `${identity}（当前不可用）`;
}

export interface CommunicationWorkspaceProps {
  eventSet: CommunicationEventSet;
  sourceLabel: string;
  sourceStatus: CommunicationSourceStatus;
  errorCode: string | null;
  loading: boolean;
  taskOptions: CommunicationTaskOption[];
  selectedTask: CommunicationSelection | null;
  onSelectTask: (selection: CommunicationSelection | null) => void;
  onRefresh: () => void;
  initialView?: CommunicationViewId;
}

export function CommunicationWorkspace({
  eventSet,
  sourceLabel,
  sourceStatus,
  errorCode,
  loading,
  taskOptions,
  selectedTask,
  onSelectTask,
  onRefresh,
  initialView = 'avatar-timeline',
}: CommunicationWorkspaceProps) {
  const [activeView, setActiveView] = useState<CommunicationViewId>(initialView);
  const tabRefs = useRef<Record<CommunicationViewId, HTMLButtonElement | null>>({
    'avatar-timeline': null,
    'causal-lanes': null,
    'evidence-table': null,
  });

  const timelineItems = useMemo(() => selectCommunicationTimeline(eventSet), [eventSet]);
  const lanes = useMemo(() => selectCommunicationCausalLanes(eventSet), [eventSet]);
  const evidenceRows = useMemo(() => selectCommunicationEvidenceTable(eventSet), [eventSet]);

  const hasEvents = eventSet.events.length > 0;
  const hasFreshEvidence = eventSet.events.some((ev) => ev.freshness === 'FRESH' && ev.isLive);
  const selectedKey = hasSelectionIdentity(selectedTask) ? buildOptionKey(selectedTask) : '';
  const hasSelectedOption =
    selectedKey !== '' && taskOptions.some((opt) => opt.optionKey === selectedKey);
  const selectedUnavailable = Boolean(selectedTask && selectedKey !== '' && !hasSelectedOption);
  const isSourceError = sourceStatus === 'ERROR';

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = nextCommunicationView(activeView, event.key);
    if (!next) return;
    event.preventDefault();
    setActiveView(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <section
      id="communication-workspace"
      className="comm-workspace"
      aria-label="通信证据工作区"
    >
      <div className="comm-header">
        <div className="comm-title-block">
          <h2 className="comm-title">通信证据视图</h2>
          <div className="comm-meta-row comm-subtitle">
            <span className={`comm-status-text ${isSourceError ? 'is-exception' : ''}`}>
              {formatSourceConnectivityLabel(sourceStatus, eventSet.offline)}
            </span>
            <span>任务: {formatTaskContextLabel(selectedTask)}</span>
            <span>新鲜度: {formatFreshnessLabel(eventSet.freshness)}</span>
          </div>
        </div>

        <div className="comm-controls">
          <select
            className="comm-select"
            aria-label="选择任务"
            value={selectedKey}
            disabled={taskOptions.length === 0}
            onChange={(e) => {
              const found = taskOptions.find((opt) => opt.optionKey === e.target.value);
              onSelectTask(found ? found.selection : null);
            }}
          >
            {selectedUnavailable && selectedTask && (
              <option value={selectedKey} disabled>
                {formatUnavailableSelectionLabel(selectedTask)}
              </option>
            )}
            {taskOptions.length === 0 ? (
              !selectedUnavailable && <option value="">无可选任务</option>
            ) : (
              taskOptions.map((opt) => (
                <option key={opt.optionKey} value={opt.optionKey}>
                  {opt.label}
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            className="comm-btn"
            onClick={onRefresh}
            disabled={loading}
          >
            {loading ? '刷新中...' : '刷新'}
          </button>
        </div>
      </div>

      <div className="comm-summary-strip" role="status" aria-live="polite">
        <span>记录数: {eventSet.events.length}</span>
        <span>来源: {sourceLabel}</span>
        {eventSet.outOfOrderObserved && <span>观测到乱序事件</span>}
        {eventSet.duplicatesDropped > 0 && <span>已去重: {eventSet.duplicatesDropped}</span>}
      </div>

      <details className="comm-disclosure">
        <summary className="comm-disclosure-summary">技术细节与绑定证据</summary>
        <dl className="comm-disclosure-grid">
          <dt>数据源</dt>
          <dd>{sourceLabel}</dd>
          <dt>绑定状态</dt>
          <dd>{formatBindingStateLabel(eventSet.bindingState)}</dd>
          <dt>去重策略</dt>
          <dd>{eventSet.dedupeState}</dd>
          <dt>快照标识</dt>
          <dd>{eventSet.snapshotId}</dd>
          <dt>观测时间</dt>
          <dd>{eventSet.observedAt || '时间未知'}</dd>
          <dt>失配记录数</dt>
          <dd>{eventSet.mismatchedCount}</dd>
          {eventSet.selectedTaskToken && (
            <>
              <dt>任务令牌</dt>
              <dd>{eventSet.selectedTaskToken}</dd>
            </>
          )}
          {eventSet.selectedRunId && (
            <>
              <dt>运行标识</dt>
              <dd>{eventSet.selectedRunId}</dd>
            </>
          )}
          {errorCode && (
            <>
              <dt>诊断码</dt>
              <dd className={`comm-detail-value ${isSourceError ? 'is-exception' : ''}`}>
                {errorCode}
              </dd>
            </>
          )}
        </dl>
      </details>

      <div className="comm-tablist" role="tablist" aria-label="通信视图切换">
        {COMMUNICATION_VIEWS.map((view) => {
          const isSelected = activeView === view.id;
          return (
            <button
              key={view.id}
              ref={(el) => {
                tabRefs.current[view.id] = el;
              }}
              id={`comm-tab-${view.id}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`comm-panel-${view.id}`}
              tabIndex={isSelected ? 0 : -1}
              className={`comm-tab ${isSelected ? 'is-active' : ''}`}
              onClick={() => setActiveView(view.id)}
              onKeyDown={handleTabKeyDown}
            >
              {view.label}
            </button>
          );
        })}
      </div>

      {!hasFreshEvidence && (
        <p className={`comm-notice ${isSourceError ? 'is-exception' : ''}`} role="status">
          {hasEvents
            ? '暂无可核实通信记录（当前仅保留历史或离线陈旧记录，未标记为实时）。'
            : '暂无可核实通信记录'}
        </p>
      )}

      {activeView === 'avatar-timeline' && (
        <div
          id="comm-panel-avatar-timeline"
          role="tabpanel"
          aria-labelledby="comm-tab-avatar-timeline"
        >
          {timelineItems.length === 0 ? (
            <div className="comm-empty">
              <p className="comm-empty-title">暂无可核实通信记录</p>
              <div className="comm-meta-row comm-empty-detail">
                <span>来源: {sourceLabel}</span>
                <span>新鲜度: {formatFreshnessLabel(eventSet.freshness)}</span>
              </div>
              <button
                type="button"
                className="comm-btn"
                onClick={onRefresh}
                disabled={loading}
              >
                {loading ? '刷新中...' : '刷新通信证据'}
              </button>
            </div>
          ) : (
            <ul className="comm-timeline" aria-label="头像时间线">
              {timelineItems.map((item) => {
                const isFailure = item.state === 'FAILURE' || item.failure;
                return (
                  <li
                    key={item.eventKey}
                    className={`comm-timeline-item ${isFailure ? 'is-exception' : ''}`}
                    data-event-key={item.eventKey}
                  >
                    <div className="comm-timeline-body">
                      <div className="comm-timeline-head">
                        <span className={`comm-timeline-state ${isFailure ? 'is-exception' : ''}`}>
                          {formatCommunicationStateLabel(item.state)}
                        </span>
                        <span className="comm-time" title={item.at ?? undefined}>
                          {formatTimestamp(item.at)}
                        </span>
                      </div>
                      <div className="comm-endpoint-line">
                        <span>发送方: 未知发送方</span>
                        <span>接收方: 未知接收方</span>
                        {item.target && (
                          <span>请求目标: {item.target.id}（非接收方证明）</span>
                        )}
                      </div>
                      <div className="comm-detail-line">
                        <span className={isFailure ? 'comm-detail-value is-exception' : undefined}>
                          发送: {formatSendStatusLabel(item.sendStatus)}
                        </span>
                        <span>接收: {formatReceiptLabel(item.received)}</span>
                        <span>处理: {formatProcessedLabel(item.processed)}</span>
                        <span>新鲜度: {formatFreshnessLabel(item.freshness)}</span>
                      </div>
                      <details className="comm-event-details">
                        <summary className="comm-event-summary">查看证据详情</summary>
                        <dl className="comm-disclosure-grid">
                          <dt>原始时间</dt>
                          <dd>{item.at ?? '时间未知'}</dd>
                          <dt>来源</dt>
                          <dd>{formatCommSourceLabel(item.source)}</dd>
                          <dt>事件类型</dt>
                          <dd>{item.eventType ?? '未知类型'}</dd>
                          <dt>稳定引用</dt>
                          <dd>{item.idStable && item.reference ? item.reference : '无稳定引用'}</dd>
                          {item.target?.source && (
                            <>
                              <dt>目标来源</dt>
                              <dd>{item.target.source}</dd>
                            </>
                          )}
                          {item.receiverStage && (
                            <>
                              <dt>接收阶段</dt>
                              <dd>{item.receiverStage}</dd>
                            </>
                          )}
                          {item.executor && (
                            <>
                              <dt>执行器</dt>
                              <dd>{item.executor}</dd>
                            </>
                          )}
                        </dl>
                      </details>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {activeView === 'causal-lanes' && (
        <div
          id="comm-panel-causal-lanes"
          role="tabpanel"
          aria-labelledby="comm-tab-causal-lanes"
        >
          {lanes.length === 0 ? (
            <div className="comm-empty">
              <p className="comm-empty-title">暂无可核实通信记录</p>
              <div className="comm-meta-row comm-empty-detail">
                <span>来源: {sourceLabel}</span>
                <span>新鲜度: {formatFreshnessLabel(eventSet.freshness)}</span>
              </div>
              <button
                type="button"
                className="comm-btn"
                onClick={onRefresh}
                disabled={loading}
              >
                {loading ? '刷新中...' : '刷新通信证据'}
              </button>
            </div>
          ) : (
            <div className="comm-lanes" aria-label="角色与因果泳道">
              {lanes.map((lane) => (
                <div key={lane.laneId} className="comm-lane" data-lane-id={lane.laneId}>
                  <div className="comm-lane-header">
                    <span className="comm-lane-title">未知端点泳道（未知接收方）</span>
                    <span className="comm-lane-note">因果边未知（无已证实连线）</span>
                  </div>
                  <div className="comm-lane-events">
                    {lane.events.map((ev) => {
                      const isFailure = ev.state === 'FAILURE' || ev.failure;
                      return (
                        <div
                          key={ev.eventKey}
                          className={`comm-lane-card ${isFailure ? 'is-exception' : ''}`}
                          data-event-key={ev.eventKey}
                        >
                          <div className="comm-timeline-head">
                            <span className={`comm-lane-state ${isFailure ? 'is-exception' : ''}`}>
                              {formatCommunicationStateLabel(ev.state)}
                            </span>
                            <span className="comm-time" title={ev.at ?? undefined}>
                              {formatTimestamp(ev.at)}
                            </span>
                          </div>
                          <div className="comm-card-meta">
                            <span>发送: {formatSendStatusLabel(ev.sendStatus)}</span>
                            <span>接收: {formatReceiptLabel(ev.received)}</span>
                            <span>处理: {formatProcessedLabel(ev.processed)}</span>
                          </div>
                          <div className="comm-card-meta">
                            <span>发送方: 未知发送方</span>
                            <span>接收方: 未知接收方</span>
                            {ev.target && <span>请求目标: {ev.target.id}（非接收方证明）</span>}
                          </div>
                          <details className="comm-event-details">
                            <summary className="comm-event-summary">查看证据详情</summary>
                            <dl className="comm-disclosure-grid">
                              <dt>原始时间</dt>
                              <dd>{ev.at ?? '时间未知'}</dd>
                              <dt>来源</dt>
                              <dd>{formatCommSourceLabel(ev.source)}</dd>
                              <dt>事件类型</dt>
                              <dd>{ev.eventType ?? '未知类型'}</dd>
                              <dt>绑定状态</dt>
                              <dd>{formatBindingStateLabel(ev.bindingState)}</dd>
                              <dt>稳定引用</dt>
                              <dd>{ev.idStable && ev.reference ? ev.reference : '无稳定引用'}</dd>
                            </dl>
                          </details>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeView === 'evidence-table' && (
        <div
          id="comm-panel-evidence-table"
          role="tabpanel"
          aria-labelledby="comm-tab-evidence-table"
        >
          {evidenceRows.length === 0 ? (
            <div className="comm-empty">
              <p className="comm-empty-title">暂无可核实通信记录</p>
              <div className="comm-meta-row comm-empty-detail">
                <span>来源: {sourceLabel}</span>
                <span>新鲜度: {formatFreshnessLabel(eventSet.freshness)}</span>
              </div>
              <button
                type="button"
                className="comm-btn"
                onClick={onRefresh}
                disabled={loading}
              >
                {loading ? '刷新中...' : '刷新通信证据'}
              </button>
            </div>
          ) : (
            <div className="comm-table-wrap" tabIndex={0} aria-label="关联证据表滚动区域">
              <table className="comm-table">
                <thead>
                  <tr>
                    <th scope="col">时间</th>
                    <th scope="col">状态</th>
                    <th scope="col">发送</th>
                    <th scope="col">投递</th>
                    <th scope="col">接收</th>
                    <th scope="col">处理</th>
                    <th scope="col">新鲜度</th>
                    <th scope="col">来源</th>
                    <th scope="col">事件类型</th>
                    <th scope="col">引用</th>
                    <th scope="col">绑定</th>
                    <th scope="col">请求目标（非接收方）</th>
                  </tr>
                </thead>
                <tbody>
                  {evidenceRows.map((row) => {
                    const isFailure = row.state === 'FAILURE' || row.failure;
                    return (
                      <tr
                        key={row.eventKey}
                        className={isFailure ? 'is-exception' : undefined}
                        data-event-key={row.eventKey}
                      >
                        <td title={row.at ?? undefined}>{formatTimestamp(row.at)}</td>
                        <td className={isFailure ? 'comm-detail-value is-exception' : undefined}>
                          {formatCommunicationStateLabel(row.state)}
                        </td>
                        <td>{row.sendState === 'UNKNOWN' ? '未知' : row.sendState}</td>
                        <td>{row.deliveryState === 'UNKNOWN' ? '未知' : row.deliveryState}</td>
                        <td>{formatReceiptLabel(row.recipientReceived)}</td>
                        <td>{formatProcessedLabel(row.recipientProcessed)}</td>
                        <td>{formatFreshnessLabel(row.freshness)}</td>
                        <td>{row.source === 'UNKNOWN' ? '未知来源' : row.source}</td>
                        <td>{row.eventType === 'UNKNOWN' ? '未知类型' : row.eventType}</td>
                        <td>{row.idStable && row.reference ? row.reference : '无稳定引用'}</td>
                        <td>{formatBindingStateLabel(row.bindingState)}</td>
                        <td>{row.targetThreadId ? `目标: ${row.targetThreadId}` : '无'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
