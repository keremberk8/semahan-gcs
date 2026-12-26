"use client";

import { useEffect, useMemo, useState } from "react";
import type { HssStatus, TelemetryFrame } from "../lib/telemetry";

const STORAGE_KEY = "semahan_preflight_manual";

type ManualCheckDef = {
  id: string;
  label: string;
};

const MANUAL_CHECKS: ManualCheckDef[] = [
  { id: "surfaces", label: "Kontrol yüzeyleri yön testi" },
  { id: "prop_cg", label: "Pervane/motor & ağırlık merkezi (CG)" },
  { id: "failsafe", label: "Failsafe & RC menzil testi" },
  { id: "payload", label: "Faydalı yük/servo mekanik testi" },
  { id: "field_safety", label: "Saha ve hava sahası emniyeti" },
];

export type AutoCheckItem = {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
};

export type PreflightAutoSummary = {
  checks: AutoCheckItem[];
  passedCount: number;
  failedLabels: string[];
};

export function evaluatePreflightChecks(
  frame: TelemetryFrame | null,
  mode: "live" | "replay",
  wsConnected: boolean,
  hssStatuses: HssStatus[]
): PreflightAutoSummary {
  const linkOk =
    mode === "replay" ? true : wsConnected && Boolean(frame?.link_ok);
  const linkDetail =
    mode === "replay"
      ? "TEKRAR modu"
      : !wsConnected
        ? "Sunucu yok"
        : frame?.link_ok
          ? "HEARTBEAT OK"
          : "HEARTBEAT yok";

  const gpsOk =
    frame !== null &&
    frame.gps_fix !== undefined &&
    frame.gps_fix >= 3 &&
    frame.gps_sats !== undefined &&
    frame.gps_sats >= 8 &&
    (frame.gps_hdop === undefined || frame.gps_hdop < 1.5);
  const gpsDetail =
    frame === null
      ? "Veri yok"
      : `${frame.gps_fix_label ?? "FIX YOK"} · ${frame.gps_sats ?? 0} uydu${
          frame.gps_hdop !== undefined ? ` · H ${frame.gps_hdop.toFixed(2)}` : ""
        }`;

  const batteryOk =
    frame !== null &&
    (frame.battery_pct === undefined || frame.battery_pct >= 30);
  const batteryDetail =
    frame === null
      ? "Veri yok"
      : frame.battery_pct !== undefined
        ? `%${frame.battery_pct}${
            frame.battery_v !== undefined ? ` · ${frame.battery_v.toFixed(1)}V` : ""
          }`
        : frame.battery_v !== undefined
          ? `${frame.battery_v.toFixed(1)}V`
          : "Ölçüm yok";

  const rfOk =
    frame !== null &&
    (frame.link_quality_pct === undefined || frame.link_quality_pct >= 50);
  const rfDetail =
    frame === null
      ? "Veri yok"
      : frame.link_quality_pct !== undefined
        ? `%${frame.link_quality_pct}`
        : "Ölçüm yok";

  const breachCount = hssStatuses.filter((s) => s.status === "breach").length;
  const hssOk = breachCount === 0;
  const hssDetail =
    breachCount === 0
      ? hssStatuses.length === 0
        ? "Bölge yok"
        : "İhlal yok"
      : `${breachCount} bölge ihlali`;

  const checks: AutoCheckItem[] = [
    { id: "link", label: "Link / Heartbeat", ok: linkOk, detail: linkDetail },
    { id: "gps", label: "GPS", ok: gpsOk, detail: gpsDetail },
    { id: "battery", label: "Batarya", ok: batteryOk, detail: batteryDetail },
    { id: "rf", label: "RF Bağlantı", ok: rfOk, detail: rfDetail },
    { id: "hss", label: "HSS Güvenliği", ok: hssOk, detail: hssDetail },
  ];

  const failedLabels = checks.filter((c) => !c.ok).map((c) => c.label);
  return {
    checks,
    passedCount: checks.length - failedLabels.length,
    failedLabels,
  };
}

function emptyManualState(): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const item of MANUAL_CHECKS) {
    next[item.id] = false;
  }
  return next;
}

