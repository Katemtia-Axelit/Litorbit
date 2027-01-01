/**
 * Pure TypeScript read-only communication evidence view model for selected
 * M06/M07 tasks. Built solely on sanitized MalSnapshot projections from
 * src/mal-live.ts. No writes, scheduling, UI, network probes or causal
 * fabrication belong here.
 */

import {
  MAL_UNKNOWN,
  projectMalSnapshot,
  type MalCommunicationEvent,
  type MalConnectivity,
  type MalDedupeState,
  type MalFreshness,
  type MalRow,
} from './mal-live';

export type CommunicationBindingState = 'EXACT' | 'PARTIAL' | 'MISMATCH' | 'UNKNOWN';

export type CommunicationState =
  | 'SEND_RECORDED'
  | 'RECEIVED_PROCESSING_UNKNOWN'
  | 'RECEIVED_NOT_PROCESSED'
  | 'PROCESSED'
  | 'FAILURE'
  | 'UNKNOWN';

export type CommunicationSendStatus =
  | 'SENT'
  | 'ACCEPTED_LOCAL_NOT_SENT'
  | 'NOT_SENT'
  | 'FAILED'
  | 'UNKNOWN';

export type CommunicationDeliveryStatus =
  | 'DELIVERED'
  | 'PENDING'
  | 'REFUSED'
  | 'FAILED'
  | 'UNKNOWN';

export type CommunicationReceiptStatus = 'RECEIVED' | 'NOT_RECEIVED' | 'UNKNOWN';
export type CommunicationProcessedStatus = 'PROCESSED' | 'NOT_PROCESSED' | 'UNKNOWN';

export interface CommunicationSelection {
  task_token?: string | null;
  task_id?: string | null;
  run_id?: string | null;
}

export interface CommunicationEndpoint {
  id: string | null;
  source: string | null;
  label: string;
  evidenced: boolean;
}

export interface CommunicationTarget {
  id: string | null;
  source: string | null;
  label: string;
  role: 'REQUESTED_TARGET_ONLY';
}

export interface CommunicationEvent {
  eventKey: string;
  at: string | null;
  timeKnown: boolean;
  freshness: MalFreshness;
  isLive: boolean;
  taskId: string | null;
  taskToken: string | null;
  runId: string | null;
  bindingState: CommunicationBindingState;
  source: string | null;
  eventType: string | null;
  reference: string | null;
  referenceHint: string | null;
  idStable: boolean;
  conversationId: string | null;
  generationId: string | null;
  receiverStage: string | null;
  executor: string | null;
  sendStateRaw: string | null;
  sendStatus: CommunicationSendStatus;
  deliveryStateRaw: string | null;
  deliveryStatus: CommunicationDeliveryStatus;
  received: CommunicationReceiptStatus;
  processed: CommunicationProcessedStatus;
  failure: boolean;
  state: CommunicationState;
  stateLabel: string;
  sender: CommunicationEndpoint;
  recipient: CommunicationEndpoint;
  target: CommunicationTarget | null;
  outOfOrder: boolean;
}

export interface CommunicationEventSet {
  snapshotId: string;
  observedAt: string;
  connectivity: MalConnectivity;
  offline: boolean;
  freshness: MalFreshness;
  bindingState: CommunicationBindingState;
  dedupeState: MalDedupeState;
  outOfOrderObserved: boolean;
  mismatchedCount: number;
  duplicatesDropped: number;
  selectedTaskId: string | null;
  selectedTaskToken: string | null;
  selectedRunId: string | null;
  events: CommunicationEvent[];
}

export interface CommunicationTimelineItem {
  eventKey: string;
  at: string | null;
  timeKnown: boolean;
  freshness: MalFreshness;
  isLive: boolean;
  state: CommunicationState;
  stateLabel: string;
  sendStatus: CommunicationSendStatus;
  deliveryStatus: CommunicationDeliveryStatus;
  received: CommunicationReceiptStatus;
  processed: CommunicationProcessedStatus;
  failure: boolean;
  sender: CommunicationEndpoint;
  recipient: CommunicationEndpoint;
  target: CommunicationTarget | null;
  source: string | null;
  eventType: string | null;
  reference: string | null;
  referenceHint: string | null;
  idStable: boolean;
  receiverStage: string | null;
  executor: string | null;
  conversationId: string | null;
  generationId: string | null;
  outOfOrder: boolean;
  summaryLabel: string;
}

