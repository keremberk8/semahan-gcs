"use client";

import { useId, useMemo, useState } from "react";
import { apiFetch, DEFAULT_HOME } from "../lib/config";
import { bearingDeg, haversineDistanceM } from "../lib/geo";
import type {
  LockEvent,
  QrEvent,
  RivalUav,
  TelemetryFrame,
} from "../lib/telemetry";

type Props = {
  frame: TelemetryFrame | null;
  position: { lon: number; lat: number; hdg: number } | null;
  rivals: RivalUav[];
  demoRivalsEnabled: boolean;
  demoRivalsLocal: boolean;
  onDemoRivalsToggle: (next: boolean) => Promise<void>;
  backendReachable: boolean;
  liveReady: boolean;
  serverUrl: string;
  teamNumber: number;
  onServerUrlChange: (url: string) => void;
  onTeamNumberChange: (n: number) => void;
  lockElapsedS: number;
  lockRunning: boolean;
  onToggleLock: () => void;
  onResetLock: () => void;
  selectedTargetTeamId: number | null;
  onSelectTargetTeamId: (teamId: number | null) => void;
  onTrackRival: (rival: RivalUav) => void;
  lockEvents: LockEvent[];
  qrEvents: QrEvent[];
  onRefreshStatus: () => void;
  onAppendLocalQrEvent: (ev: QrEvent) => void;
};

