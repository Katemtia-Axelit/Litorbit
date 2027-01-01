import { LEARNING_TOOL_ENTRIES } from '../adapters';
import type { NamedCommand, NamedCommandReceipt } from '../types';

interface LauncherProps {
  receipts: NamedCommandReceipt[];
  onInvokeCommand: (command: NamedCommand) => void;
}

export function Launcher({ receipts, onInvokeCommand }: LauncherProps) {
  return (
    <aside className="wb-launcher" aria-label="Named Entry Launcher">
      <h3>Named Entries (Allowlist Only)</h3>
      <div className="wb-launcher-list">
        {LEARNING_TOOL_ENTRIES.map((entry) => (
          <div key={entry.id} className="wb-launcher-item">
            <div>
              <strong>{entry.label}</strong>
              <p className="wb-meta">{entry.summary}</p>
            </div>
            <button
              type="button"
              className="wb-action-btn"
              onClick={() => onInvokeCommand(entry.commandName)}
            >
              {entry.commandName}
            </button>
          </div>
        ))}
        <div className="wb-launcher-item">
          <div>
            <strong>MAL Read-Only Ping</strong>
            <p className="wb-meta">Allowlisted diagnostic ping; no real network calls.</p>
          </div>
          <button
            type="button"
            className="wb-action-btn"
            onClick={() => onInvokeCommand('MAL_PING')}
          >
            MAL_PING
          </button>
        </div>
      </div>

      <h4>Recent Command Receipts</h4>
      <ul className="wb-receipt-log">
        {receipts.length === 0 ? (
          <li className="wb-meta">No named commands triggered yet.</li>
        ) : (
          receipts.map((receipt, idx) => (
            <li key={`${receipt.timestampMs}-${idx}`}>
              <code>{receipt.command}</code> — {receipt.detail}
            </li>
          ))
        )}
      </ul>
    </aside>
  );
}