export interface CommunicationCausalLink {
  fromEventKey: string;
  toEventKey: string;
  basis: 'EXPLICIT_CAUSAL_EDGE';
  label: string;
}

export interface CommunicationCausalLane {
  laneId: string;
  endpoint: CommunicationEndpoint;
  events: CommunicationEvent[];
  links: CommunicationCausalLink[];
  causalLinkState: 'UNKNOWN';
  statusLabel: string;
}

export interface CommunicationEvidenceRow {
  eventKey: string;
  at: string | null;
  freshness: MalFreshness;
  source: string;
  eventType: string;
  reference: string | null;
  referenceHint: string | null;
  idStable: boolean;
  bindingState: CommunicationBindingState;
  sendState: string;
  deliveryState: string;
  recipientReceived: CommunicationReceiptStatus;
  recipientProcessed: CommunicationProcessedStatus;
  failure: boolean;
  state: CommunicationState;
  stateLabel: string;
  senderLabel: string;
  recipientLabel: string;
  targetLabel: string | null;
  targetThreadId: string | null;
  receiverStage: string | null;
  executor: string | null;
  conversationId: string | null;
  generationId: string | null;
  targetThreadSource: string | null;
}

export interface CommunicationStateCounts {
  total: number;
  sendRecorded: number;
  receivedProcessingUnknown: number;
  receivedNotProcessed: number;
  processed: number;
  failure: number;
  unknown: number;
}

export interface CommunicationEdgeRail {
  snapshotId: string;
  offline: boolean;
  freshness: MalFreshness;
  bindingState: CommunicationBindingState;
  dedupeState: MalDedupeState;
  outOfOrderObserved: boolean;
  mismatchedCount: number;
  duplicatesDropped: number;
  counts: CommunicationStateCounts;
  endpoints: CommunicationEndpoint[];
  hasUnknownEndpoint: boolean;
  edges: CommunicationCausalLink[];
  edgeEvidenceState: 'UNKNOWN';
  statusLabel: string;
}

const FAILURE_RE = /(?:FAIL|FAILED|FAILURE|REFUS|REFUSED|ERROR|DENY|DENIED|REJECT|REJECTED|TIMEOUT)/i;
const SENT_RE = /^(?:SENT|SEND_OK|SUBMITTED|DISPATCHED|SEND_RECORDED)$/i;
const ACCEPTED_LOCAL_RE = /ACCEPTED_LOCAL_NOT_SENT/i;
const NOT_SENT_RE = /^(?:NOT_SENT|NOT_SUBMITTED|UNSENT|SKIPPED|BLOCKED)$/i;
const DELIVERED_RE = /^(?:DELIVERED|RECIPIENT_RECEIVED|RECEIVED|ACKED|ACKNOWLEDGED)$/i;
const PENDING_RE = /^(?:PENDING|QUEUED|IN_FLIGHT|IN_PROGRESS|WAITING)$/i;
const REFUSED_RE = /REFUS/i;

const STATE_LABELS: Record<CommunicationState, string> = {
  SEND_RECORDED: 'Send recorded',
  RECEIVED_PROCESSING_UNKNOWN: 'Received (processing unknown)',
  RECEIVED_NOT_PROCESSED: 'Received not processed',
  PROCESSED: 'Processed',
  FAILURE: 'Failure',
  UNKNOWN: 'Unknown',
};

const UNKNOWN_SENDER: CommunicationEndpoint = Object.freeze({
  id: null,
  source: null,
  label: 'Unknown sender',
  evidenced: false,
});

const UNKNOWN_RECIPIENT: CommunicationEndpoint = Object.freeze({
  id: null,
  source: null,
  label: 'Unknown recipient',
  evidenced: false,
});

function classifySendStatus(sendState: string | null): CommunicationSendStatus {
  if (!sendState) return 'UNKNOWN';
  if (ACCEPTED_LOCAL_RE.test(sendState)) return 'ACCEPTED_LOCAL_NOT_SENT';
  if (FAILURE_RE.test(sendState)) return 'FAILED';
  if (NOT_SENT_RE.test(sendState)) return 'NOT_SENT';
  if (SENT_RE.test(sendState)) return 'SENT';
  return 'UNKNOWN';
}

