"use client";

import type { StatusMessage } from "../lib/telemetry";

type Props = {
  messages: StatusMessage[];
};

function formatClock(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

function severityStyle(severity: number): string {
  if (severity <= 3) return "text-red-300 border-red-500/40 bg-red-500/10";
  if (severity === 4) return "text-amber-300 border-amber-500/40 bg-amber-500/10";
  if (severity === 5) return "text-sky-300 border-sky-500/30 bg-sky-500/10";
  return "text-slate-300 border-slate-700/60 bg-slate-900/60";
}

export default function StatusConsole({ messages }: Props) {
  const ordered = [...messages].reverse();
  return (
    <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Otopilot Mesajları (STATUSTEXT)
        </h2>
        <span className="text-[11px] tabular-nums text-slate-500">
          {messages.length} kayıt
        </span>
      </div>
      {ordered.length === 0 ? (
        <p className="py-3 text-center text-xs text-slate-500">
          Henüz otopilot durum mesajı alınmadı.
        </p>
      ) : (
        <ul className="cockpit-scroll max-h-48 space-y-1.5 overflow-y-auto pr-1">
          {ordered.map((msg) => (
            <li
              key={msg.id}
              className={`rounded-md border px-2 py-1.5 font-mono text-[11px] leading-snug ${severityStyle(msg.severity)}`}
            >
              <div className="flex items-center justify-between gap-2 text-[10px] opacity-75">
                <span>{msg.severity_label}</span>
                <span>t {formatClock(msg.time_s)}</span>
              </div>
              <div className="mt-0.5 break-words">{msg.text}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
