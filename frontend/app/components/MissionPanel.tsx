"use client";

import { useRef } from "react";
import {
  computeRouteStats,
  exportQgcWpl110,
  generateLandingPattern,
  generateSurveyGrid,
  offsetToLatLon,
  parseQgcWpl110,
} from "../lib/geo";
import type { MapPoint, PlannedWaypoint, WaypointCommandType } from "../lib/telemetry";

type Props = {
  waypoints: PlannedWaypoint[];
  onChangeWaypoints: (next: PlannedWaypoint[]) => void;
  activeSeq: number | null;
  wpDistM?: number;
  home: MapPoint;
  fencePolygon: MapPoint[];
  liveReady: boolean;
  uploading: boolean;
  downloading: boolean;
  feedback: { tone: "ok" | "err"; text: string } | null;
  onFeedback: (fb: { tone: "ok" | "err"; text: string } | null) => void;
  onUpload: () => void;
  onDownload: () => void;
  onRequestClearVehicle: () => void;
};

const WP_TYPE_LABELS: Record<WaypointCommandType, string> = {
  WAYPOINT: "WP",
  TAKEOFF: "Kalkış",
  LOITER_UNLIM: "Loiter ∞",
  LOITER_TURNS: "Loiter Tur",
  DO_SET_SERVO: "Servo",
  LAND: "İniş",
  RTL: "RTL",
};

const WP_BADGE_COLORS: Record<WaypointCommandType, string> = {
  WAYPOINT: "bg-[#2965af]/30 text-sky-300 border-sky-500/40",
  TAKEOFF: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  LOITER_UNLIM: "bg-violet-500/20 text-violet-300 border-violet-500/40",
  LOITER_TURNS: "bg-purple-500/20 text-purple-300 border-purple-500/40",
  DO_SET_SERVO: "bg-orange-500/25 text-orange-300 border-orange-500/40",
  LAND: "bg-rose-500/20 text-rose-300 border-rose-500/40",
  RTL: "bg-red-500/25 text-red-300 border-red-500/40",
};