function classifyDeliveryStatus(deliveryState: string | null): CommunicationDeliveryStatus {
  if (!deliveryState) return 'UNKNOWN';
  if (REFUSED_RE.test(deliveryState)) return 'REFUSED';
  if (FAILURE_RE.test(deliveryState)) return 'FAILED';
  if (DELIVERED_RE.test(deliveryState)) return 'DELIVERED';
  if (PENDING_RE.test(deliveryState)) return 'PENDING';
  return 'UNKNOWN';
}

function classifyReceipt(flag: boolean | null): CommunicationReceiptStatus {
  if (flag === true) return 'RECEIVED';
  if (flag === false) return 'NOT_RECEIVED';
  return 'UNKNOWN';
}

function classifyProcessed(flag: boolean | null): CommunicationProcessedStatus {
  if (flag === true) return 'PROCESSED';
  if (flag === false) return 'NOT_PROCESSED';
  return 'UNKNOWN';
}

function classifyFailure(event: MalCommunicationEvent): boolean {
  return Boolean(
    (event.send_state && FAILURE_RE.test(event.send_state))
    || (event.delivery_state && FAILURE_RE.test(event.delivery_state))
    || (event.event_type && FAILURE_RE.test(event.event_type)),
  );
}

function hasCommunicationEvidence(event: MalCommunicationEvent): boolean {
  return Boolean(
    event.send_state
    || event.delivery_state
    || event.receiver_stage
    || event.conversation_id
    || event.generation_id
    || event.target_thread_id
    || event.recipient_received !== null
    || event.recipient_processed !== null,
  );
}

function classifyState(
  failure: boolean,
  sendStatus: CommunicationSendStatus,
  received: CommunicationReceiptStatus,
  processed: CommunicationProcessedStatus,
): CommunicationState {
  if (failure) return 'FAILURE';
  if (processed === 'PROCESSED') return 'PROCESSED';
  if (received === 'RECEIVED') {
    return processed === 'NOT_PROCESSED'
      ? 'RECEIVED_NOT_PROCESSED'
      : 'RECEIVED_PROCESSING_UNKNOWN';
  }
  if (sendStatus === 'SENT') return 'SEND_RECORDED';
  return 'UNKNOWN';
}

function bindingMatchesSelection(
  candidate: { task_token: string | null; task_id: string | null; run_id: string | null },
  selection: { task_token: string | null; task_id: string | null; run_id: string | null },
): CommunicationBindingState {
  const hasSelTask = Boolean(selection.task_token || selection.task_id);
  const hasCandTask = Boolean(candidate.task_token || candidate.task_id);
  if (!hasSelTask || !hasCandTask) return 'UNKNOWN';
  if (selection.task_token && candidate.task_token && selection.task_token !== candidate.task_token) {
    return 'MISMATCH';
  }
  if (selection.task_id && candidate.task_id && selection.task_id !== candidate.task_id) {
    return 'MISMATCH';
  }
  if (selection.run_id && candidate.run_id && selection.run_id !== candidate.run_id) {
    return 'MISMATCH';
  }
  const tokenExact = Boolean(selection.task_token && candidate.task_token && selection.task_token === candidate.task_token);
  const taskExact = Boolean(selection.task_id && candidate.task_id && selection.task_id === candidate.task_id);
  const runExact = !selection.run_id || (Boolean(candidate.run_id) && selection.run_id === candidate.run_id);
  if ((tokenExact || taskExact) && runExact) {
    if (selection.task_token && !candidate.task_token) return 'PARTIAL';
    if (selection.task_id && !candidate.task_id) return 'PARTIAL';
    return 'EXACT';
  }
  return 'PARTIAL';
}

function normalizeSelection(selection?: CommunicationSelection | null) {
  return {
    task_token: typeof selection?.task_token === 'string' && selection.task_token.trim()
      ? selection.task_token.trim() : null,
    task_id: typeof selection?.task_id === 'string' && selection.task_id.trim()
      ? selection.task_id.trim() : null,
    run_id: typeof selection?.run_id === 'string' && selection.run_id.trim()
      ? selection.run_id.trim() : null,
  };
}

