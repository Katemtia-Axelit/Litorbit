import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildCommunicationEventSet } from '../communication-live';
import {
  createInitialOfflineResult,
  projectMalWidgetState,
} from '../communication-source';
import { CommunicationEdgeRail } from '../components/CommunicationEdgeRail';
import {
  CommunicationWorkspace,
  formatTimestamp,
  nextCommunicationView,
} from '../components/CommunicationWorkspace';
import { Folder } from '../components/Folder';
import { Scene } from '../components/Scene';
import { Widget } from '../components/Widget';
import { MAL_SCHEMA_VERSION, emptyMalSnapshot, projectMalSnapshot } from '../mal-live';

const NOW = Date.parse('2027-01-02T02:30:00.000Z');
const TOKEN = 'TEST_VIEW_TOK_0001';
const TASK = 'TEST-VIEW-TASK-0001';

function ago(seconds: number): string {
  return new Date(NOW - seconds * 1000).toISOString();
}

function makeRichSnapshot() {
  return {
    schema_version: MAL_SCHEMA_VERSION,
    snapshot_id: 'snap-view-test-0001',
    consistency: 'BEST_EFFORT',
    source_version: null,
    observed_at: new Date(NOW).toISOString(),
    runtime: { root_label: 'SYNTHETIC', commit: null, data_root_source: 'SYNTHETIC_INJECTED' },
    connectivity: 'ONLINE',
    pause_state: 'UNKNOWN',
    freshness: 'FRESH',
    execution_evidence: 'UNKNOWN',
    counts: {
      queue: 1,
      events: 5,
      runSummaries: 0,
      taskLogs: 0,
      slots: 0,
      rows: 1,
      truncated: false,
    },
    source_projections: { events: 'OBSERVED' },
    rows: [
      {
        key: `B:${TOKEN}|${TASK}`,
        task_token: TOKEN,
        task_id: TASK,
        run_id: 'run-view-01',
        freshness: 'FRESH',
        communication_events: [
          {
            at: ago(50),
            freshness: 'FRESH',
            task_token: TOKEN,
            task_id: TASK,
            run_id: 'run-view-01',
            source: 'dispatcher',
            event_type: 'CONTROL_DISPATCH',
            reference: 'evt-view-send-0001',
            id_stable: true,
            target_thread_id: 'thread-requested-01',
            target_thread_source: 'dispatch-target',
            send_state: 'SENT',
            delivery_state: 'PENDING',
            recipient_received: null,
            recipient_processed: null,
          },
          {
            at: ago(40),
            freshness: 'FRESH',
            task_token: TOKEN,
            task_id: TASK,
            run_id: 'run-view-01',
            source: 'dispatcher',
            event_type: 'CONTROL_DISPATCH',
            reference: 'evt-view-recv-0002',
            id_stable: true,
            send_state: 'SENT',
            delivery_state: 'DELIVERED',
            recipient_received: true,
            recipient_processed: false,
          },
          {
            at: ago(30),
            freshness: 'FRESH',
            task_token: TOKEN,
            task_id: TASK,
            run_id: 'run-view-01',
            source: 'dispatcher',
            event_type: 'CONTROL_DISPATCH',
            reference: 'evt-view-proc-0003',
            id_stable: true,
            send_state: 'SENT',
            delivery_state: 'DELIVERED',
            recipient_received: true,
            recipient_processed: true,
          },
          {
            at: ago(20),
            freshness: 'FRESH',
            task_token: TOKEN,
            task_id: TASK,
            run_id: 'run-view-01',
            source: 'dispatcher',
            event_type: 'CONTROL_DISPATCH',
            reference: 'evt-view-fail-0004',
            id_stable: true,
            send_state: 'FAILED',
            delivery_state: 'REFUSED',
            recipient_received: false,
            recipient_received_explicit: true,
            recipient_processed: false,
            recipient_processed_explicit: true,
          },
          {
            at: ago(10),
            freshness: 'FRESH',
            task_token: TOKEN,
            task_id: TASK,
            run_id: 'run-view-01',
            source: 'dispatcher',
            event_type: 'CONTROL_DISPATCH',
            reference: 'evt-view-notsent-0005',
            id_stable: true,
            send_state: 'NOT_SUBMITTED',
            delivery_state: null,
            recipient_received: null,
            recipient_processed: null,
          },
        ],
      },
    ],
    limits: {
      maxRows: 25,
      maxSourceRefs: 6,
      maxHistory: 6,
      maxCommunicationEvents: 12,
      maxWarnings: 8,
      maxText: 96,
      freshnessMs: 120000,
      atomicity: 'BEST_EFFORT_NO_CROSS_FILE_TRANSACTION',
    },
    warnings: [],
  };
}