type Props = {
  frame: TelemetryFrame | null;
  mode: "live" | "replay";
  wsConnected: boolean;
  hssStatuses: HssStatus[];
};

export default function PreflightChecklist({
  frame,
  mode,
  wsConnected,
  hssStatuses,
}: Props) {
  const [manual, setManual] = useState<Record<string, boolean>>(emptyManualState);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const id = setTimeout(() => {
      if (cancelled) return;
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const record = parsed as Record<string, unknown>;
            const next = emptyManualState();
            for (const item of MANUAL_CHECKS) {
              next[item.id] = record[item.id] === true;
            }
            setManual(next);
          }
        }
      } catch {
        // localStorage erişilemiyorsa varsayılanla devam et
      } finally {
        setHydrated(true);
      }
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(manual));
    } catch {
      // Depolama kotası veya gizli mod hatalarını sessizce geç
    }
  }, [manual, hydrated]);

  const auto = useMemo(
    () => evaluatePreflightChecks(frame, mode, wsConnected, hssStatuses),
    [frame, mode, wsConnected, hssStatuses]
  );

  const manualPassed = MANUAL_CHECKS.filter((item) => manual[item.id]).length;
  const totalCount = auto.checks.length + MANUAL_CHECKS.length;
  const totalPassed = auto.passedCount + manualPassed;
  const allReady = totalPassed === totalCount;

  function toggleManual(id: string) {
    setManual((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function resetManual() {
    setManual(emptyManualState());
  }

  return (
    <details className="group rounded-xl border border-slate-700/50 bg-[#11161f]">
      <summary className="flex min-h-[42px] cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 transition-colors hover:bg-slate-800/50 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1.5 uppercase tracking-wider">
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
            className="shrink-0 text-slate-400 transition-transform duration-150 group-open:rotate-90"
          >
            <path
              d="M6 4L10 8L6 12"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Uçuş Öncesi Kontrol
        </span>
        <span
          className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-bold tabular-nums ${
            allReady
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
              : "border-amber-500/40 bg-amber-500/15 text-amber-300"
          }`}
        >
          {allReady
            ? `UÇUŞA HAZIR ${totalPassed}/${totalCount}`
            : `${totalPassed}/${totalCount} HAZIR`}
        </span>
      </summary>

      <div className="space-y-3 border-t border-slate-700/50 px-3 py-2.5 text-xs">
        <div>
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Otomatik Kontroller ({auto.passedCount}/{auto.checks.length})
          </div>
          <ul className="space-y-1">
            {auto.checks.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-md border border-slate-700/40 bg-[#0b1017] px-2 py-1.5"
              >
                <span className="flex items-center gap-1.5 font-medium text-slate-200">
                  <span
                    aria-hidden="true"
                    className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                      item.ok ? "bg-emerald-400" : "bg-amber-400"
                    }`}
                  />
                  <span>{item.label}</span>
                  <span className="sr-only">{item.ok ? "(Tamam)" : "(Eksik)"}</span>
                </span>
                <span
                  className={`text-right font-mono text-[10px] tabular-nums ${
                    item.ok ? "text-emerald-300" : "text-amber-300"
                  }`}
                >
                  {item.detail}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Saha Kontrolleri ({manualPassed}/{MANUAL_CHECKS.length})
            </span>
            <button
              type="button"
              onClick={resetManual}
              className="rounded border border-slate-700 bg-[#0b1017] px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:border-slate-500 hover:text-white"
            >
              Sıfırla
            </button>
          </div>
          <ul className="space-y-1">
            {MANUAL_CHECKS.map((item) => {
              const checked = Boolean(manual[item.id]);
              return (
                <li key={item.id}>
                  <label className="flex min-h-[34px] cursor-pointer items-center gap-2 rounded-md border border-slate-700/40 bg-[#0b1017] px-2 py-1.5 text-[11px] text-slate-200 transition-colors hover:border-slate-600">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleManual(item.id)}
                      className="h-4 w-4 shrink-0 rounded border-slate-600 bg-[#090c11] accent-[#2965af]"
                    />
                    <span className={checked ? "text-emerald-200" : "text-slate-200"}>
                      {item.label}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </details>
  );
}