function selectRowForBinding(rows: MalRow[], sel: ReturnType<typeof normalizeSelection>): {
  row: MalRow | null;
  bindingState: CommunicationBindingState;
} {
  if (!sel.task_token && !sel.task_id) {
    return { row: null, bindingState: 'UNKNOWN' };
  }
  let partial: MalRow | null = null;
  let sawMismatch = false;
  for (const row of rows) {
    const state = bindingMatchesSelection(row, sel);
    if (state === 'EXACT') return { row, bindingState: 'EXACT' };
    if (state === 'PARTIAL' && !partial) partial = row;
    if (state === 'MISMATCH') sawMismatch = true;
  }
  if (partial) return { row: partial, bindingState: 'PARTIAL' };
  return { row: null, bindingState: sawMismatch ? 'MISMATCH' : 'UNKNOWN' };
}

function summarizeLabel(event: CommunicationEvent): string {
  const parts: string[] = [event.stateLabel];
  if (event.eventType) parts.push(event.eventType);
  if (event.source) parts.push('from ' + event.source);
  if (event.freshness === 'STALE') parts.push('stale');
  if (!event.timeKnown) parts.push('time unknown');
  return parts.join(' - ');
}

function countByState(events: CommunicationEvent[]): CommunicationStateCounts {
  const counts: CommunicationStateCounts = {
    total: events.length,
    sendRecorded: 0,
    receivedProcessingUnknown: 0,
    receivedNotProcessed: 0,
    processed: 0,
    failure: 0,
    unknown: 0,
  };
  for (const ev of events) {
    if (ev.state === 'SEND_RECORDED') counts.sendRecorded += 1;
    else if (ev.state === 'RECEIVED_PROCESSING_UNKNOWN') counts.receivedProcessingUnknown += 1;
    else if (ev.state === 'RECEIVED_NOT_PROCESSED') counts.receivedNotProcessed += 1;
    else if (ev.state === 'PROCESSED') counts.processed += 1;
    else if (ev.state === 'FAILURE') counts.failure += 1;
    else counts.unknown += 1;
  }
  return counts;
}

