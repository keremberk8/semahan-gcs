"use client";

import type { ReleaseInputs, ReleaseSolution } from "../lib/release";
import type { MapPoint } from "../lib/telemetry";

type Props = {
  target: MapPoint | null;
  releasePoint: MapPoint | null;
  release: ReleaseInputs;
  solution: ReleaseSolution | null;
  releaseDistM: number;
  armingTargetMode: boolean;
  onToggleTargetMode: () => void;
  onChangeRelease: (next: ReleaseInputs) => void;
  onUseCurrent: () => void;
  hasFrame: boolean;
  onAddDropToMission: () => void;
};

function NumRow({
  label,
  value,
  step = 1,
  onChange,
}: {
  label: string;
  value: number;
  step?: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-xs text-slate-400">
      <span>{label}</span>
      <input
        type="number"
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-20 rounded border border-slate-700 bg-[#090c11] px-2 py-1 text-right font-mono text-xs tabular-nums text-white"
      />
    </label>
  );
}

export default function PayloadReleasePanel({
  target,
  releasePoint,
  release,
  solution,
  releaseDistM,
  armingTargetMode,
  onToggleTargetMode,
  onChangeRelease,
  onUseCurrent,
  hasFrame,
  onAddDropToMission,
}: Props) {
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Faydalı Yük Bırakma Hesaplayıcı
          </span>
          <button
            type="button"
            onClick={onToggleTargetMode}
            className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
              armingTargetMode
                ? "bg-[#d95926] text-white"
                : "border border-slate-700 bg-[#0b1017] text-slate-300 hover:text-white"
            }`}
          >
            {armingTargetMode ? "Haritaya tıklayın…" : "Hedef Seç"}
          </button>
        </div>

        {target ? (
          <p className="mb-2.5 font-mono text-[11px] tabular-nums text-slate-400">
            Hedef: {target.lat_deg.toFixed(5)}, {target.lon_deg.toFixed(5)}
          </p>
        ) : (
          <p className="mb-2.5 text-xs text-slate-400">
            Bırakma noktasını görmek için haritada hedef belirleyin.
          </p>
        )}

        <div className="space-y-1.5">
          <NumRow
            label="Yer hızı (m/s)"
            value={release.groundspeed_mps}
            step={0.5}
            onChange={(v) => onChangeRelease({ ...release, groundspeed_mps: v })}
          />
          <NumRow
            label="İrtifa (m)"
            value={release.altitude_m}
            step={1}
            onChange={(v) => onChangeRelease({ ...release, altitude_m: v })}
          />
          <NumRow
            label="Yaklaşma açısı (°)"
            value={release.heading_deg}
            step={1}
            onChange={(v) => onChangeRelease({ ...release, heading_deg: v })}
          />
          <NumRow
            label="Rüzgar hızı (m/s)"
            value={release.wind_speed_mps}
            step={0.5}
            onChange={(v) => onChangeRelease({ ...release, wind_speed_mps: v })}
          />
          <NumRow
            label="Rüzgar geliş yönü (°)"
            value={release.wind_from_deg}
            step={1}
            onChange={(v) => onChangeRelease({ ...release, wind_from_deg: v })}
          />
        </div>

        <label className="mt-3 flex cursor-pointer items-center justify-between rounded-lg border border-slate-700/60 bg-[#0b1017] px-2.5 py-2 text-xs text-slate-200">
          <span>Hava Direnci (3B RK4 Drag) Modeli</span>
          <input
            type="checkbox"
            checked={release.use_drag}
            onChange={(e) =>
              onChangeRelease({ ...release, use_drag: e.target.checked })
            }
            className="h-4 w-4 rounded border-slate-600 bg-slate-900"
          />
        </label>

        {release.use_drag && (
          <div className="mt-2 space-y-1.5 rounded-lg border border-slate-700/40 bg-[#0b1017]/60 p-2.5">
            <NumRow
              label="Yük kütlesi (kg)"
              value={release.mass_kg}
              step={0.1}
              onChange={(v) => onChangeRelease({ ...release, mass_kg: v })}
            />
            <NumRow
              label="Sürtünme kats. (Cd)"
              value={release.cd}
              step={0.05}
              onChange={(v) => onChangeRelease({ ...release, cd: v })}
            />
            <NumRow
              label="Kesit alanı (m²)"
              value={release.area_m2}
              step={0.005}
              onChange={(v) => onChangeRelease({ ...release, area_m2: v })}
            />
          </div>
        )}

        <button
          type="button"
          disabled={!hasFrame}
          onClick={onUseCurrent}
          className="mt-2.5 w-full rounded-lg border border-slate-600 bg-slate-800/80 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Anlık Telemetriyi (Rüzgar Dahil) Kullan
        </button>

        {solution && (
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-slate-700/60 pt-2.5 text-[11px] tabular-nums">
            <dt className="text-slate-400">Model</dt>
            <dd className="text-right font-medium text-sky-300">
              {solution.model === "drag" ? "3B RK4 Drag" : "1. Derece Vakum"}
            </dd>
            <dt className="text-slate-400">Düşüş süresi</dt>
            <dd className="text-right text-white">{solution.fall_time_s.toFixed(2)} s</dd>
            <dt className="text-slate-400">İleri sürüklenme</dt>
            <dd className="text-right text-white">{solution.forward_carry_m.toFixed(1)} m</dd>
            <dt className="text-slate-400">Rüzgar sapması</dt>
            <dd className="text-right text-white">{solution.wind_drift_m.toFixed(1)} m</dd>
            <dt className="text-slate-400">Çarpma hızı</dt>
            <dd className="text-right text-white">{solution.impact_speed_mps.toFixed(1)} m/s</dd>
            <dt className="font-semibold text-orange-400">Bırakma mesafesi</dt>
            <dd className="text-right font-bold text-orange-400">
              {releaseDistM.toFixed(1)} m önce
            </dd>
          </dl>
        )}

        <button
          type="button"
          disabled={!releasePoint}
          onClick={onAddDropToMission}
          className="mt-3 w-full rounded-lg bg-[#d95926] py-2 text-xs font-semibold text-white hover:bg-[#ea6a36] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Bırakma Noktasını + Servo Komutunu Göreve Ekle
        </button>
      </div>
    </div>
  );
}
