"use client";

import { useEffect, useRef, useState } from "react";

type StreamSource = "usb" | "mjpeg" | "webrtc";

type Props = {
  open: boolean;
  onClose: () => void;
  lockElapsedS?: number;
  lockRunning?: boolean;
  targetTeamId?: number | null;
};

export default function VideoStreamPanel({
  open,
  onClose,
  lockElapsedS = 0,
  lockRunning = false,
  targetTeamId = null,
}: Props) {
  const [source, setSource] = useState<StreamSource>("usb");
  const [streamUrl, setStreamUrl] = useState("");
  const [activeUrl, setActiveUrl] = useState("");
  const [usbActive, setUsbActive] = useState(false);
  const [avReticle, setAvReticle] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  function teardownUsbTracks() {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }

  function stopUsb() {
    teardownUsbTracks();
    setUsbActive(false);
  }

  useEffect(() => {
    if (!open) {
      teardownUsbTracks();
    }
    return () => teardownUsbTracks();
  }, [open]);

  async function startUsb() {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Bu tarayıcı USB kamera erişimini desteklemiyor.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
      mediaStreamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
      setUsbActive(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Kamera açılamadı: ${err.message}`
          : "USB / FPV alıcı bulunamadı."
      );
    }
  }

  if (!open) return null;

  const lockComplete = lockElapsedS >= 4.0;
  const lockPct = Math.min(100, (lockElapsedS / 4.0) * 100);

  return (
    <div className="absolute bottom-4 left-4 z-20 w-[330px] overflow-hidden rounded-xl border border-slate-600/40 bg-[#0d121a]/95 shadow-2xl backdrop-blur">
      <div className="flex items-center justify-between gap-2 border-b border-slate-700/60 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-200">
          FPV / Kamera Akışı
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-pressed={avReticle}
            onClick={() => setAvReticle((v) => !v)}
            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold transition-colors ${
              avReticle
                ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                : "border-slate-700 bg-slate-800 text-slate-400 hover:text-white"
            }`}
          >
            AV Çerçeve
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="FPV panelini kapat"
            className="rounded px-1.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1 p-2">
        {(
          [
            ["usb", "USB Alıcı"],
            ["mjpeg", "MJPEG"],
            ["webrtc", "WebRTC"],
          ] as [StreamSource, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              stopUsb();
              setError(null);
              setSource(id);
            }}
            className={`rounded py-1 text-[10px] font-semibold uppercase tracking-wider ${
              source === id
                ? "bg-[#2965af] text-white"
                : "bg-slate-800 text-slate-400 hover:text-white"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="relative flex aspect-video items-center justify-center overflow-hidden bg-black">
        {source === "usb" && (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`h-full w-full object-cover ${usbActive ? "block" : "hidden"}`}
            />
            {!usbActive && (
              <button
                type="button"
                onClick={() => void startUsb()}
                className="relative z-10 rounded-lg bg-[#2965af] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3b82f6]"
              >
                USB / 5.8 GHz Alıcıyı Başlat
              </button>
            )}
          </>
        )}

        {source === "mjpeg" &&
          (activeUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={activeUrl}
              alt="MJPEG FPV akışı"
              className="h-full w-full object-cover"
              onError={() => setError("MJPEG akışı yüklenemedi.")}
            />
          ) : (
            <span className="px-4 text-center text-[11px] text-slate-500">
              Aşağıdan MJPEG akış URL&apos;si girin.
            </span>
          ))}

        {source === "webrtc" &&
          (activeUrl ? (
            <iframe
              src={activeUrl}
              title="WebRTC FPV akışı"
              allow="autoplay; fullscreen"
              className="h-full w-full border-0"
            />
          ) : (
            <span className="px-4 text-center text-[11px] text-slate-500">
              MediaMTX / WebRTC URL&apos;si girin.
            </span>
          ))}

        {/* AV Hedef Çerçevesi (50% × 80% + 4.0s Kilitlenme HUD) */}
        {avReticle && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center"
          >
            <div
              className={`relative h-[80%] w-[50%] rounded-sm border border-dashed ${
                lockComplete
                  ? "border-emerald-400 bg-emerald-500/10"
                  : lockRunning
                    ? "border-amber-400 bg-amber-500/10"
                    : "border-cyan-400/80"
              }`}
            >
              {/* Köşe nişangahları */}
              <span className="absolute -left-px -top-px h-3 w-3 border-l-2 border-t-2 border-white" />
              <span className="absolute -right-px -top-px h-3 w-3 border-r-2 border-t-2 border-white" />
              <span className="absolute -bottom-px -left-px h-3 w-3 border-b-2 border-l-2 border-white" />
              <span className="absolute -bottom-px -right-px h-3 w-3 border-b-2 border-r-2 border-white" />

              {/* Merkez artı */}
              <span className="absolute left-1/2 top-1/2 h-px w-4 -translate-x-1/2 -translate-y-1/2 bg-white/75" />
              <span className="absolute left-1/2 top-1/2 h-4 w-px -translate-x-1/2 -translate-y-1/2 bg-white/75" />

              <div className="absolute inset-x-1 top-1 flex items-center justify-between text-[9px] font-bold font-mono uppercase tracking-wider drop-shadow">
                <span className="rounded bg-black/60 px-1 text-cyan-200">
                  {targetTeamId !== null ? `AV #${targetTeamId}` : "AV ALANI"}
                </span>
                <span
                  className={`rounded bg-black/60 px-1 tabular-nums ${
                    lockComplete
                      ? "text-emerald-300"
                      : lockRunning
                        ? "text-amber-300"
                        : "text-slate-200"
                  }`}
                >
                  {lockComplete ? "KİLİTLİ!" : `${lockElapsedS.toFixed(1)}/4.0s`}
                </span>
              </div>

              <div className="absolute inset-x-2 bottom-1.5 h-1 overflow-hidden rounded-full bg-black/60">
                <div
                  className={`h-full transition-all duration-75 ${
                    lockComplete
                      ? "bg-emerald-400"
                      : lockRunning
                        ? "bg-amber-400"
                        : "bg-cyan-400"
                  }`}
                  style={{ width: `${lockPct}%` }}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {source !== "usb" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            setActiveUrl(streamUrl.trim());
          }}
          className="flex gap-1.5 p-2"
        >
          <input
            type="url"
            placeholder={
              source === "mjpeg"
                ? "http://127.0.0.1:8081/stream"
                : "http://127.0.0.1:8889/cam/"
            }
            value={streamUrl}
            onChange={(e) => setStreamUrl(e.target.value)}
            className="min-w-0 flex-1 rounded border border-slate-700 bg-[#090c11] px-2 py-1 font-mono text-[10px] text-white"
          />
          <button
            type="submit"
            className="rounded bg-[#2965af] px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-[#3b82f6]"
          >
            Aç
          </button>
        </form>
      )}

      {error && (
        <p className="border-t border-red-500/30 bg-red-500/15 px-3 py-1.5 text-[10px] text-red-200">
          {error}
        </p>
      )}
    </div>
  );
}