export function buildCommunicationEventSet(
  snapshotInput: unknown,
  selection?: CommunicationSelection | null,
  now: number = Date.now(),
): CommunicationEventSet {
  const snapshot = projectMalSnapshot(snapshotInput, now);
  const sel = normalizeSelection(selection);
  const offline = snapshot.connectivity !== 'ONLINE';
  const { row, bindingState } = selectRowForBinding(snapshot.rows, sel);
  // Only an EXACT row binding may expose communication events or override selected identity.
  const exactRow = bindingState === 'EXACT' ? row : null;
  const rawEvents =
    exactRow && Array.isArray(exactRow.communication_events) ? exactRow.communication_events : [];

  let mismatchedCount = 0;
  const bound: Array<{ raw: MalCommunicationEvent; binding: CommunicationBindingState; originalIndex: number }> = [];
  rawEvents.forEach((raw, originalIndex) => {
    const evBinding = bindingMatchesSelection(raw, {
      task_token: sel.task_token ?? exactRow?.task_token ?? null,
      task_id: sel.task_id ?? exactRow?.task_id ?? null,
      run_id: sel.run_id ?? exactRow?.run_id ?? null,
    });
    if (evBinding === 'MISMATCH' || evBinding === 'UNKNOWN') {
      mismatchedCount += 1;
      return;
    }
    if (!hasCommunicationEvidence(raw)) {
      return;
    }
    bound.push({ raw, binding: evBinding, originalIndex });
  });

  const allStable = bound.every((item) => item.raw.id_stable && Boolean(item.raw.reference));
  const dedupeState: MalDedupeState = bound.length === 0 || allStable ? 'STABLE_ID_DEDUPE' : 'DEDUP_UNAVAILABLE';

  let duplicatesDropped = 0;
  const deduped = (() => {
    if (dedupeState !== 'STABLE_ID_DEDUPE') return bound;
    const byRef = new Map<string, { raw: MalCommunicationEvent; binding: CommunicationBindingState; originalIndex: number }>();
    const kept: typeof bound = [];
    for (const item of bound) {
      const ref = item.raw.reference;
      if (!ref) {
        kept.push(item);
        continue;
      }
      const existing = byRef.get(ref);
      if (!existing) {
        byRef.set(ref, item);
        kept.push(item);
      } else {
        duplicatesDropped += 1;
        const existingMs = existing.raw.at ? Date.parse(existing.raw.at) : -Infinity;
        const nextMs = item.raw.at ? Date.parse(item.raw.at) : -Infinity;
        if (Number.isFinite(nextMs) && (!Number.isFinite(existingMs) || nextMs > existingMs)) {
          const idx = kept.indexOf(existing);
          if (idx >= 0) kept[idx] = item;
          byRef.set(ref, item);
        }
      }
    }
    return kept;
  })();

  let lastKnownMs = -Infinity;
  let outOfOrderObserved = false;
  const outOfOrderIndices = new Set<number>();
  for (const item of deduped) {
    const ms = item.raw.at ? Date.parse(item.raw.at) : NaN;
    if (Number.isFinite(ms)) {
      if (ms < lastKnownMs) {
        outOfOrderObserved = true;
        outOfOrderIndices.add(item.originalIndex);
      } else {
        lastKnownMs = ms;
      }
    }
  }

  const sorted = [...deduped].sort((a, b) => {
    const aMs = a.raw.at ? Date.parse(a.raw.at) : NaN;
    const bMs = b.raw.at ? Date.parse(b.raw.at) : NaN;
    const aValid = Number.isFinite(aMs);
    const bValid = Number.isFinite(bMs);
    if (aValid && bValid && aMs !== bMs) return aMs - bMs;
    if (aValid !== bValid) return aValid ? -1 : 1;
    const aRef = a.raw.reference || '';
    const bRef = b.raw.reference || '';
    if (aRef !== bRef) return aRef.localeCompare(bRef);
    const aSrc = a.raw.source || '';
    const bSrc = b.raw.source || '';
    if (aSrc !== bSrc) return aSrc.localeCompare(bSrc);
    return a.originalIndex - b.originalIndex;
  });

  const events: CommunicationEvent[] = sorted.map((item, sortedIndex) => {
    const raw = item.raw;
    const timeKnown = Boolean(raw.at && Number.isFinite(Date.parse(raw.at)));
    const freshness: MalFreshness = offline ? 'STALE' : raw.freshness;
    const sendStatus = classifySendStatus(raw.send_state);
    const deliveryStatus = classifyDeliveryStatus(raw.delivery_state);
    const received = classifyReceipt(raw.recipient_received);
    const processed = classifyProcessed(raw.recipient_processed);
    const failure = classifyFailure(raw);
    const state = classifyState(failure, sendStatus, received, processed);
    // target_thread_id is a requested target only, never proof of recipient identity or receipt.
    const target: CommunicationTarget | null = raw.target_thread_id
      ? {
          id: raw.target_thread_id,
          source: raw.target_thread_source,
          label: 'Target: ' + raw.target_thread_id,
          role: 'REQUESTED_TARGET_ONLY',
        }
      : null;
    const eventKey = raw.id_stable && raw.reference
      ? 'ref:' + raw.reference
      : 'obs:' + String(sortedIndex) + ':' + (raw.source || MAL_UNKNOWN) + ':' + (raw.at || MAL_UNKNOWN);

    return {
      eventKey,
      at: raw.at,
      timeKnown,
      freshness,
      isLive: !offline && freshness === 'FRESH',
      taskId: raw.task_id,
      taskToken: raw.task_token,
      runId: raw.run_id,
      bindingState: item.binding,
      source: raw.source,
      eventType: raw.event_type,
      reference: raw.id_stable ? raw.reference : null,
      referenceHint: raw.reference_hint ?? null,
      idStable: raw.id_stable,
      conversationId: raw.conversation_id,
      generationId: raw.generation_id,
      receiverStage: raw.receiver_stage,
      executor: raw.executor,
      sendStateRaw: raw.send_state,
      sendStatus,
      deliveryStateRaw: raw.delivery_state,
      deliveryStatus,
      received,
      processed,
      failure,
      state,
      stateLabel: STATE_LABELS[state],
      sender: { ...UNKNOWN_SENDER },
      recipient: { ...UNKNOWN_RECIPIENT },
      target,
      outOfOrder: outOfOrderIndices.has(item.originalIndex),
    };
  });

  const freshness: MalFreshness = offline
    ? 'STALE'
    : events.some((ev) => ev.freshness === 'FRESH')
      ? 'FRESH'
      : events.some((ev) => ev.freshness === 'STALE')
        ? 'STALE'
        : snapshot.freshness;

  return {
    snapshotId: snapshot.snapshot_id,
    observedAt: snapshot.observed_at,
    connectivity: snapshot.connectivity,
    offline,
    freshness,
    bindingState,
    dedupeState,
    outOfOrderObserved,
    mismatchedCount,
    duplicatesDropped,
    selectedTaskId: exactRow?.task_id ?? sel.task_id,
    selectedTaskToken: exactRow?.task_token ?? sel.task_token,
    selectedRunId: exactRow?.run_id ?? sel.run_id,
    events,
  };
}