describe('communication workspace and compact edge rail', () => {
  it('supports keyboard tab switching across the three views', () => {
    expect(nextCommunicationView('avatar-timeline', 'ArrowRight')).toBe('causal-lanes');
    expect(nextCommunicationView('causal-lanes', 'ArrowRight')).toBe('evidence-table');
    expect(nextCommunicationView('evidence-table', 'ArrowRight')).toBe('avatar-timeline');
    expect(nextCommunicationView('avatar-timeline', 'ArrowLeft')).toBe('evidence-table');
    expect(nextCommunicationView('evidence-table', 'Home')).toBe('avatar-timeline');
    expect(nextCommunicationView('avatar-timeline', 'End')).toBe('evidence-table');
    expect(nextCommunicationView('avatar-timeline', 'Enter')).toBeNull();
  });

  it('renders empty/offline state honestly without internal codes, live labels, or fake accents', () => {
    const offlineSet = buildCommunicationEventSet(
      emptyMalSnapshot('NATIVE_TRANSPORT_UNAVAILABLE', NOW),
      null,
      NOW,
    );
    const workspaceHtml = renderToStaticMarkup(
      <CommunicationWorkspace
        eventSet={offlineSet}
        sourceLabel="浏览器预览（无本地只读通道）"
        sourceStatus="OFFLINE"
        errorCode="NATIVE_TRANSPORT_UNAVAILABLE"
        loading={false}
        taskOptions={[]}
        selectedTask={null}
        onSelectTask={() => undefined}
        onRefresh={() => undefined}
      />,
    );
    const railHtml = renderToStaticMarkup(
      <CommunicationEdgeRail
        eventSet={offlineSet}
        sourceStatus="OFFLINE"
        sourceLabel="浏览器预览（无本地只读通道）"
        loading={false}
        onRefresh={() => undefined}
        onOpenWorkspace={() => undefined}
      />,
    );

    expect(workspaceHtml).toContain('暂无可核实通信记录');
    expect(workspaceHtml).toContain('数据源离线');
    expect(workspaceHtml).toContain('刷新');
    expect(workspaceHtml).not.toContain('is-exception');
    expect(workspaceHtml).not.toContain('M06');
    expect(workspaceHtml).not.toContain('M07');
    expect(workspaceHtml).not.toContain('\u00b7');
    expect(workspaceHtml).not.toContain(' | ');

    expect(railHtml).toContain('暂无可核实通信记录');
    expect(railHtml).toContain('数据源离线');
    expect(railHtml).toContain('浏览器预览（无本地只读通道）');
    expect(railHtml).toContain('打开通信工作区');
    expect(railHtml).not.toContain('is-exception');
    expect(railHtml).not.toContain('comm-rail-counts');
    expect(railHtml).not.toContain('M06');
    expect(railHtml).not.toContain('M07');
    expect(railHtml).not.toContain('\u00b7');
    expect(railHtml).not.toContain(' | ');
  });

  it('renders identical shared event set across all three views and bounded recent rail with explicit failure accent only', () => {
    const eventSet = buildCommunicationEventSet(
      makeRichSnapshot(),
      { task_token: TOKEN, task_id: TASK, run_id: 'run-view-01' },
      NOW,
    );
    const options = [
      {
        optionKey: `${TOKEN}|${TASK}|run-view-01`,
        label: `${TASK} (run-view-01)`,
        selection: { task_token: TOKEN, task_id: TASK, run_id: 'run-view-01' },
        freshness: 'FRESH' as const,
      },
    ];

    const timelineHtml = renderToStaticMarkup(
      <CommunicationWorkspace
        eventSet={eventSet}
        sourceLabel="本地只读桥接 (SYNTHETIC)"
        sourceStatus="ONLINE"
        errorCode={null}
        loading={false}
        taskOptions={options}
        selectedTask={options[0].selection}
        onSelectTask={() => undefined}
        onRefresh={() => undefined}
        initialView="avatar-timeline"
      />,
    );
    const lanesHtml = renderToStaticMarkup(
      <CommunicationWorkspace
        eventSet={eventSet}
        sourceLabel="本地只读桥接 (SYNTHETIC)"
        sourceStatus="ONLINE"
        errorCode={null}
        loading={false}
        taskOptions={options}
        selectedTask={options[0].selection}
        onSelectTask={() => undefined}
        onRefresh={() => undefined}
        initialView="causal-lanes"
      />,
    );
    const tableHtml = renderToStaticMarkup(
      <CommunicationWorkspace
        eventSet={eventSet}
        sourceLabel="本地只读桥接 (SYNTHETIC)"
        sourceStatus="ONLINE"
        errorCode={null}
        loading={false}
        taskOptions={options}
        selectedTask={options[0].selection}
        onSelectTask={() => undefined}
        onRefresh={() => undefined}
        initialView="evidence-table"
      />,
    );
    const railHtml = renderToStaticMarkup(
      <CommunicationEdgeRail
        eventSet={eventSet}
        sourceStatus="ONLINE"
        loading={false}
        onRefresh={() => undefined}
        onOpenWorkspace={() => undefined}
      />,
    );

    for (const ev of eventSet.events) {
      expect(timelineHtml).toContain(`data-event-key="${ev.eventKey}"`);
      expect(lanesHtml).toContain(`data-event-key="${ev.eventKey}"`);
      expect(tableHtml).toContain(`data-event-key="${ev.eventKey}"`);
    }

    // Accessible tab attributes
    expect(timelineHtml).toContain('role="tab"');
    expect(timelineHtml).toContain('aria-selected="true"');
    expect(timelineHtml).toContain('tabindex="0"');
    expect(timelineHtml).toContain('tabindex="-1"');

    // Timeline labels and source localization
    expect(timelineHtml).toContain('数据源已连接');
    expect(timelineHtml).not.toContain('>在线<');
    expect(timelineHtml).toContain('未知发送方');
    expect(timelineHtml).toContain('未知接收方');
    expect(timelineHtml).toContain('非接收方证明');
    expect(timelineHtml).toContain('已记录发送');
    expect(timelineHtml).toContain('已接收（处理未知）');
    expect(timelineHtml).toContain('已处理');
    expect(timelineHtml).toContain('失败');
    expect(timelineHtml).toContain('未知');
    expect(timelineHtml).toContain('调度器');

    // Lanes preserve unknown causal state with no arrows
    expect(lanesHtml).toContain('未知端点泳道');
    expect(lanesHtml).toContain('因果边未知');
    expect(lanesHtml).not.toContain('-&gt;');
    expect(lanesHtml).not.toContain('->');

    // Evidence table preserves real data fields
    expect(tableHtml).toContain('NOT_SUBMITTED');
    expect(tableHtml).toContain('dispatcher');
    expect(tableHtml).toContain('CONTROL_DISPATCH');
    expect(tableHtml).toContain('请求目标（非接收方）');

    // Compact rail shows bounded recent evidence list (4 of 5), not 7 counters, and deduplicates shared metadata
    expect(railHtml).toContain('数据源已连接');
    expect(railHtml).not.toContain('>在线<');
    expect(railHtml).not.toContain('comm-rail-counts');
    expect(railHtml).toContain('最近 4 / 共 5 条');
    expect(railHtml).toContain('来源: 调度器');
    expect(railHtml.match(/来源: 调度器/g)).toHaveLength(1);
    expect(railHtml).toContain('未知发送方 / 未知接收方');
    expect(railHtml.match(/未知发送方 \/ 未知接收方/g)).toHaveLength(1);
    expect(railHtml).toContain('打开通信工作区');
    // Most recent 4 include fail + notsent + proc + recv, excluding oldest send-0001
    expect(railHtml).toContain('data-event-key="ref:evt-view-notsent-0005"');
    expect(railHtml).toContain('data-event-key="ref:evt-view-fail-0004"');
    expect(railHtml).not.toContain('data-event-key="ref:evt-view-send-0001"');

    // Failure gets local exception accent; unknown/non-failure does not
    expect(railHtml).toMatch(/class="comm-rail-item is-exception"[^>]*data-event-key="ref:evt-view-fail-0004"/);
    expect(railHtml).toMatch(/class="comm-rail-item "[^>]*data-event-key="ref:evt-view-notsent-0005"/);
    expect(timelineHtml).toMatch(/class="comm-timeline-item is-exception"[^>]*data-event-key="ref:evt-view-fail-0004"/);
    expect(timelineHtml).toMatch(/class="comm-timeline-item "[^>]*data-event-key="ref:evt-view-notsent-0005"/);

    // No internal codes or artificial separators in visible UI
    for (const html of [timelineHtml, lanesHtml, tableHtml, railHtml]) {
      expect(html).not.toContain('M06');
      expect(html).not.toContain('M07');
      expect(html).not.toContain('\u00b7');
      expect(html).not.toContain(' | ');
      expect(html).not.toContain('-&gt;');
      expect(html).not.toContain('->');
    }
  });

  it('renders MAL status widget from read-only snapshot without synthetic fixtures or treating ONLINE as OK', () => {
    const malItem = {
      id: 'widget-mal',
      kind: 'widget' as const,
      label: 'MAL Status',
      size: '2x1' as const,
      ownerId: 'scene-1' as const,
      slot: 0,
      widgetKey: 'mal-status',
    };

    const offlineHtml = renderToStaticMarkup(
      <Widget
        item={malItem}
        malState={projectMalWidgetState(createInitialOfflineResult(NOW))}
        isDragging={false}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(offlineHtml).toContain('未知');
    expect(offlineHtml).toContain('未连接');
    expect(offlineHtml).toContain('暂无可核实的只读记录。');
    expect(offlineHtml).not.toContain('UNKNOWN');
    expect(offlineHtml).not.toContain('DISCONNECTED');
    expect(offlineHtml).not.toContain('seq=');
    expect(offlineHtml).not.toContain('dropped=');
    expect(offlineHtml).not.toContain('WIDGET');
    expect(offlineHtml).not.toContain('pill-ok');
    expect(offlineHtml).not.toContain('Synthetic Reading Queue');
    expect(offlineHtml).not.toContain('ep 3 / 12');

    const onlineUnknownHtml = renderToStaticMarkup(
      <Widget
        item={malItem}
        malState={projectMalWidgetState({
          snapshot: projectMalSnapshot(makeRichSnapshot(), NOW),
          status: 'ONLINE',
          sourceLabel: '本地只读桥接',
          errorCode: null,
          observedAt: new Date(NOW).toISOString(),
        })}
        isDragging={false}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(onlineUnknownHtml).toContain('未知');
    expect(onlineUnknownHtml).toContain('数据源已连接');
    expect(onlineUnknownHtml).toContain('近期，证据未知');
    expect(onlineUnknownHtml).toContain(TASK);
    expect(onlineUnknownHtml).not.toContain('evidence=UNKNOWN');
    expect(onlineUnknownHtml).not.toContain('UNKNOWN');
    expect(onlineUnknownHtml).not.toContain('CONNECTED');
    expect(onlineUnknownHtml).not.toContain('seq=');
    expect(onlineUnknownHtml).not.toContain('dropped=');
    expect(onlineUnknownHtml).not.toContain('pill-ok');
    expect(onlineUnknownHtml).not.toContain('\u00b7');

    const engOfflineHtml = renderToStaticMarkup(
      <Widget
        item={malItem}
        malState={projectMalWidgetState(createInitialOfflineResult(NOW))}
        isDragging={false}
        showSlotMeta={true}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(engOfflineHtml).toContain('WIDGET');
    expect(engOfflineHtml).toContain('UNKNOWN');
    expect(engOfflineHtml).toContain('DISCONNECTED');
    expect(engOfflineHtml).toContain('No verified read-only MAL records.');
    expect(engOfflineHtml).toContain('seq=');
    expect(engOfflineHtml).toContain('dropped=');

    const engOnlineUnknownHtml = renderToStaticMarkup(
      <Widget
        item={malItem}
        malState={projectMalWidgetState({
          snapshot: projectMalSnapshot(makeRichSnapshot(), NOW),
          status: 'ONLINE',
          sourceLabel: '本地只读桥接',
          errorCode: null,
          observedAt: new Date(NOW).toISOString(),
        })}
        isDragging={false}
        showSlotMeta={true}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(engOnlineUnknownHtml).toContain('UNKNOWN');
    expect(engOnlineUnknownHtml).toContain('CONNECTED');
    expect(engOnlineUnknownHtml).toContain(TASK);
    expect(engOnlineUnknownHtml).toContain('evidence=UNKNOWN');
    expect(engOnlineUnknownHtml).not.toContain('pill-ok');
  });

  it('keeps edge rail keyboard accessible in static normal flow so it never overlaps adjacent controls', () => {
    const offlineSet = buildCommunicationEventSet(
      emptyMalSnapshot('NATIVE_TRANSPORT_UNAVAILABLE', NOW),
      null,
      NOW,
    );
    const railHtml = renderToStaticMarkup(
      <CommunicationEdgeRail
        eventSet={offlineSet}
        sourceStatus="OFFLINE"
        loading={false}
        onRefresh={() => undefined}
        onOpenWorkspace={() => undefined}
      />,
    );
    expect(railHtml).toContain('tabindex="0"');

    const css = readFileSync(
      new URL('../components/communication.css', import.meta.url),
      'utf8',
    );
    expect(css).toContain('position: static;');
    expect(css).not.toContain('position: sticky;');
    expect(css).toContain('.comm-rail:focus-visible');
  });

  it('shows per-row source labels in the edge rail when recent events come from different sources', () => {
    const baseSnapshot = makeRichSnapshot();
    const mixedSnapshot = {
      ...baseSnapshot,
      rows: [
        {
          ...baseSnapshot.rows[0],
          communication_events: [
            baseSnapshot.rows[0].communication_events[0],
            {
              ...baseSnapshot.rows[0].communication_events[1],
              source: 'queue',
            },
          ],
        },
      ],
    };
    const eventSet = buildCommunicationEventSet(
      mixedSnapshot,
      { task_token: TOKEN, task_id: TASK, run_id: 'run-view-01' },
      NOW,
    );
    const railHtml = renderToStaticMarkup(
      <CommunicationEdgeRail
        eventSet={eventSet}
        sourceStatus="ONLINE"
        loading={false}
        onRefresh={() => undefined}
      />,
    );
    expect(railHtml).toContain('来源: 调度器');
    expect(railHtml).toContain('来源: 队列');
    expect(railHtml.match(/class="comm-rail-item-meta"/g)).toHaveLength(2);
  });

  it('hides empty slot identifiers in product mode while keeping drop targets intact', () => {
    const malState = projectMalWidgetState(createInitialOfflineResult(NOW));
    const productHtml = renderToStaticMarkup(
      <Scene
        sceneId="scene-1"
        allItems={[]}
        openFolders={new Set()}
        malState={malState}
        draggingItem={null}
        hoverTarget={null}
        onToggleFolder={() => undefined}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(productHtml).toContain('data-drop-owner="scene-1"');
    expect(productHtml).toContain('data-drop-slot="0"');
    expect(productHtml).not.toContain('wb-empty-slot');
    expect(productHtml).not.toContain('r1c1 (#0)');

    const engHtml = renderToStaticMarkup(
      <Scene
        sceneId="scene-1"
        allItems={[]}
        openFolders={new Set()}
        malState={malState}
        draggingItem={null}
        hoverTarget={null}
        showSlotMeta={true}
        onToggleFolder={() => undefined}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(engHtml).toContain('wb-empty-slot');
    expect(engHtml).toContain('scene-1 r1c1 (#0)');
    expect(engHtml).not.toContain('\u00b7');
  });

  it('formats local timestamps concisely without raw ISO markers and handles missing/invalid times', () => {
    const formatted = formatTimestamp('2027-01-02T02:30:00.000Z');
    expect(formatted).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(formatted).not.toContain('T');
    expect(formatted).not.toContain('Z');
    expect(formatTimestamp(null)).toBe('时间未知');
    expect(formatTimestamp('not-a-date')).toBe('时间未知');
  });

  it('removes question-mark avatars and puts technical/binding codes behind explicit expandable disclosure', () => {
    const eventSet = buildCommunicationEventSet(
      makeRichSnapshot(),
      { task_token: TOKEN, task_id: TASK, run_id: 'run-view-01' },
      NOW,
    );
    const timelineHtml = renderToStaticMarkup(
      <CommunicationWorkspace
        eventSet={eventSet}
        sourceLabel="本地只读桥接 (SYNTHETIC)"
        sourceStatus="ERROR"
        errorCode="READ_TIMEOUT_01"
        loading={false}
        taskOptions={[
          {
            optionKey: `${TOKEN}|${TASK}|run-view-01`,
            label: `${TASK} (run-view-01)`,
            selection: { task_token: TOKEN, task_id: TASK, run_id: 'run-view-01' },
            freshness: 'FRESH',
          },
        ]}
        selectedTask={{ task_token: TOKEN, task_id: TASK, run_id: 'run-view-01' }}
        onSelectTask={() => undefined}
        onRefresh={() => undefined}
        initialView="avatar-timeline"
      />,
    );

    expect(timelineHtml).not.toContain('comm-avatar-unknown');
    expect(timelineHtml).not.toContain('>?<');
    expect(timelineHtml).toContain('<details class="comm-disclosure">');
    expect(timelineHtml).toContain('技术细节与绑定证据');
    expect(timelineHtml).toContain('<details class="comm-event-details">');
    expect(timelineHtml).toContain('查看证据详情');
    expect(timelineHtml).toContain('数据源读取异常');
    expect(timelineHtml).toContain('is-exception');
    expect(timelineHtml).toContain('READ_TIMEOUT_01');
  });

  it('distinguishes stale retained records from empty/offline without applying exception accent', () => {
    const staleSnapshot = {
      ...makeRichSnapshot(),
      observed_at: ago(600),
      rows: [
        {
          ...makeRichSnapshot().rows[0],
          freshness: 'STALE',
          communication_events: [
            {
              ...makeRichSnapshot().rows[0].communication_events[0],
              at: ago(600),
              freshness: 'STALE',
            },
          ],
        },
      ],
    };
    const staleSet = buildCommunicationEventSet(
      staleSnapshot,
      { task_token: TOKEN, task_id: TASK, run_id: 'run-view-01' },
      NOW,
    );
    const html = renderToStaticMarkup(
      <CommunicationWorkspace
        eventSet={staleSet}
        sourceLabel="本地只读桥接 (SYNTHETIC)"
        sourceStatus="ONLINE"
        errorCode={null}
        loading={false}
        taskOptions={[]}
        selectedTask={{ task_token: TOKEN, task_id: TASK, run_id: 'run-view-01' }}
        onSelectTask={() => undefined}
        onRefresh={() => undefined}
      />,
    );

    expect(html).toContain('暂无可核实通信记录（当前仅保留历史或离线陈旧记录，未标记为实时）。');
    expect(html).toContain('陈旧');
    expect(html).toContain('当前不可用');
    expect(html).not.toContain('is-exception');
  });

  it('keeps engineering diagnostics, launcher, and debug controls behind explicit engineering mode in App.tsx', () => {
    const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    expect(appSource).toContain('工程模式');
    expect(appSource).toContain('退出工程模式');
    expect(appSource).toContain('data-engineering-mode={engineeringMode ? \'on\' : \'off\'}');
    expect(appSource).toContain('showSlotMeta={engineeringMode}');
    expect(appSource).toContain('工程诊断与热键设置');
    expect(appSource).toContain('工程调试');
    expect(appSource).not.toContain('invalid target · Esc to cancel');
    expect(appSource).toContain('<details className="wb-panel wb-engineering-disclosure">');
  });

  it('hides raw Widget badges, size codes, and command diagnostics in default mode and shows them in engineering mode', () => {
    const malState = projectMalWidgetState(createInitialOfflineResult(NOW));
    const commandWidget = {
      id: 'widget-gacha',
      kind: 'widget' as const,
      label: '我的抽卡记录',
      size: '2x1' as const,
      ownerId: 'scene-1' as const,
      slot: 2,
      widgetKey: 'gacha-entry',
      commandName: 'OPEN_GACHA_ENTRY' as const,
    };
    const offlineWidget = {
      id: 'widget-legacy',
      kind: 'widget' as const,
      label: '自定义离线项',
      size: '1x1' as const,
      ownerId: 'scene-1' as const,
      slot: 3,
      widgetKey: 'unrecognized-widget-v0',
      offline: true,
    };

    const cmdDefault = renderToStaticMarkup(
      <Widget
        item={commandWidget}
        malState={malState}
        isDragging={false}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(cmdDefault).toContain('我的抽卡记录');
    expect(cmdDefault).toContain('调整尺寸');
    expect(cmdDefault).toContain('aria-label="调整尺寸（当前 2x1）"');
    expect(cmdDefault).toContain('缩小');
    expect(cmdDefault).toContain('抽卡入口');
    expect(cmdDefault).not.toContain('>WIDGET<');
    expect(cmdDefault).not.toContain('>2x1<');
    expect(cmdDefault).not.toContain('>1x1<');
    expect(cmdDefault).not.toContain('OPEN_GACHA_ENTRY');
    expect(cmdDefault).not.toContain('Trigger ');

    const cmdEng = renderToStaticMarkup(
      <Widget
        item={commandWidget}
        malState={malState}
        isDragging={false}
        showSlotMeta={true}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(cmdEng).toContain('>WIDGET<');
    expect(cmdEng).toContain('>2x1<');
    expect(cmdEng).toContain('>1x1<');
    expect(cmdEng).toContain('Named entry: OPEN_GACHA_ENTRY');
    expect(cmdEng).toContain('Trigger OPEN_GACHA_ENTRY');

    const offlineDefault = renderToStaticMarkup(
      <Widget
        item={offlineWidget}
        malState={malState}
        isDragging={false}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(offlineDefault).toContain('自定义离线项');
    expect(offlineDefault).toContain('>离线<');
    expect(offlineDefault).toContain('离线占位槽');
    expect(offlineDefault).not.toContain('OFFLINE');
    expect(offlineDefault).not.toContain('widgetKey:');
    expect(offlineDefault).not.toContain('unrecognized-widget-v0');
    expect(offlineDefault).not.toContain('Preserved Offline Slot');

    const offlineEng = renderToStaticMarkup(
      <Widget
        item={offlineWidget}
        malState={malState}
        isDragging={false}
        showSlotMeta={true}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(offlineEng).toContain('>OFFLINE<');
    expect(offlineEng).toContain('Preserved Offline Slot');
    expect(offlineEng).toContain('widgetKey: unrecognized-widget-v0');
    expect(offlineEng).toContain('offline: true');
  });

  it('propagates engineering mode from Scene to nested Folder and Widgets and hides folder slot IDs in default mode', () => {
    const malState = projectMalWidgetState(createInitialOfflineResult(NOW));
    const folder = {
      id: 'folder-study',
      kind: 'folder' as const,
      label: '学习文件夹',
      size: '2x2' as const,
      ownerId: 'scene-1' as const,
      slot: 0,
    };
    const timerChild = {
      id: 'widget-timer',
      kind: 'widget' as const,
      label: '专注番茄',
      size: '1x1' as const,
      ownerId: 'folder:folder-study' as const,
      slot: 0,
      widgetKey: 'pomodoro-entry',
      commandName: 'OPEN_POMODORO_ENTRY' as const,
    };
    const allItems = [folder, timerChild];

    const closedEmptyDefault = renderToStaticMarkup(
      <Folder
        folder={folder}
        childrenItems={[]}
        isOpen={false}
        malState={malState}
        draggingItem={null}
        hoverTarget={null}
        onToggleOpen={() => undefined}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(closedEmptyDefault).toContain('>空<');
    expect(closedEmptyDefault).toContain('>展开<');
    expect(closedEmptyDefault).toContain('aria-expanded="false"');
    expect(closedEmptyDefault).toContain('空文件夹 — 展开后可拖入项目');
    expect(closedEmptyDefault).not.toContain('FOLDER (');
    expect(closedEmptyDefault).not.toContain('>Open<');
    expect(closedEmptyDefault).not.toContain('>2x2<');

    const sceneDefault = renderToStaticMarkup(
      <Scene
        sceneId="scene-1"
        allItems={allItems}
        openFolders={new Set(['folder-study'])}
        malState={malState}
        draggingItem={null}
        hoverTarget={null}
        onToggleFolder={() => undefined}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(sceneDefault).toContain('学习文件夹');
    expect(sceneDefault).toContain('专注番茄');
    expect(sceneDefault).toContain('>1 项<');
    expect(sceneDefault).toContain('>收起<');
    expect(sceneDefault).toContain('aria-expanded="true"');
    expect(sceneDefault).toContain('data-drop-owner="folder:folder-study"');
    expect(sceneDefault).toContain('data-drop-slot="1"');
    expect(sceneDefault).toContain('aria-label="开始计时"');
    expect(sceneDefault).toContain('aria-label="重置计时"');
    expect(sceneDefault).not.toContain('wb-empty-slot');
    expect(sceneDefault).not.toContain('r1c2 (#1)');
    expect(sceneDefault).not.toContain('FOLDER (');
    expect(sceneDefault).not.toContain('>WIDGET<');
    expect(sceneDefault).not.toContain('>Close<');
    expect(sceneDefault).not.toContain('>2x2<');
    expect(sceneDefault).not.toContain('>1x1<');

    const sceneEng = renderToStaticMarkup(
      <Scene
        sceneId="scene-1"
        allItems={allItems}
        openFolders={new Set(['folder-study'])}
        malState={malState}
        draggingItem={null}
        hoverTarget={null}
        showSlotMeta={true}
        onToggleFolder={() => undefined}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(sceneEng).toContain('FOLDER (1)');
    expect(sceneEng).toContain('>Close<');
    expect(sceneEng).toContain('>WIDGET<');
    expect(sceneEng).toContain('>2x2<');
    expect(sceneEng).toContain('>1x1<');
    expect(sceneEng).toContain('wb-empty-slot');
    expect(sceneEng).toContain('r1c2 (#1)');
  });

  it('hides Dock empty slot numbers in default mode via App.css while preserving drop targets', () => {
    const css = readFileSync(new URL('../App.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.wb-shell:not\(\.is-engineering-mode\)\s+\.lc-dock-empty-label\s*\{\s*display:\s*none;\s*\}/);
  });

  it('uses neutral styling for unknown and offline states while keeping real errors distinct in App.css', () => {
    const css = readFileSync(new URL('../App.css', import.meta.url), 'utf8');
    const pillUnknownBlock = css.match(/\.pill-unknown\s*\{[^}]*\}/)?.[0] ?? '';
    expect(pillUnknownBlock).toContain('var(--theme-surface)');
    expect(pillUnknownBlock).toContain('var(--theme-text-muted)');
    expect(pillUnknownBlock).not.toContain('var(--theme-accent)');

    const cardOfflineBlock = css.match(/\.wb-card\.is-offline\s*\{[^}]*\}/)?.[0] ?? '';
    expect(cardOfflineBlock).not.toContain('var(--theme-accent)');

    const dockOfflineBlock = css.match(/\.wb-dock-item\.is-offline\s*\{[^}]*\}/)?.[0] ?? '';
    expect(dockOfflineBlock).not.toContain('var(--theme-accent)');

    const bannerErrorBlock = css.match(/\.wb-banner\.banner-error\s*\{[^}]*\}/)?.[0] ?? '';
    expect(bannerErrorBlock).toContain('var(--theme-accent)');
  });

  it('translates generated freshness and evidence codes in default mode while preserving raw engineering output', () => {
    const malItem = {
      id: 'widget-mal',
      kind: 'widget' as const,
      label: 'MAL Status',
      size: '2x1' as const,
      ownerId: 'scene-1' as const,
      slot: 2,
      widgetKey: 'mal-status',
    };
    const verifiedSnapshot = {
      ...makeRichSnapshot(),
      execution_evidence: 'VERIFIED_ACTIVITY',
      rows: [
        {
          ...makeRichSnapshot().rows[0],
          freshness: 'FRESH',
          execution_evidence: 'VERIFIED_ACTIVITY',
          observed_activity: {
            source: 'minute-trace',
            at: ago(10),
            evidence: 'ACTIVE_ACTIVITY_OBSERVED',
            activity_kind: 'CURRENT_EXECUTION',
          },
        },
        {
          ...makeRichSnapshot().rows[0],
          key: 'B:STALE|NO_EVIDENCE',
          task_id: 'TASK-STALE-01',
          freshness: 'STALE',
          execution_evidence: 'NO_RECENT_EVIDENCE',
        },
        {
          ...makeRichSnapshot().rows[0],
          key: 'B:UNK|UNK',
          task_id: 'TASK-UNK-01',
          freshness: 'UNKNOWN',
          execution_evidence: 'UNKNOWN',
        },
      ],
    };
    const verifiedState = projectMalWidgetState({
      snapshot: projectMalSnapshot(verifiedSnapshot, NOW),
      status: 'ONLINE',
      sourceLabel: '本地只读桥接',
      errorCode: null,
      observedAt: new Date(NOW).toISOString(),
    });

    const defaultHtml = renderToStaticMarkup(
      <Widget
        item={malItem}
        malState={verifiedState}
        isDragging={false}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(defaultHtml).toContain('MAL 状态');
    expect(defaultHtml).toContain('近期，已核实活动');
    expect(defaultHtml).toContain('陈旧，暂无近期证据');
    expect(defaultHtml).toContain('时效未知，证据未知');
    expect(defaultHtml).toContain('pill-ok');
    expect(defaultHtml).toContain('TASK-STALE-01');
    expect(defaultHtml).not.toContain('evidence=');
    expect(defaultHtml).not.toContain('VERIFIED_ACTIVITY');
    expect(defaultHtml).not.toContain('NO_RECENT_EVIDENCE');
    expect(defaultHtml).not.toContain('FRESH');
    expect(defaultHtml.replace(/TASK-STALE-01/g, '')).not.toContain('STALE');
    expect(defaultHtml).not.toContain('\u00b7');

    const engHtml = renderToStaticMarkup(
      <Widget
        item={malItem}
        malState={verifiedState}
        isDragging={false}
        showSlotMeta={true}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(engHtml).toContain('MAL Status');
    expect(engHtml).toContain('FRESH evidence=VERIFIED_ACTIVITY');
    expect(engHtml).toContain('STALE evidence=NO_RECENT_EVIDENCE');
    expect(engHtml).toContain('UNKNOWN evidence=UNKNOWN');
  });

  it('localizes only matching built-in folder and widget labels in default mode while preserving custom names and engineering mode', () => {
    const malState = projectMalWidgetState(createInitialOfflineResult(NOW));
    const builtInFolder = {
      id: 'folder-study',
      kind: 'folder' as const,
      label: 'Study Hub',
      size: '2x1' as const,
      ownerId: 'scene-1' as const,
      slot: 0,
    };
    const builtInPomodoro = {
      id: 'widget-pomodoro',
      kind: 'widget' as const,
      label: 'Pomodoro Entry',
      size: '1x1' as const,
      ownerId: 'folder:folder-study' as const,
      slot: 0,
      widgetKey: 'pomodoro-entry',
      commandName: 'OPEN_POMODORO_ENTRY' as const,
    };
    const builtInGacha = {
      id: 'widget-gacha',
      kind: 'widget' as const,
      label: 'Card Entry',
      size: '1x1' as const,
      ownerId: 'scene-2' as const,
      slot: 0,
      widgetKey: 'gacha-entry',
      commandName: 'OPEN_GACHA_ENTRY' as const,
    };
    const renamedBuiltInFolder = {
      ...builtInFolder,
      label: 'My Custom Hub',
    };
    const customIdSameLabel = {
      id: 'widget-custom-pomo',
      kind: 'widget' as const,
      label: 'Pomodoro Entry',
      size: '1x1' as const,
      ownerId: 'scene-2' as const,
      slot: 1,
      widgetKey: 'pomodoro-entry',
      commandName: 'OPEN_POMODORO_ENTRY' as const,
    };

    const closedBuiltInDefault = renderToStaticMarkup(
      <Folder
        folder={builtInFolder}
        childrenItems={[builtInPomodoro]}
        isOpen={false}
        malState={malState}
        draggingItem={null}
        hoverTarget={null}
        onToggleOpen={() => undefined}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(closedBuiltInDefault).toContain('学习中心');
    expect(closedBuiltInDefault).toContain('番茄入口');
    expect(closedBuiltInDefault).not.toContain('Study Hub');
    expect(closedBuiltInDefault).not.toContain('Pomodoro Entry');

    const closedBuiltInEng = renderToStaticMarkup(
      <Folder
        folder={builtInFolder}
        childrenItems={[builtInPomodoro]}
        isOpen={false}
        malState={malState}
        draggingItem={null}
        hoverTarget={null}
        showSlotMeta={true}
        onToggleOpen={() => undefined}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(closedBuiltInEng).toContain('Study Hub');
    expect(closedBuiltInEng).toContain('Pomodoro Entry');

    const renamedFolderHtml = renderToStaticMarkup(
      <Folder
        folder={renamedBuiltInFolder}
        childrenItems={[customIdSameLabel]}
        isOpen={false}
        malState={malState}
        draggingItem={null}
        hoverTarget={null}
        onToggleOpen={() => undefined}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(renamedFolderHtml).toContain('My Custom Hub');
    expect(renamedFolderHtml).toContain('Pomodoro Entry');
    expect(renamedFolderHtml).not.toContain('学习中心');
    expect(renamedFolderHtml).not.toContain('番茄入口');

    const gachaDefaultHtml = renderToStaticMarkup(
      <Widget
        item={builtInGacha}
        malState={malState}
        isDragging={false}
        onStartDrag={() => undefined}
        onResize={() => undefined}
        onInvokeCommand={() => undefined}
      />,
    );
    expect(gachaDefaultHtml).toContain('抽卡入口');
    expect(gachaDefaultHtml).not.toContain('Card Entry');
  });
});
