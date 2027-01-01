import { useMemo } from 'react';
import { selectCompactEdgeRail, type CommunicationEventSet } from '../communication-live';
import type { CommunicationSourceStatus } from '../communication-source';
import {
  formatCommSourceLabel,
  formatCommunicationStateLabel,
  formatFreshnessLabel,
  formatSourceConnectivityLabel,
  formatTimestamp,
} from './CommunicationWorkspace';
import './communication.css';

const RAIL_RECENT_LIMIT = 4;

export interface CommunicationEdgeRailProps {
  eventSet: CommunicationEventSet;
  sourceStatus: CommunicationSourceStatus;
  sourceLabel?: string;
  loading: boolean;
  onRefresh: () => void;
  onOpenWorkspace?: () => void;
}

function defaultSourceLabel(status: CommunicationSourceStatus, offline: boolean): string {
  if (status === 'ERROR') return '本地只读源读取异常';
  if (offline || status === 'OFFLINE') return '本地只读源未连接';
  return '本地只读源（非实时通信证明）';
}

export function CommunicationEdgeRail({
  eventSet,
  sourceStatus,
  sourceLabel,
  loading,
  onRefresh,
  onOpenWorkspace,
}: CommunicationEdgeRailProps) {
  const rail = useMemo(() => selectCompactEdgeRail(eventSet), [eventSet]);
  const isSourceError = sourceStatus === 'ERROR';
  const effectiveSource = sourceLabel ?? defaultSourceLabel(sourceStatus, rail.offline);

  const recentEvents = useMemo(() => {
    if (eventSet.events.length === 0) return [];
    const timed = eventSet.events.filter((ev) => ev.timeKnown);
    const untimed = eventSet.events.filter((ev) => !ev.timeKnown);
    return [...timed.reverse(), ...untimed].slice(0, RAIL_RECENT_LIMIT);
  }, [eventSet.events]);

  const sharedSourceLabel = useMemo(() => {
    if (recentEvents.length === 0) return null;
    const labels = new Set(recentEvents.map((ev) => formatCommSourceLabel(ev.source)));
    return labels.size === 1 ? Array.from(labels)[0] : null;
  }, [recentEvents]);

  return (
    <aside className="comm-rail" aria-label="通信边缘概览" tabIndex={0}>
      <div className="comm-rail-header">
        <h3 className="comm-rail-title">通信边栏</h3>
        <span className={`comm-rail-connectivity ${isSourceError ? 'is-exception' : ''}`}>
          {formatSourceConnectivityLabel(sourceStatus, rail.offline)}
        </span>
      </div>

      <div className="comm-meta-row comm-rail-status">
        <span>新鲜度: {formatFreshnessLabel(rail.freshness)}</span>
        <span>端点: {rail.hasUnknownEndpoint ? '未知发送方 / 未知接收方' : '无'}</span>
        <span>因果边: 未知</span>
        {sharedSourceLabel && <span>来源: {sharedSourceLabel}</span>}
      </div>

      {recentEvents.length === 0 ? (
        <div className="comm-rail-empty">
          <p className="comm-empty-detail">暂无可核实通信记录</p>
          <p className="comm-empty-detail">来源: {effectiveSource}</p>
        </div>
      ) : (
        <>
          <ul className="comm-rail-list" aria-label="最近通信证据">
            {recentEvents.map((ev) => {
              const isFailure = ev.state === 'FAILURE' || ev.failure;
              return (
                <li
                  key={ev.eventKey}
                  className={`comm-rail-item ${isFailure ? 'is-exception' : ''}`}
                  data-event-key={ev.eventKey}
                >
                  <div className="comm-rail-item-top">
                    <span className={`comm-rail-item-state ${isFailure ? 'is-exception' : ''}`}>
                      {formatCommunicationStateLabel(ev.state)}
                    </span>
                    <span className="comm-time" title={ev.at ?? undefined}>
                      {formatTimestamp(ev.at)}
                    </span>
                  </div>
                  {!sharedSourceLabel && (
                    <div className="comm-rail-item-meta">
                      <span>来源: {formatCommSourceLabel(ev.source)}</span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {eventSet.events.length > RAIL_RECENT_LIMIT && (
            <p className="comm-rail-truncation">
              最近 {recentEvents.length} / 共 {eventSet.events.length} 条
            </p>
          )}
        </>
      )}

      <div className="comm-rail-foot">
        <button
          type="button"
          className="comm-btn"
          onClick={onRefresh}
          disabled={loading}
        >
          {loading ? '刷新中...' : '刷新'}
        </button>
        {onOpenWorkspace && (
          <button
            type="button"
            className="comm-btn"
            onClick={onOpenWorkspace}
          >
            打开通信工作区
          </button>
        )}
      </div>
    </aside>
  );
}
