"use client";

import { useRef, useState } from "react";
import { apiFetch, DEFAULT_HOME } from "../lib/config";
import type { HssStatus, HssZone, MapPoint } from "../lib/telemetry";

type Props = {
  zones: HssZone[];
  statuses: HssStatus[];
  onChangeZones: (next: HssZone[]) => void;
  armingHssMode: boolean;
  onToggleHssMode: () => void;
  fencePolygon: MapPoint[];
  onChangeFencePolygon: (next: MapPoint[]) => void;
  armingFenceMode: boolean;
  onToggleFenceMode: () => void;
  backendReachable: boolean;
  liveReady: boolean;
};

function parseHssJson(raw: unknown): HssZone[] {
  const timestamp = Date.now();
  const isTeknofestWrapper =
    raw !== null &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    Array.isArray((raw as Record<string, unknown>).hss_koordinat_bilgileri);

  if (isTeknofestWrapper) {
    const items = (raw as { hss_koordinat_bilgileri: unknown[] })
      .hss_koordinat_bilgileri;
    const zones: HssZone[] = [];
    items.forEach((entry, idx) => {
      if (!entry || typeof entry !== "object") return;
      const obj = entry as Record<string, unknown>;
      const lat_deg = Number(obj.hssEnlem);
      const lon_deg = Number(obj.hssBoylam);
      const radius_m = Number(obj.hssYaricap);
      if (
        !Number.isFinite(lat_deg) ||
        !Number.isFinite(lon_deg) ||
        !Number.isFinite(radius_m) ||
        lat_deg < -90 ||
        lat_deg > 90 ||
        lon_deg < -180 ||
        lon_deg > 180 ||
        radius_m <= 0
      ) {
        return;
      }
      const rawId = obj.id;
      const idLabel =
        typeof rawId === "number" || typeof rawId === "string"
          ? String(rawId)
          : String(idx + 1);
      zones.push({
        id: `hss-tk-${idLabel}-${timestamp}-${idx}`,
        name: `HSS-${idLabel}`,
        lat_deg,
        lon_deg,
        radius_m,
      });
    });
    if (zones.length === 0 && items.length > 0) {
      throw new Error("TEKNOFEST HSS kayıtlarında geçerli koordinat bulunamadı.");
    }
    return zones;
  }

  if (Array.isArray(raw)) {
    const zones: HssZone[] = [];
    raw.forEach((entry, idx) => {
      if (!entry || typeof entry !== "object") return;
      const obj = entry as Record<string, unknown>;
      const lat_deg = Number(obj.lat_deg);
      const lon_deg = Number(obj.lon_deg);
      const radius_m = Number(obj.radius_m);
      if (
        !Number.isFinite(lat_deg) ||
        !Number.isFinite(lon_deg) ||
        !Number.isFinite(radius_m) ||
        lat_deg < -90 ||
        lat_deg > 90 ||
        lon_deg < -180 ||
        lon_deg > 180 ||
        radius_m <= 0
      ) {
        return;
      }
      const id =
        typeof obj.id === "string" && obj.id.trim()
          ? obj.id.trim()
          : `hss-${timestamp}-${idx}`;
      const name =
        typeof obj.name === "string" && obj.name.trim()
          ? obj.name.trim()
          : `HSS-${idx + 1}`;
      zones.push({ id, name, lat_deg, lon_deg, radius_m });
    });
    if (zones.length === 0 && raw.length > 0) {
      throw new Error("JSON dizisinde geçerli HSS bölgesi bulunamadı.");
    }
    return zones;
  }

  throw new Error(
    "Desteklenmeyen JSON formatı. HssZone[] veya TEKNOFEST { hss_koordinat_bilgileri: [...] } bekleniyor."
  );
}