export default function MissionPanel({
  waypoints,
  onChangeWaypoints,
  activeSeq,
  wpDistM,
  home,
  fencePolygon,
  liveReady,
  uploading,
  downloading,
  feedback,
  onFeedback,
  onUpload,
  onDownload,
  onRequestClearVehicle,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stats = computeRouteStats(waypoints, 20);

  function applySurveyGrid() {
    const poly =
      fencePolygon.length >= 3
        ? fencePolygon
        : [
            offsetToLatLon(home, -150, -200),
            offsetToLatLon(home, -150, 200),
            offsetToLatLon(home, 150, 200),
            offsetToLatLon(home, 150, -200),
          ];
    const grid = generateSurveyGrid(poly, 60, 95);
    if (grid.length === 0) {
      onFeedback({
        tone: "err",
        text: "Alan tarama rotası üretilemedi (poligon çok dar).",
      });
      return;
    }
    onChangeWaypoints(grid);
    onFeedback({
      tone: "ok",
      text: `${grid.length} noktalı alan tarama (Grid, 60m) şablonu oluşturuldu.`,
    });
  }

  function applyLandingPattern() {
    const pattern = generateLandingPattern(home, 0, 80);
    onChangeWaypoints(pattern);
    onFeedback({
      tone: "ok",
      text: `${pattern.length} öğeli iniş yaklaşma deseni oluşturuldu.`,
    });
  }

  function updateWp(index: number, patch: Partial<PlannedWaypoint>) {
    onChangeWaypoints(
      waypoints.map((wp, i) => (i === index ? { ...wp, ...patch } : wp))
    );
    onFeedback(null);
  }

  function moveWp(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= waypoints.length) return;
    const copy = [...waypoints];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    onChangeWaypoints(copy);
    onFeedback(null);
  }

  function removeWp(index: number) {
    onChangeWaypoints(waypoints.filter((_, i) => i !== index));
    onFeedback(null);
  }

  function handleExport() {
    const content = exportQgcWpl110(waypoints, home);
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "semahan-gorev.waypoints";
    a.click();
    URL.revokeObjectURL(url);
    onFeedback({ tone: "ok", text: "QGC WPL 110 (.waypoints) indirildi." });
  }

  async function handleImport(file: File | undefined) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseQgcWpl110(text);
      onChangeWaypoints(parsed);
      onFeedback({ tone: "ok", text: `${parsed.length} görev öğesi içe aktarıldı.` });
    } catch (err) {
      onFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Dosya okunamadı.",
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Görev Planı ({waypoints.length})
          </span>
          <div className="flex items-center gap-2 text-[11px] tabular-nums text-slate-400">
            <span>{stats.totalDistanceM} m</span>
            <span>·</span>
            <span>~{stats.estimatedTimeS} sn</span>
            {waypoints.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onChangeWaypoints([]);
                  onFeedback(null);
                }}
                className="text-slate-400 hover:text-red-300"
              >
                Temizle
              </button>
            )}
          </div>
        </div>

        <div className="mb-2 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={applySurveyGrid}
            className="rounded-md border border-cyan-500/35 bg-cyan-500/10 py-1.5 text-[10.5px] font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/20"
          >
            Alan Tarama (Grid)
          </button>
          <button
            type="button"
            onClick={applyLandingPattern}
            className="rounded-md border border-rose-500/35 bg-rose-500/10 py-1.5 text-[10.5px] font-semibold text-rose-200 transition-colors hover:bg-rose-500/20"
          >
            İniş Deseni
          </button>
        </div>

        {waypoints.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-700 py-4 text-center text-xs text-slate-400">
            Haritada <strong className="text-slate-200">Waypoint</strong> modunu seçip tıklayın veya <strong className="text-slate-200">.waypoints</strong> dosyası yükleyin.
          </p>
        ) : (
          <ul className="cockpit-scroll max-h-64 space-y-2 overflow-y-auto pr-1">
            {waypoints.map((wp, i) => {
              const active = activeSeq !== null && activeSeq === i + 1;
              return (
                <li
                  key={i}
                  className={`rounded-lg border p-2 text-xs transition-colors ${
                    active
                      ? "border-[#3b82f6] bg-[#2965af]/15"
                      : "border-slate-700/60 bg-[#0b1017]"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border text-[10px] font-bold ${WP_BADGE_COLORS[wp.type]}`}
                    >
                      {i + 1}
                    </span>
                    <select
                      aria-label={`Görev noktası ${i + 1} tipi`}
                      value={wp.type}
                      onChange={(e) => {
                        const nextType = e.target.value as WaypointCommandType;
                        const patch: Partial<PlannedWaypoint> = { type: nextType };
                        if (nextType === "TAKEOFF" && !wp.pitch_deg) patch.pitch_deg = 15;
                        if ((nextType === "LOITER_UNLIM" || nextType === "LOITER_TURNS") && !wp.radius_m) patch.radius_m = 50;
                        if (nextType === "LOITER_TURNS" && !wp.turns) patch.turns = 2;
                        if (nextType === "DO_SET_SERVO") {
                          patch.servo_channel = wp.servo_channel ?? 9;
                          patch.pwm = wp.pwm ?? 1900;
                        }
                        updateWp(i, patch);
                      }}
                      className="flex-1 rounded border border-slate-700 bg-[#090c11] px-1.5 py-0.5 text-[11px] text-white"
                    >
                      {Object.entries(WP_TYPE_LABELS).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => moveWp(i, -1)}
                      disabled={i === 0}
                      aria-label="Yukarı taşı"
                      className="rounded px-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-30"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      onClick={() => moveWp(i, 1)}
                      disabled={i === waypoints.length - 1}
                      aria-label="Aşağı taşı"
                      className="rounded px-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-30"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      onClick={() => removeWp(i)}
                      aria-label={`Waypoint ${i + 1} sil`}
                      className="rounded px-1 text-slate-400 hover:bg-red-500/20 hover:text-red-300"
                    >
                      ×
                    </button>
                  </div>

                  {wp.type === "DO_SET_SERVO" ? (
                    <div className="mt-1.5 grid grid-cols-2 gap-1.5 text-[11px]">
                      <label className="flex items-center justify-between gap-1 text-slate-400">
                        <span>CH</span>
                        <input
                          type="number"
                          min={1}
                          max={16}
                          value={wp.servo_channel ?? 9}
                          onChange={(e) =>
                            updateWp(i, { servo_channel: Number(e.target.value) })
                          }
                          className="w-14 rounded border border-slate-700 bg-[#090c11] px-1 py-0.5 text-right font-mono text-white"
                        />
                      </label>
                      <label className="flex items-center justify-between gap-1 text-slate-400">
                        <span>PWM</span>
                        <input
                          type="number"
                          min={500}
                          max={2500}
                          value={wp.pwm ?? 1900}
                          onChange={(e) =>
                            updateWp(i, { pwm: Number(e.target.value) })
                          }
                          className="w-16 rounded border border-slate-700 bg-[#090c11] px-1 py-0.5 text-right font-mono text-white"
                        />
                      </label>
                    </div>
                  ) : (
                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                        {wp.lat_deg.toFixed(5)}, {wp.lon_deg.toFixed(5)}
                      </span>
                      <label className="flex items-center gap-1 text-slate-400">
                        <span>İrtifa</span>
                        <input
                          type="number"
                          value={wp.alt_m}
                          onChange={(e) =>
                            updateWp(i, { alt_m: Number(e.target.value) })
                          }
                          className="w-14 rounded border border-slate-700 bg-[#090c11] px-1 py-0.5 text-right font-mono text-white"
                        />
                        <span>m</span>
                      </label>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!liveReady || uploading || waypoints.length === 0}
            onClick={onUpload}
            className="rounded-lg bg-[#2965af] py-2 text-xs font-semibold text-white hover:bg-[#3b82f6] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {uploading ? "Yükleniyor…" : "Araca Yükle"}
          </button>
          <button
            type="button"
            disabled={!liveReady || downloading}
            onClick={onDownload}
            className="rounded-lg border border-slate-600 bg-slate-800 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {downloading ? "Okunuyor…" : "Araçtan Oku"}
          </button>
        </div>

        <div className="mt-2 grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="rounded-md border border-slate-700 bg-[#0b1017] py-1.5 text-[11px] text-slate-300 hover:border-slate-500 hover:text-white"
          >
            İçe Aktar
          </button>
          <button
            type="button"
            disabled={waypoints.length === 0}
            onClick={handleExport}
            className="rounded-md border border-slate-700 bg-[#0b1017] py-1.5 text-[11px] text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-40"
          >
            Dışa Aktar
          </button>
          <button
            type="button"
            disabled={!liveReady}
            onClick={onRequestClearVehicle}
            className="rounded-md border border-red-500/35 bg-red-500/10 py-1.5 text-[11px] text-red-300 hover:bg-red-500/20 disabled:opacity-40"
          >
            Araçta Sil
          </button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".waypoints,.txt"
          className="hidden"
          onChange={(e) => void handleImport(e.target.files?.[0])}
        />

        {activeSeq !== null && (
          <p className="mt-2 text-[11px] text-sky-300 tabular-nums">
            Aktif hedef: WP {activeSeq}
            {wpDistM !== undefined ? ` — ${wpDistM.toFixed(0)} m kaldı` : ""}
          </p>
        )}

        {feedback && (
          <p
            className={`mt-2 rounded-md px-2.5 py-1.5 text-[11px] ${
              feedback.tone === "ok"
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-red-500/15 text-red-300"
            }`}
          >
            {feedback.text}
          </p>
        )}
      </div>
    </div>
  );
}