export default function CompetitionPanel({
  frame,
  position,
  rivals,
  demoRivalsEnabled,
  demoRivalsLocal,
  onDemoRivalsToggle,
  backendReachable,
  liveReady,
  serverUrl,
  teamNumber,
  onServerUrlChange,
  onTeamNumberChange,
  lockElapsedS,
  lockRunning,
  onToggleLock,
  onResetLock,
  selectedTargetTeamId,
  onSelectTargetTeamId,
  onTrackRival,
  lockEvents,
  qrEvents,
  onRefreshStatus,
  onAppendLocalQrEvent,
}: Props) {
  const radarHeadingId = useId();
  const [qrInput, setQrInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  const ownPos = useMemo(
    () =>
      position
        ? { lat_deg: position.lat, lon_deg: position.lon }
        : { lat_deg: DEFAULT_HOME.latitude, lon_deg: DEFAULT_HOME.longitude },
    [position]
  );

  const ownAlt = frame?.alt_m ?? 0;

  const sortedRivals = useMemo(() => {
    return [...rivals]
      .map((r) => ({
        rival: r,
        distM: haversineDistanceM(ownPos, {
          lat_deg: r.lat_deg,
          lon_deg: r.lon_deg,
        }),
        dAltM: r.alt_m - ownAlt,
        brgDeg: bearingDeg(ownPos, {
          lat_deg: r.lat_deg,
          lon_deg: r.lon_deg,
        }),
      }))
      .sort((a, b) => a.distM - b.distM);
  }, [rivals, ownPos, ownAlt]);

  async function handleSaveConfig() {
    setBusy(true);
    setFeedback(null);
    if (!backendReachable) {
      setFeedback({
        tone: "ok",
        text: `Yerel ayarlar güncellendi (Takım #${teamNumber}). Backend bağlanınca gönderilebilir.`,
      });
      setBusy(false);
      return;
    }
    try {
      const res = await apiFetch("/competition/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          server_url: serverUrl.trim(),
          team_number: teamNumber,
          enabled: Boolean(serverUrl.trim()),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
        );
      }
      setFeedback({
        tone: "ok",
        text: `Yarışma yapılandırması kaydedildi (Takım #${teamNumber}).`,
      });
      onRefreshStatus();
    } catch (err) {
      setFeedback({
        tone: "err",
        text:
          err instanceof Error
            ? err.message
            : "Yarışma yapılandırması kaydedilemedi.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSendQr() {
    const text = qrInput.trim();
    if (!text) {
      setFeedback({ tone: "err", text: "QR metni boş olamaz." });
      return;
    }
    setBusy(true);
    setFeedback(null);
    if (!backendReachable) {
      onAppendLocalQrEvent({
        id: Date.now(),
        time_iso: new Date().toISOString(),
        text,
      });
      setQrInput("");
      setFeedback({
        tone: "ok",
        text: `QR kaydı yerel listeye eklendi: ${text}`,
      });
      setBusy(false);
      return;
    }
    try {
      const res = await apiFetch("/competition/qr-event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
        );
      }
      setQrInput("");
      setFeedback({ tone: "ok", text: `Kamikaze QR kaydedildi: ${text}` });
      onRefreshStatus();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "QR gönderilemedi.",
      });
    } finally {
      setBusy(false);
    }
  }

  const lockPct = Math.min(100, (lockElapsedS / 4.0) * 100);
  const lockComplete = lockElapsedS >= 4.0;

  return (
    <div className="space-y-3">
      {/* Yarışma Sunucu Ayarları */}
      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Savaşan İHA Sunucusu
          </span>
          <span className="font-mono text-[10px] text-slate-400">
            Takım #{teamNumber}
          </span>
        </div>
        <div className="space-y-2 text-xs">
          <input
            type="url"
            aria-label="Yarışma sunucu URL"
            placeholder="http://10.0.0.10:8080"
            value={serverUrl}
            onChange={(e) => onServerUrlChange(e.target.value)}
            className="w-full rounded-md border border-slate-700 bg-[#090c11] px-2.5 py-1.5 font-mono text-[11px] text-white placeholder:text-slate-600 focus:border-[#3b82f6] focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <span>Takım No</span>
              <input
                type="number"
                min={1}
                max={999}
                value={teamNumber}
                onChange={(e) =>
                  onTeamNumberChange(Math.max(1, Number(e.target.value) || 1))
                }
                className="w-16 rounded border border-slate-700 bg-[#090c11] px-2 py-1 text-right font-mono text-[11px] text-white"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveConfig()}
              className="flex-1 rounded-md bg-[#2965af] py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#3b82f6] disabled:opacity-40"
            >
              Kaydet
            </button>
          </div>
          <button
            type="button"
            aria-pressed={demoRivalsEnabled}
            onClick={() => void onDemoRivalsToggle(!demoRivalsEnabled)}
            className={`w-full rounded-md border py-1.5 text-[11px] font-semibold transition-colors ${
              demoRivalsEnabled
                ? "border-amber-500/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                : "border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700"
            }`}
          >
            {demoRivalsEnabled
              ? "Demo Rakip İHA'lar: AÇIK"
              : "Demo Rakip İHA'lar"}
          </button>
          {demoRivalsLocal && demoRivalsEnabled && (
            <p className="text-[10.5px] text-amber-300/90">
              Backend çevrimdışı — yerel simülasyon rakipleri gösteriliyor (Ankara Gölbaşı).
            </p>
          )}
        </div>
      </div>

      {/* Rakip İHA Radar Tablosu */}
      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between">
          <h2
            id={radarHeadingId}
            className="text-xs font-semibold uppercase tracking-wider text-slate-300"
          >
            Rakip İHA Radar ({sortedRivals.length})
          </h2>
          <span className="text-[10px] text-slate-500">Mesafeye göre</span>
        </div>

        {sortedRivals.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-700 py-4 text-center text-xs text-slate-400">
            Rakip İHA verisi yok. Test için <strong className="text-slate-200">Demo Rakip İHA&apos;lar</strong> düğmesini açın.
          </p>
        ) : (
          <div
            role="region"
            tabIndex={0}
            aria-labelledby={radarHeadingId}
            className="cockpit-scroll max-h-48 overflow-auto rounded-lg border border-slate-700/60 bg-[#0b1017]"
          >
            <table className="w-full border-separate border-spacing-0 text-[11px] tabular-nums">
              <thead className="sticky top-0 z-10 bg-[#171e29] text-[10px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th scope="col" className="px-2 py-1.5 text-left font-semibold">
                    Takım
                  </th>
                  <th scope="col" className="px-1.5 py-1.5 text-right font-semibold">
                    Mesafe
                  </th>
                  <th scope="col" className="px-1.5 py-1.5 text-right font-semibold">
                    ΔAlt
                  </th>
                  <th scope="col" className="px-1.5 py-1.5 text-right font-semibold">
                    Yön
                  </th>
                  <th scope="col" className="px-2 py-1.5 text-right font-semibold">
                    Takip
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedRivals.map(({ rival, distM, dAltM, brgDeg }) => {
                  const selected = selectedTargetTeamId === rival.team_id;
                  return (
                    <tr
                      key={rival.team_id}
                      onClick={() => onSelectTargetTeamId(rival.team_id)}
                      className={`cursor-pointer border-t border-slate-800 transition-colors ${
                        selected
                          ? "bg-amber-500/15 text-amber-100"
                          : "hover:bg-slate-800/60 text-slate-200"
                      }`}
                    >
                      <th
                        scope="row"
                        className="whitespace-nowrap px-2 py-1.5 text-left font-mono font-bold text-amber-300"
                      >
                        #{rival.team_id}
                      </th>
                      <td className="whitespace-nowrap px-1.5 py-1.5 text-right font-mono">
                        {Math.round(distM)} m
                      </td>
                      <td className="whitespace-nowrap px-1.5 py-1.5 text-right font-mono">
                        {dAltM >= 0 ? "+" : ""}
                        {Math.round(dAltM)} m
                      </td>
                      <td className="whitespace-nowrap px-1.5 py-1.5 text-right font-mono">
                        {Math.round(brgDeg)}°
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectTargetTeamId(rival.team_id);
                            onTrackRival(rival);
                          }}
                          title={
                            liveReady
                              ? "GUIDED modda hedefe yönel"
                              : "Hedefi haritada seç"
                          }
                          className="rounded bg-emerald-600/80 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-500"
                        >
                          Takip
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 4.0 sn Kilitlenme Sayacı */}
      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Kilitlenme Sayacı (4.0 sn)
          </span>
          <span
            className={`font-mono text-xs font-bold tabular-nums ${
              lockComplete
                ? "text-emerald-300"
                : lockRunning
                  ? "text-amber-300"
                  : "text-slate-300"
            }`}
          >
            {lockElapsedS.toFixed(2)} / 4.00 sn
          </span>
        </div>

        <div className="mb-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
          <div
            className={`h-full transition-all duration-75 ${
              lockComplete
                ? "bg-emerald-400"
                : lockRunning
                  ? "bg-amber-400"
                  : "bg-[#3b82f6]"
            }`}
            style={{ width: `${lockPct}%` }}
          />
        </div>

        <div className="mb-2 flex items-center gap-2 text-[11px]">
          <span className="text-slate-400">Hedef Takım:</span>
          <select
            aria-label="Kilitlenme hedef takımı"
            value={selectedTargetTeamId ?? ""}
            onChange={(e) =>
              onSelectTargetTeamId(
                e.target.value ? Number(e.target.value) : null
              )
            }
            className="flex-1 rounded border border-slate-700 bg-[#090c11] px-2 py-1 font-mono text-[11px] text-white"
          >
            <option value="">Seçilmedi</option>
            {rivals.map((r) => (
              <option key={r.team_id} value={r.team_id}>
                Takım #{r.team_id}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onToggleLock}
            className={`rounded-md py-1.5 text-xs font-bold transition-colors ${
              lockRunning
                ? "bg-amber-600 text-white hover:bg-amber-500"
                : "bg-emerald-600 text-white hover:bg-emerald-500"
            }`}
          >
            {lockRunning ? "Duraklat" : lockComplete ? "Yeniden Başlat" : "Başlat"}
          </button>
          <button
            type="button"
            onClick={onResetLock}
            className="rounded-md border border-slate-600 bg-slate-800 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
          >
            Sıfırla
          </button>
        </div>
        {lockComplete && (
          <p className="mt-2 rounded bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-300">
            KİLİTLENME TAMAMLANDI! (4.0 sn kaydedildi)
          </p>
        )}
      </div>

      {/* Kamikaze QR */}
      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Kamikaze QR
          </span>
          <span className="text-[10px] text-slate-500">POST /competition/qr-event</span>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSendQr();
          }}
          className="flex gap-1.5"
        >
          <input
            type="text"
            aria-label="Kamikaze QR metni"
            placeholder="QR içeriği (ör. TEKNOFEST-2026)"
            value={qrInput}
            onChange={(e) => setQrInput(e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#090c11] px-2.5 py-1.5 font-mono text-[11px] text-white placeholder:text-slate-600 focus:border-[#3b82f6] focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy}
            className="shrink-0 rounded-md bg-[#d95926] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#ea6a36] disabled:opacity-40"
          >
            Gönder
          </button>
        </form>
      </div>

      {feedback && (
        <p
          className={`rounded-md px-2.5 py-1.5 text-[11px] ${
            feedback.tone === "ok"
              ? "bg-emerald-500/15 text-emerald-300"
              : "bg-red-500/15 text-red-300"
          }`}
        >
          {feedback.text}
        </p>
      )}

      {/* Son Kilitlenme & QR Kayıtları */}
      {(lockEvents.length > 0 || qrEvents.length > 0) && (
        <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3 text-[11px]">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Son Olaylar
          </div>
          <ul className="cockpit-scroll max-h-28 space-y-1 overflow-y-auto font-mono text-[10.5px] text-slate-300">
            {lockEvents.slice(0, 5).map((ev, idx) => (
              <li
                key={`lock-${ev.id ?? idx}`}
                className="flex items-center justify-between gap-2 rounded bg-[#0b1017] px-2 py-1"
              >
                <span className="text-emerald-300">
                  KİLİT #{ev.target_team_id}
                </span>
                <span className="text-slate-400 tabular-nums">
                  {ev.duration_s.toFixed(1)} sn
                </span>
              </li>
            ))}
            {qrEvents.slice(0, 5).map((ev, idx) => (
              <li
                key={`qr-${ev.id ?? idx}`}
                className="flex items-center justify-between gap-2 rounded bg-[#0b1017] px-2 py-1"
              >
                <span className="truncate text-orange-300">QR: {ev.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