export default function GeofencePanel({
  zones,
  statuses,
  onChangeZones,
  armingHssMode,
  onToggleHssMode,
  fencePolygon,
  onChangeFencePolygon,
  armingFenceMode,
  onToggleFenceMode,
  backendReachable,
  liveReady,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("HSS Bölgesi");
  const [lat, setLat] = useState(DEFAULT_HOME.latitude.toFixed(5));
  const [lon, setLon] = useState((DEFAULT_HOME.longitude + 0.004).toFixed(5));
  const [radius, setRadius] = useState(120);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);
  const [fenceBusy, setFenceBusy] = useState(false);
  const [fenceFeedback, setFenceFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  async function handleUploadFence() {
    if (fencePolygon.length < 3 && zones.length === 0) {
      setFenceFeedback({
        tone: "err",
        text: "En az 3 köşeli poligon veya 1 HSS bölgesi tanımlayın.",
      });
      return;
    }
    setFenceBusy(true);
    setFenceFeedback(null);
    try {
      const res = await apiFetch("/fence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          polygon: fencePolygon,
          exclusions: zones.map(({ lat_deg, lon_deg, radius_m }) => ({
            lat_deg,
            lon_deg,
            radius_m,
          })),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
        );
      }
      setFenceFeedback({
        tone: "ok",
        text: `${data?.count ?? fencePolygon.length + zones.length} fence öğesi otopilota yüklendi.`,
      });
    } catch (err) {
      setFenceFeedback({
        tone: "err",
        text:
          err instanceof Error ? err.message : "Fence yüklenemedi.",
      });
    } finally {
      setFenceBusy(false);
    }
  }

  function addManual() {
    const latNum = Number(lat);
    const lonNum = Number(lon);
    if (!Number.isFinite(latNum) || !Number.isFinite(lonNum) || radius < 10) {
      setFeedback({
        tone: "err",
        text: "Geçerli enlem, boylam ve en az 10 m yarıçap girin.",
      });
      return;
    }
    onChangeZones([
      ...zones,
      {
        id: `hss-${Date.now()}`,
        name: name.trim() || `HSS-${zones.length + 1}`,
        lat_deg: latNum,
        lon_deg: lonNum,
        radius_m: radius,
      },
    ]);
    setFeedback({ tone: "ok", text: "HSS bölgesi eklendi." });
  }

  function loadTeknofestSample() {
    onChangeZones([
      {
        id: "hss-tk-1",
        name: "HSS-1 Kuzey",
        lat_deg: 39.7848,
        lon_deg: 32.8045,
        radius_m: 110,
      },
      {
        id: "hss-tk-2",
        name: "HSS-2 Güneydoğu",
        lat_deg: 39.7805,
        lon_deg: 32.8072,
        radius_m: 95,
      },
    ]);
    setFeedback({ tone: "ok", text: "2 örnek HSS bölgesi yüklendi." });
  }

  function handleExportJson() {
    const content = JSON.stringify(zones, null, 2);
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "semahan-hss.json";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setFeedback({ tone: "ok", text: `${zones.length} HSS bölgesi JSON olarak indirildi.` });
  }

  async function handleImportJson(file: File | undefined) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const nextZones = parseHssJson(parsed);
      onChangeZones(nextZones);
      setFeedback({
        tone: "ok",
        text: `${nextZones.length} HSS bölgesi içe aktarıldı.`,
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text:
          err instanceof Error ? err.message : "HSS JSON dosyası okunamadı.",
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-cyan-500/30 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-cyan-200">
            Dış Uçuş Alanı (Poligon Fence)
          </span>
          <span className="font-mono text-[10.5px] text-slate-400 tabular-nums">
            {fencePolygon.length} köşe
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={onToggleFenceMode}
            className={`rounded-md py-1.5 text-[11px] font-semibold transition-colors ${
              armingFenceMode
                ? "bg-cyan-600 text-white"
                : "border border-slate-700 bg-[#0b1017] text-slate-300 hover:text-white"
            }`}
          >
            {armingFenceMode ? "Çiziliyor…" : "Haritadan Çiz"}
          </button>
          <button
            type="button"
            disabled={fencePolygon.length === 0}
            onClick={() => onChangeFencePolygon(fencePolygon.slice(0, -1))}
            className="rounded-md border border-slate-700 bg-[#0b1017] py-1.5 text-[11px] text-slate-300 hover:text-white disabled:opacity-40"
          >
            Geri Al
          </button>
          <button
            type="button"
            disabled={fencePolygon.length === 0}
            onClick={() => {
              onChangeFencePolygon([]);
              setFenceFeedback(null);
            }}
            className="rounded-md border border-slate-700 bg-[#0b1017] py-1.5 text-[11px] text-slate-400 hover:bg-red-500/15 hover:text-red-300 disabled:opacity-40"
          >
            Temizle
          </button>
        </div>
        <button
          type="button"
          disabled={
            fenceBusy ||
            !backendReachable ||
            !liveReady ||
            (fencePolygon.length < 3 && zones.length === 0)
          }
          onClick={() => void handleUploadFence()}
          className="mt-2 w-full rounded-lg bg-cyan-600 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {fenceBusy ? "Yükleniyor…" : "Otopilota Fence Yükle"}
        </button>
        <p className="mt-1.5 text-[10.5px] text-slate-400">
          {fencePolygon.length < 3
            ? "Poligon fence için haritada en az 3 köşe işaretleyin."
            : "Tanımlı dış sınır + HSS çemberleri MAV_MISSION_TYPE_FENCE olarak yüklenir."}
        </p>
        {fenceFeedback && (
          <p
            className={`mt-2 rounded-md px-2.5 py-1.5 text-[11px] ${
              fenceFeedback.tone === "ok"
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-red-500/15 text-red-300"
            }`}
          >
            {fenceFeedback.text}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            HSS / Yasaklı Bölge ({zones.length})
          </span>
          <div className="flex items-center gap-1.5">
            {zones.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onChangeZones([]);
                  setFeedback(null);
                }}
                className="rounded-md px-2 py-1 text-[11px] text-slate-400 hover:bg-red-500/15 hover:text-red-300"
              >
                Temizle
              </button>
            )}
            <button
              type="button"
              onClick={onToggleHssMode}
              className={`rounded-md px-2 py-1 text-[11px] font-semibold ${
                armingHssMode
                  ? "bg-red-600 text-white"
                  : "border border-slate-700 bg-[#0b1017] text-slate-300 hover:text-white"
              }`}
            >
              {armingHssMode ? "Haritaya tıklayın…" : "Haritadan Ekle"}
            </button>
          </div>
        </div>

        <div className="space-y-1.5 rounded-lg border border-slate-700/40 bg-[#0b1017] p-2.5 text-xs">
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              aria-label="HSS bölge adı"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Bölge adı"
              className="rounded border border-slate-700 bg-[#090c11] px-2 py-1 text-xs text-white"
            />
            <label className="flex items-center justify-between gap-1 text-[11px] text-slate-400">
              <span>R (m)</span>
              <input
                type="number"
                aria-label="HSS yarıçapı (metre)"
                min={10}
                value={radius}
                onChange={(e) => setRadius(Number(e.target.value))}
                className="w-16 rounded border border-slate-700 bg-[#090c11] px-1.5 py-1 text-right font-mono text-white"
              />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              aria-label="HSS enlem"
              value={lat}
              onChange={(e) => setLat(e.target.value)}
              placeholder="Enlem"
              className="rounded border border-slate-700 bg-[#090c11] px-2 py-1 font-mono text-[11px] text-white"
            />
            <input
              type="text"
              aria-label="HSS boylam"
              value={lon}
              onChange={(e) => setLon(e.target.value)}
              placeholder="Boylam"
              className="rounded border border-slate-700 bg-[#090c11] px-2 py-1 font-mono text-[11px] text-white"
            />
          </div>
          <div className="grid grid-cols-2 gap-1.5 pt-1">
            <button
              type="button"
              onClick={addManual}
              className="rounded bg-[#2965af] py-1.5 text-[11px] font-semibold text-white hover:bg-[#3b82f6]"
            >
              Bölge Ekle
            </button>
            <button
              type="button"
              onClick={loadTeknofestSample}
              className="rounded border border-slate-600 bg-slate-800 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700"
            >
              Örnek HSS Yükle
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded border border-slate-700 bg-[#090c11] py-1.5 text-[11px] text-slate-300 hover:border-slate-500 hover:text-white"
            >
              JSON İçe Aktar
            </button>
            <button
              type="button"
              disabled={zones.length === 0}
              onClick={handleExportJson}
              className="rounded border border-slate-700 bg-[#090c11] py-1.5 text-[11px] text-slate-300 hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              JSON Dışa Aktar
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => void handleImportJson(e.target.files?.[0])}
          />
        </div>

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

        {zones.length === 0 ? (
          <p className="mt-3 text-center text-xs text-slate-400">
            Tanımlı yasaklı bölge yok.
          </p>
        ) : (
          <ul className="mt-3 space-y-1.5">
            {statuses.map(({ zone, clearance_m, status }) => (
              <li
                key={zone.id}
                className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                  status === "breach"
                    ? "border-red-500/60 bg-red-500/20 text-red-100"
                    : status === "warning"
                      ? "border-amber-500/50 bg-amber-500/15 text-amber-100"
                      : "border-slate-700/60 bg-[#0b1017] text-slate-200"
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold">{zone.name}</div>
                  <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                    R {zone.radius_m} m · {zone.lat_deg.toFixed(4)}, {zone.lon_deg.toFixed(4)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] tabular-nums">
                    {Number.isFinite(clearance_m)
                      ? status === "breach"
                        ? `${Math.abs(clearance_m)}m İÇİ`
                        : `${clearance_m}m`
                      : "—"}
                  </span>
                  <button
                    type="button"
                    aria-label={`${zone.name} sil`}
                    onClick={() =>
                      onChangeZones(zones.filter((z) => z.id !== zone.id))
                    }
                    className="rounded px-1 text-slate-400 hover:bg-red-500/20 hover:text-red-300"
                  >
                    ×
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
