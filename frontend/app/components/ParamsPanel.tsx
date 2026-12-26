"use client";

import { useMemo, useState } from "react";
import { apiFetch } from "../lib/config";
import type { AutopilotParam } from "../lib/telemetry";

type Props = {
  liveReady: boolean;
  backendReachable: boolean;
};

const IMPORTANT_PREFIXES = [
  "RTL_ALTITUDE",
  "AIRSPEED_",
  "BATT_",
  "FENCE_",
  "WP_",
  "LIM_",
  "PTCH_",
  "SERVO9_",
];

function isImportantParam(name: string): boolean {
  const upper = name.toUpperCase();
  return IMPORTANT_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

export default function ParamsPanel({ liveReady, backendReachable }: Props) {
  const [params, setParams] = useState<AutopilotParam[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [onlyImportant, setOnlyImportant] = useState(false);
  const [loading, setLoading] = useState(false);
  const [savingName, setSavingName] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toUpperCase();
    return params.filter((p) => {
      if (onlyImportant && !isImportantParam(p.name)) return false;
      if (q && !p.name.toUpperCase().includes(q)) return false;
      return true;
    });
  }, [params, search, onlyImportant]);

  async function handleFetchParams() {
    setLoading(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/params");
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
        );
      }
      const list: AutopilotParam[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.params)
          ? data.params
          : [];
      setParams(list);
      const nextDrafts: Record<string, string> = {};
      for (const p of list) {
        nextDrafts[p.name] = String(p.value);
      }
      setDrafts(nextDrafts);
      setFeedback({
        tone: "ok",
        text: `${list.length} otopilot parametresi okundu.`,
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text:
          err instanceof Error ? err.message : "Parametreler okunamadı.",
      });
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveParam(param: AutopilotParam) {
    const raw = drafts[param.name] ?? String(param.value);
    const val = Number(raw);
    if (!Number.isFinite(val)) {
      setFeedback({
        tone: "err",
        text: `${param.name} için geçerli sayısal değer girin.`,
      });
      return;
    }
    setSavingName(param.name);
    setFeedback(null);
    try {
      const res = await apiFetch("/params", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: param.name,
          value: val,
          param_type: param.param_type,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
        );
      }
      const savedVal =
        typeof data?.value === "number" ? data.value : val;
      setParams((prev) =>
        prev.map((item) =>
          item.name === param.name ? { ...item, value: savedVal } : item
        )
      );
      setDrafts((prev) => ({ ...prev, [param.name]: String(savedVal) }));
      setFeedback({
        tone: "ok",
        text: `${param.name} = ${savedVal} kaydedildi.`,
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text:
          err instanceof Error
            ? err.message
            : `${param.name} kaydedilemedi.`,
      });
    } finally {
      setSavingName(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-slate-700/50 bg-[#11161f] p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Otopilot Parametreleri ({filtered.length}/{params.length})
          </span>
          <button
            type="button"
            disabled={!backendReachable || !liveReady || loading}
            onClick={() => void handleFetchParams()}
            className="rounded-md bg-[#2965af] px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#3b82f6] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {loading ? "Okunuyor…" : "Parametreleri Oku"}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="search"
            aria-label="Parametre ara"
            placeholder="Ara (ör. RTL_ALTITUDE, BATT_)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#090c11] px-2.5 py-1.5 font-mono text-[11px] text-white placeholder:text-slate-600 focus:border-[#3b82f6] focus:outline-none"
          />
          <button
            type="button"
            aria-pressed={onlyImportant}
            onClick={() => setOnlyImportant((v) => !v)}
            className={`shrink-0 rounded-md border px-2 py-1.5 text-[10.5px] font-semibold transition-colors ${
              onlyImportant
                ? "border-[#3b82f6] bg-[#2965af]/30 text-sky-200"
                : "border-slate-700 bg-[#0b1017] text-slate-400 hover:text-white"
            }`}
          >
            Önemli İHA
          </button>
        </div>

        {!liveReady && (
          <p className="mt-2 text-[11px] text-slate-400">
            Parametre okumak ve yazmak için backend üzerinden canlı araç bağlantısı gerekir.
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

        {params.length === 0 ? (
          <p className="mt-3 rounded-lg border border-dashed border-slate-700 py-5 text-center text-xs text-slate-400">
            Henüz parametre yüklenmedi. Yukarıdaki <strong className="text-slate-200">Parametreleri Oku</strong> düğmesine tıklayın.
          </p>
        ) : filtered.length === 0 ? (
          <p className="mt-3 rounded-lg border border-dashed border-slate-700 py-4 text-center text-xs text-slate-400">
            Filtreye uyan parametre bulunamadı.
          </p>
        ) : (
          <ul className="cockpit-scroll mt-3 max-h-80 space-y-1.5 overflow-y-auto pr-1">
            {filtered.map((param) => {
              const draft = drafts[param.name] ?? String(param.value);
              const dirty = draft !== String(param.value);
              const saving = savingName === param.name;
              return (
                <li
                  key={param.name}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-700/60 bg-[#0b1017] px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[11px] font-semibold text-slate-100">
                      {param.name}
                    </div>
                    <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                      Mevcut: {param.value}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <input
                      type="number"
                      step="any"
                      aria-label={`${param.name} değeri`}
                      value={draft}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [param.name]: e.target.value,
                        }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleSaveParam(param);
                        }
                      }}
                      className={`w-20 rounded border px-1.5 py-1 text-right font-mono text-[11px] tabular-nums text-white focus:border-[#3b82f6] focus:outline-none ${
                        dirty
                          ? "border-amber-500/60 bg-amber-950/20"
                          : "border-slate-700 bg-[#090c11]"
                      }`}
                    />
                    <button
                      type="button"
                      disabled={!backendReachable || !liveReady || saving}
                      onClick={() => void handleSaveParam(param)}
                      className="rounded border border-sky-500/40 bg-[#2965af]/30 px-2 py-1 text-[10.5px] font-semibold text-sky-200 transition-colors hover:bg-[#2965af]/60 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {saving ? "…" : "Kaydet"}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