export function selectCommunicationTimeline(eventSet: CommunicationEventSet): CommunicationTimelineItem[] {
  return eventSet.events.map((ev) => ({
    eventKey: ev.eventKey,
    at: ev.at,
    timeKnown: ev.timeKnown,
    freshness: ev.freshness,
    isLive: ev.isLive,
    state: ev.state,
    stateLabel: ev.stateLabel,
    sendStatus: ev.sendStatus,
    deliveryStatus: ev.deliveryStatus,
    received: ev.received,
    processed: ev.processed,
    failure: ev.failure,
    sender: ev.sender,
    recipient: ev.recipient,
    target: ev.target,
    source: ev.source,
    eventType: ev.eventType,
    reference: ev.reference,
    referenceHint: ev.referenceHint,
    idStable: ev.idStable,
    receiverStage: ev.receiverStage,
    executor: ev.executor,
    conversationId: ev.conversationId,
    generationId: ev.generationId,
    outOfOrder: ev.outOfOrder,
    summaryLabel: summarizeLabel(ev),
  }));
}

export function selectCommunicationCausalLanes(eventSet: CommunicationEventSet): CommunicationCausalLane[] {
  if (eventSet.events.length === 0) return [];
  return [{
    laneId: 'UNKNOWN_ENDPOINT',
    endpoint: { ...UNKNOWN_RECIPIENT },
    events: eventSet.events,
    // Current whitelisted control event fields carry no explicit causal parent
    // or proven sender/recipient edge; target_thread_id is a requested target
    // only and never defines a proven recipient lane.
    links: [],
    causalLinkState: 'UNKNOWN' as const,
    statusLabel: 'Unknown recipient - causal edge unknown',
  }];
}

export function selectCommunicationEvidenceTable(eventSet: CommunicationEventSet): CommunicationEvidenceRow[] {
  return eventSet.events.map((ev) => ({
    eventKey: ev.eventKey,
    at: ev.at,
    freshness: ev.freshness,
    source: ev.source || MAL_UNKNOWN,
    eventType: ev.eventType || MAL_UNKNOWN,
    reference: ev.reference,
    referenceHint: ev.referenceHint,
    idStable: ev.idStable,
    bindingState: ev.bindingState,
    sendState: ev.sendStateRaw || MAL_UNKNOWN,
    deliveryState: ev.deliveryStateRaw || MAL_UNKNOWN,
    recipientReceived: ev.received,
    recipientProcessed: ev.processed,
    failure: ev.failure,
    state: ev.state,
    stateLabel: ev.stateLabel,
    senderLabel: ev.sender.label,
    recipientLabel: ev.recipient.label,
    targetLabel: ev.target?.label ?? null,
    targetThreadId: ev.target?.id ?? null,
    receiverStage: ev.receiverStage,
    executor: ev.executor,
    conversationId: ev.conversationId,
    generationId: ev.generationId,
    targetThreadSource: ev.target?.source ?? null,
  }));
}

export function selectCompactEdgeRail(eventSet: CommunicationEventSet): CommunicationEdgeRail {
  const counts = countByState(eventSet.events);
  const statusLabel = eventSet.offline
    ? 'Offline - stale evidence retained'
    : counts.total === 0
      ? 'No communication evidence'
      : 'Causal edge unknown - ' + String(counts.total) + ' events';

  return {
    snapshotId: eventSet.snapshotId,
    offline: eventSet.offline,
    freshness: eventSet.freshness,
    bindingState: eventSet.bindingState,
    dedupeState: eventSet.dedupeState,
    outOfOrderObserved: eventSet.outOfOrderObserved,
    mismatchedCount: eventSet.mismatchedCount,
    duplicatesDropped: eventSet.duplicatesDropped,
    counts,
    endpoints: [],
    hasUnknownEndpoint: counts.total > 0,
    edges: [],
    edgeEvidenceState: 'UNKNOWN',
    statusLabel,
  };
}
