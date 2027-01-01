import { useEffect, useState, type FormEvent } from 'react';
import {
  addFocusTask,
  computeRemainingMs,
  computeRemainingRatio,
  formatRemainingTime,
  getFocusStatusLabel,
  getFocusTimerSnapshot,
  isFocusTimerActivelyRunning,
  pauseFocusTimer,
  removeFocusTask,
  resetFocusTimer,
  startFocusTimer,
  subscribeFocusTimer,
  toggleFocusTask,
  updateFocusTimer,
} from '../focus-timer';
import '../local-controls.css';
import type { ItemSize, NamedCommand } from '../types';

interface FocusTimerProps {
  size: ItemSize;
  commandName?: NamedCommand;
  onInvokeCommand?: (command: NamedCommand) => void;
}

const RING_RADIUS = 26;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const COMMAND_LABELS: Record<NamedCommand, string> = {
  OPEN_POMODORO_ENTRY: '番茄入口',
  OPEN_GACHA_ENTRY: '抽卡入口',
  MAL_REFRESH: '刷新动态',
  MAL_PING: '检查连接',
  TOGGLE_FAULT_INJECTION: '切换故障模拟',
};

export function FocusTimer({ size, commandName, onInvokeCommand }: FocusTimerProps) {
  const [snapshot, setSnapshot] = useState(() => getFocusTimerSnapshot(Date.now()));
  const [taskInput, setTaskInput] = useState('');
  const [tasksExpanded, setTasksExpanded] = useState(size !== '1x1');

  const isCompact = size === '1x1';

  useEffect(() => {
    setSnapshot(getFocusTimerSnapshot(Date.now()));
    return subscribeFocusTimer(() => {
      setSnapshot(getFocusTimerSnapshot(Date.now()));
    });
  }, []);

  useEffect(() => {
    if (size !== '1x1') {
      setTasksExpanded(true);
    }
  }, [size]);

  useEffect(() => {
    if (snapshot.state.status !== 'running') return;

    const tick = () => {
      const now = Date.now();
      const next = getFocusTimerSnapshot(now);
      setSnapshot(next);
    };

    const intervalId = window.setInterval(tick, 500);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        tick();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [snapshot.state.status]);

  const nowMs = Date.now();
  const remainingMs = computeRemainingMs(snapshot.state, nowMs);
  const ratio = computeRemainingRatio(snapshot.state, nowMs);
  const isRunning = isFocusTimerActivelyRunning(snapshot.state, nowMs);
  const strokeOffset = RING_CIRCUMFERENCE * (1 - ratio);
  const formattedTime = formatRemainingTime(remainingMs);
  const statusLabel = getFocusStatusLabel(snapshot.state.status);
  const doneCount = snapshot.state.tasks.filter((task) => task.done).length;
  const totalCount = snapshot.state.tasks.length;
  const showTasks = !isCompact || tasksExpanded;

  const handleStartPause = () => {
    if (isRunning) {
      updateFocusTimer((prev, now) => pauseFocusTimer(prev, now));
    } else {
      updateFocusTimer((prev, now) => startFocusTimer(prev, now));
    }
  };

  const handleReset = () => {
    updateFocusTimer((prev, now) => resetFocusTimer(prev, now));
  };

  const handleAddTask = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = taskInput.trim();
    if (!trimmed) return;
    updateFocusTimer((prev, now) => addFocusTask(prev, trimmed, now));
    setTaskInput('');
  };

  const handleToggleTask = (taskId: string) => {
    updateFocusTimer((prev, now) => toggleFocusTask(prev, taskId, now));
  };

  const handleRemoveTask = (taskId: string) => {
    updateFocusTimer((prev, now) => removeFocusTask(prev, taskId, now));
  };

  return (
    <div
      className={`lc-timer ${isCompact ? 'is-compact' : 'is-expanded'}`}
      data-focus-timer-status={snapshot.state.status}
      data-focus-timer-running={isRunning ? 'true' : 'false'}
    >
      <div className="lc-timer-head">
        <div
          className="lc-timer-ring-wrap"
          role="timer"
          aria-live="off"
          aria-label={`专注计时剩余 ${formattedTime}，状态${statusLabel}`}
        >
          <svg className="lc-timer-ring" viewBox="0 0 64 64" aria-hidden="true">
            <circle className="lc-timer-ring-track" cx="32" cy="32" r={RING_RADIUS} />
            <circle
              className={`lc-timer-ring-progress ${
                snapshot.state.status === 'completed' ? 'is-completed' : ''
              }`}
              cx="32"
              cy="32"
              r={RING_RADIUS}
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={strokeOffset}
            />
          </svg>
          <span className="lc-timer-readout">{formattedTime}</span>
        </div>

        <div className="lc-timer-meta">
          <span className="lc-timer-status-line">{statusLabel}</span>
          <div className="lc-timer-controls">
            <button
              type="button"
              className={`lc-timer-btn ${isRunning ? '' : 'is-primary'}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={handleStartPause}
              aria-label={isRunning ? '暂停计时' : '开始计时'}
            >
              {isRunning ? '暂停' : '开始'}
            </button>
            <button
              type="button"
              className="lc-timer-btn"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={handleReset}
              aria-label="重置计时"
            >
              重置
            </button>
          </div>
          {isCompact && (
            <button
              type="button"
              className="lc-timer-toggle"
              aria-expanded={tasksExpanded}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setTasksExpanded((prev) => !prev)}
            >
              {tasksExpanded
                ? '收起任务'
                : totalCount > 0
                  ? `任务 ${doneCount}/${totalCount}`
                  : '任务'}
            </button>
          )}
        </div>
      </div>

      {snapshot.storageError && (
        <p className="lc-timer-error" role="alert">
          {snapshot.storageError}
        </p>
      )}

      {showTasks && (
        <div className="lc-timer-tasks" aria-label="本地专注任务">
          <form className="lc-task-form" onSubmit={handleAddTask}>
            <input
              type="text"
              className="lc-task-input"
              value={taskInput}
              onChange={(e) => setTaskInput(e.target.value)}
              onPointerDown={(e) => e.stopPropagation()}
              placeholder="添加任务"
              aria-label="新任务内容"
              maxLength={120}
            />
            <button
              type="submit"
              className="lc-timer-btn"
              onPointerDown={(e) => e.stopPropagation()}
              disabled={taskInput.trim().length === 0}
            >
              添加
            </button>
          </form>

          {totalCount === 0 ? (
            <span className="wb-meta">暂无任务</span>
          ) : (
            <ul className="lc-task-list">
              {snapshot.state.tasks.map((task) => (
                <li
                  key={task.id}
                  className={`lc-task-item ${task.done ? 'is-done' : ''}`}
                >
                  <label
                    className="lc-task-label"
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      className="lc-task-checkbox"
                      checked={task.done}
                      onChange={() => handleToggleTask(task.id)}
                    />
                    <span className="lc-task-title">{task.title}</span>
                  </label>
                  <button
                    type="button"
                    className="lc-task-remove"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => handleRemoveTask(task.id)}
                    aria-label={`删除任务 ${task.title}`}
                  >
                    删除
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {commandName && onInvokeCommand && (
        <div className="lc-timer-cmd-sep">
          <span className="lc-timer-cmd-label">{COMMAND_LABELS[commandName]}</span>
          <button
            type="button"
            className="wb-mini-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onInvokeCommand(commandName)}
            aria-label={`请求打开${COMMAND_LABELS[commandName]}（仅发送请求，回执不代表已运行）`}
          >
            打开入口
          </button>
        </div>
      )}
    </div>
  );
}
