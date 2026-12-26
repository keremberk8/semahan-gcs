"use client";

import { useState } from "react";
import type { TelemetryFrame } from "../lib/telemetry";

type Props = {
  frame: TelemetryFrame | null;
  liveReady: boolean;
  availableModes: string[];
  onRequestArm: (arm: boolean) => void;
  onRequestRtl: () => void;
  onSelectMode: (mode: string) => void;
  onRequestServo: (channel: number, pwm: number) => void;
  commandFeedback: { tone: "ok" | "err"; text: string } | null;
  commandBusy: boolean;
};

const FIXED_WING_MODES = [
  "MANUAL",
  "FBWA",
  "FBWB",
  "CRUISE",
  "TAKEOFF",
  "AUTO",
  "LOITER",
  "GUIDED",
  "RTL",
  "AUTOLAND",
];

const ROTOR_MODES = [
  "STABILIZE",
  "ALT_HOLD",
  "LOITER",
  "AUTO",
  "GUIDED",
  "RTL",
  "LAND",
];

export default function VehicleControlPanel({
  frame,
  liveReady,
  availableModes,
  onRequestArm,
  onRequestRtl,
  onSelectMode,
  onRequestServo,
  commandFeedback,
  commandBusy,
}: Props) {
  const [servoChannel, setServoChannel] = useState(9);
  const [servoPwm, setServoPwm] = useState(1900);

  const isRotor = frame?.vehicle_type === "Döner Kanat";
  const baseModes = isRotor ? ROTOR_MODES : FIXED_WING_MODES;
  const modeList =
    availableModes.length > 0
      ? baseModes.filter((m) =>
          availableModes.some((a) => a.toUpperCase() === m)
        )
      : baseModes;
  const displayedModes = modeList.length > 0 ? modeList : baseModes;
  const isArmed = Boolean(frame?.armed);

  return (
    <div className="space-y-3">
      {/* ARM / DISARM & ACİL RTL */}
      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Güvenlik ve Acil Durum
          </span>
          <span
            className={`rounded px-2 py-0.5 text-[10px] font-bold tracking-wider ${
              isArmed
                ? "bg-red-500/20 text-red-300"
                : "bg-slate-700/50 text-slate-300"
            }`}
          >
            {frame?.armed === undefined ? "BİLİNMİYOR" : isArmed ? "ARMED" : "DISARMED"}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!liveReady || commandBusy}
            onClick={() => onRequestArm(!isArmed)}
            className={`rounded-lg py-2.5 text-xs font-bold uppercase tracking-wider transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              isArmed
                ? "border border-amber-500/50 bg-amber-600/25 text-amber-200 hover:bg-amber-600/40"
                : "bg-emerald-600 text-white hover:bg-emerald-500"
            }`}
          >
            {isArmed ? "DISARM ET" : "ARM ET"}
          </button>

          <button
            type="button"
            disabled={!liveReady || commandBusy}
            onClick={onRequestRtl}
            className="rounded-lg bg-red-600 py-2.5 text-xs font-bold uppercase tracking-wider text-white transition-colors hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            ACİL RTL
          </button>
        </div>
        {!liveReady && (
          <p className="mt-2 text-[11px] text-slate-400">
            Kontrol komutları canlı araç HEARTBEAT bağlantısı gerektirir.
          </p>
        )}
      </div>

      {/* Uçuş Modları */}
      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Uçuş Modu
          </span>
          <span className="font-mono text-[11px] font-semibold text-sky-300">
            {frame?.flight_mode ?? "—"}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {displayedModes.map((mode) => {
            const active = frame?.flight_mode?.toUpperCase() === mode;
            const isRtlOrLand = mode === "RTL" || mode === "LAND" || mode === "AUTOLAND";
            return (
              <button
                key={mode}
                type="button"
                disabled={!liveReady || commandBusy}
                onClick={() => onSelectMode(mode)}
                className={`rounded-md border px-1.5 py-1.5 font-mono text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  active
                    ? "border-[#3b82f6] bg-[#2965af] text-white"
                    : isRtlOrLand
                      ? "border-red-500/35 bg-red-500/10 text-red-200 hover:bg-red-500/20"
                      : "border-slate-700 bg-[#0b1017] text-slate-300 hover:border-slate-500 hover:text-white"
                }`}
              >
                {mode}
              </button>
            );
          })}
        </div>
      </div>

      {/* Faydalı Yük / Servo Tetikleme */}
      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Faydalı Yük / Servo Tetik
          </span>
          <span className="text-[10px] text-slate-500">DO_SET_SERVO</span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <label className="space-y-1">
            <span className="text-[11px] text-slate-400">Kanal (1–16)</span>
            <input
              type="number"
              min={1}
              max={16}
              value={servoChannel}
              onChange={(e) => setServoChannel(Number(e.target.value))}
              className="w-full rounded-md border border-slate-700 bg-[#090c11] px-2 py-1.5 font-mono text-xs text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-slate-400">PWM (µs)</span>
            <input
              type="number"
              min={500}
              max={2500}
              step={50}
              value={servoPwm}
              onChange={(e) => setServoPwm(Number(e.target.value))}
              className="w-full rounded-md border border-slate-700 bg-[#090c11] px-2 py-1.5 font-mono text-xs text-white"
            />
          </label>
        </div>
        <button
          type="button"
          disabled={!liveReady || commandBusy}
          onClick={() => onRequestServo(servoChannel, servoPwm)}
          className="mt-2.5 w-full rounded-lg bg-[#d95926] py-2 text-xs font-bold uppercase tracking-wider text-white transition-colors hover:bg-[#ea6a36] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Yükü Bırak / Servoyu Tetikle
        </button>
      </div>

      {commandFeedback && (
        <div
          className={`rounded-lg border px-3 py-2 text-xs ${
            commandFeedback.tone === "ok"
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
              : "border-red-500/40 bg-red-500/15 text-red-200"
          }`}
        >
          {commandFeedback.text}
        </div>
      )}

      {/* GPS, Radyo ve Rüzgar Özet Kartları */}
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-lg border border-slate-700/50 bg-[#11161f] p-2.5">
          <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
            GPS
          </div>
          <div className="mt-0.5 text-xs font-bold text-white">
            {frame?.gps_fix_label ?? "—"}
          </div>
          <div className="mt-0.5 text-[10px] tabular-nums text-slate-400">
            {frame?.gps_sats !== undefined ? `${frame.gps_sats} uydu` : "—"}
            {frame?.gps_hdop !== undefined ? ` · H ${frame.gps_hdop.toFixed(2)}` : ""}
          </div>
        </div>
        <div className="rounded-lg border border-slate-700/50 bg-[#11161f] p-2.5">
          <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
            Telemetri
          </div>
          <div className="mt-0.5 text-xs font-bold tabular-nums text-white">
            {frame?.link_quality_pct !== undefined
              ? `%${frame.link_quality_pct}`
              : "—"}
          </div>
          <div className="mt-0.5 text-[10px] tabular-nums text-slate-400">
            RSSI {frame?.rssi ?? "—"}
          </div>
        </div>
        <div className="rounded-lg border border-slate-700/50 bg-[#11161f] p-2.5">
          <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
            Rüzgar
          </div>
          <div className="mt-0.5 text-xs font-bold tabular-nums text-white">
            {frame?.wind_speed_mps !== undefined
              ? `${frame.wind_speed_mps.toFixed(1)} m/s`
              : "—"}
          </div>
          <div className="mt-0.5 text-[10px] tabular-nums text-slate-400">
            {frame?.wind_dir_deg !== undefined
              ? `${Math.round(frame.wind_dir_deg)}° yön`
              : "—"}
          </div>
        </div>
      </div>
    </div>
  );
}
