"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  apiFetch,
  getBackendHttpUrl,
  getCustomBackendUrl,
  getTeamPin,
  setCustomBackendUrl,
  setTeamPin,
} from "../lib/config";
import {
  isUsbOtgAvailable,
  listUsbDevices,
  type UsbDeviceInfo,
} from "../lib/mavlinkWeb";
import type { ConnectionStatus, SerialPortInfo } from "../lib/telemetry";

type PresetId = "udp" | "serial" | "tcp" | "custom" | "usb";

type Props = {
  open: boolean;
  onClose: () => void;
  connectionStatus: ConnectionStatus | null;
  onStatusChange: (status: ConnectionStatus | null) => void;
  customTileUrl: string;
  onCustomTileUrlChange: (url: string) => void;
  soundEnabled: boolean;
  onSoundEnabledChange: (enabled: boolean) => void;
  backendReachable: boolean;
  onBackendUrlUpdated: () => void;
  usbConnected: boolean;
  usbInfo: string | null;
  onConnectUsb: (deviceId: number | undefined, baudRate: number) => Promise<void>;
  onDisconnectUsb: () => Promise<void>;
};

const BAUD_RATES = [57600, 115200, 230400, 921600];

export default function ConnectionDialog({
  open,
  onClose,
  connectionStatus,
  onStatusChange,
  customTileUrl,
  onCustomTileUrlChange,
  soundEnabled,
  onSoundEnabledChange,
  backendReachable,
  onBackendUrlUpdated,
  usbConnected,
  usbInfo,
  onConnectUsb,
  onDisconnectUsb,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const backendInputId = useId();
  const backendHelpId = useId();
  const teamPinInputId = useId();

  const [backendUrlInput, setBackendUrlInput] = useState("");
  const [activeBackendUrl, setActiveBackendUrl] = useState("");
  const [pinInput, setPinInput] = useState("");
  const [hasSavedPin, setHasSavedPin] = useState(false);
  const [backendPinEnabled, setBackendPinEnabled] = useState<boolean | null>(null);
  const [currentBackendPin, setCurrentBackendPin] = useState("");
  const [newBackendPin, setNewBackendPin] = useState("");

  const [preset, setPreset] = useState<PresetId>("udp");
  const [udpAddr, setUdpAddr] = useState("udpin:0.0.0.0:14550");
  const [tcpAddr, setTcpAddr] = useState("tcp:127.0.0.1:5760");
  const [customAddr, setCustomAddr] = useState("udpin:127.0.0.1:14550");
  const [ports, setPorts] = useState<SerialPortInfo[]>([]);
  const [selectedPort, setSelectedPort] = useState("");
  const [baud, setBaud] = useState(57600);

  const [usbAvailable, setUsbAvailable] = useState(false);
  const [usbDevices, setUsbDevices] = useState<UsbDeviceInfo[]>([]);
  const [selectedUsbDeviceId, setSelectedUsbDeviceId] = useState<number | undefined>(
    undefined
  );
  const [usbBaud, setUsbBaud] = useState(57600);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const refreshPorts = useCallback(async () => {
    try {
      const res = await apiFetch("/connection/ports");
      if (!res.ok) return;
      const data = await res.json();
      const list: SerialPortInfo[] = Array.isArray(data.ports) ? data.ports : [];
      setPorts(list);
      if (list.length > 0 && !selectedPort) {
        setSelectedPort(list[0].device);
      }
    } catch {
      // backend kapalı olabilir
    }
  }, [selectedPort]);

  const refreshUsbDevices = useCallback(async () => {
    try {
      const list = await listUsbDevices();
      setUsbDevices(list);
      if (list.length > 0) {
        setSelectedUsbDeviceId((prev) => prev ?? list[0].deviceId);
      } else {
        setSelectedUsbDeviceId(undefined);
      }
      setFeedback({
        tone: "ok",
        text: list.length > 0 ? `${list.length} USB-OTG cihaz bulundu.` : "Bağlı USB-OTG cihaz bulunamadı.",
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "USB-OTG cihazları taranamadı.",
      });
    }
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    let cancelled = false;
    let syncTimer: ReturnType<typeof setTimeout> | undefined;
    if (open && !dialog.open) {
      dialog.returnValue = "";
      dialog.showModal();
      syncTimer = setTimeout(() => {
        if (cancelled) return;
        setBackendUrlInput(getCustomBackendUrl() ?? "");
        setActiveBackendUrl(getBackendHttpUrl());
        const savedPin = getTeamPin();
        setPinInput(savedPin);
        setHasSavedPin(Boolean(savedPin));
        const avail = isUsbOtgAvailable();
        setUsbAvailable(avail);
        if (avail) {
          listUsbDevices()
            .then((list) => {
              if (cancelled) return;
              setUsbDevices(list);
              setSelectedUsbDeviceId((prev) => prev ?? list[0]?.deviceId);
            })
            .catch(() => {
              // USB izni henüz verilmemiş olabilir
            });
        }
      }, 0);
      if (backendReachable) {
        apiFetch("/connection/ports")
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => {
            if (cancelled || !data) return;
            const list: SerialPortInfo[] = Array.isArray(data.ports) ? data.ports : [];
            setPorts(list);
            setSelectedPort((prev) => prev || (list[0]?.device ?? ""));
          })
          .catch(() => {
            // backend kapalı olabilir
          });
        apiFetch("/security/status")
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => {
            if (cancelled || !data) return;
            setBackendPinEnabled(Boolean(data.pin_enabled));
          })
          .catch(() => {
            if (!cancelled) setBackendPinEnabled(null);
          });
      }
    } else if (!open && dialog.open) {
      dialog.close();
    }
    return () => {
      cancelled = true;
      if (syncTimer) clearTimeout(syncTimer);
    };
  }, [open, backendReachable]);

  function handleSaveBackendUrl() {
    const saved = setCustomBackendUrl(backendUrlInput);
    const resolved = getBackendHttpUrl();
    setBackendUrlInput(saved ?? "");
    setActiveBackendUrl(resolved);
    setFeedback({
      tone: "ok",
      text: saved
        ? `GCS Backend adresi kaydedildi: ${saved}. Yeniden bağlanılıyor…`
        : `Varsayılan GCS Backend adresi kullanılıyor: ${resolved}. Yeniden bağlanılıyor…`,
    });
    onBackendUrlUpdated();
  }

  function handleResetBackendUrl() {
    setCustomBackendUrl(null);
    const resolved = getBackendHttpUrl();
    setBackendUrlInput("");
    setActiveBackendUrl(resolved);
    setFeedback({
      tone: "ok",
      text: `Varsayılan GCS Backend adresine dönüldü: ${resolved}.`,
    });
    onBackendUrlUpdated();
  }

  function handleSaveTeamPin() {
    const saved = setTeamPin(pinInput);
    setPinInput(saved ?? "");
    setHasSavedPin(Boolean(saved));
    setFeedback({
      tone: "ok",
      text: saved
        ? "Takım Güvenlik PIN'i bu cihazda kaydedildi."
        : "Yerel Takım Güvenlik PIN'i temizlendi.",
    });
  }

  async function handleUpdateBackendPin() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/security/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          current_pin: currentBackendPin.trim(),
          new_pin: newBackendPin.trim(),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
        );
      }
      const nextEnabled = Boolean(data?.pin_enabled ?? newBackendPin.trim());
      setBackendPinEnabled(nextEnabled);
      if (newBackendPin.trim()) {
        setTeamPin(newBackendPin.trim());
        setPinInput(newBackendPin.trim());
        setHasSavedPin(true);
      } else {
        setTeamPin(null);
        setPinInput("");
        setHasSavedPin(false);
      }
      setCurrentBackendPin("");
      setNewBackendPin("");
      setFeedback({
        tone: "ok",
        text: nextEnabled
          ? "Backend Takım PIN'i güncellendi ve bu cihaza kaydedildi."
          : "Backend Takım PIN koruması kapatıldı.",
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text:
          err instanceof Error ? err.message : "Backend PIN güncellenemedi.",
      });
    } finally {
      setBusy(false);
    }
  }

  function handleClose() {
    const dialog = dialogRef.current;
    if (dialog) dialog.returnValue = "";
    onClose();
  }

  function currentConnStr(): string {
    if (preset === "udp") return udpAddr.trim();
    if (preset === "tcp") return tcpAddr.trim();
    if (preset === "serial") return selectedPort.trim();
    return customAddr.trim();
  }

  async function handleConnect() {
    if (preset === "usb") {
      setBusy(true);
      setFeedback(null);
      try {
        await onConnectUsb(selectedUsbDeviceId, usbBaud);
        setFeedback({ tone: "ok", text: `USB-OTG bağlantısı açıldı (${usbBaud} bps).` });
      } catch (err) {
        setFeedback({
          tone: "err",
          text: err instanceof Error ? err.message : "USB-OTG bağlanamadı.",
        });
      } finally {
        setBusy(false);
      }
      return;
    }
    const connStr = currentConnStr();
    if (!connStr) {
      setFeedback({ tone: "err", text: "Geçerli bir bağlantı adresi veya seri port girin." });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/connection/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connection_str: connStr, baud }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`);
      }
      onStatusChange(data as ConnectionStatus);
      setFeedback({ tone: "ok", text: `Bağlantı güncellendi: ${connStr}` });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Bağlantı kurulamadı.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    if (preset === "usb" || usbConnected) {
      setBusy(true);
      setFeedback(null);
      try {
        await onDisconnectUsb();
        setFeedback({ tone: "ok", text: "USB-OTG bağlantısı kesildi." });
      } catch (err) {
        setFeedback({
          tone: "err",
          text: err instanceof Error ? err.message : "USB-OTG kesilemedi.",
        });
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/connection/disconnect", {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`);
      }
      onStatusChange(data as ConnectionStatus);
      setFeedback({ tone: "ok", text: "Araç bağlantısı kesildi." });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Bağlantı kesilemedi.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={handleClose}
      className="cockpit-scroll m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-1.5rem)] max-w-lg overflow-y-auto rounded-xl border border-slate-500/30 bg-[#11161f] p-4 text-slate-100 shadow-2xl sm:p-5"
    >
      <div className="flex items-start justify-between gap-4 border-b border-slate-700/60 pb-3">
        <div>
          <h1 id={titleId} className="text-base font-semibold text-white">
            Bağlantı ve İstasyon Ayarları
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            SiK / RFD900 seri radyo, USB, SITL UDP veya özel MAVLink bağlantısı
          </p>
        </div>
        <button
          type="button"
          onClick={handleClose}
          aria-label="Ayarları kapat"
          className="rounded-md px-2 py-1 text-sm text-slate-400 hover:bg-slate-800 hover:text-white"
        >
          ✕
        </button>
      </div>

      <div className="mt-4 space-y-4">
        <div className="space-y-2 rounded-lg border border-sky-500/25 bg-[#0b1017] p-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <label
              htmlFor={backendInputId}
              className="text-xs font-semibold text-sky-300"
            >
              GCS Backend Sunucu Adresi
            </label>
            {activeBackendUrl && (
              <span className="font-mono text-[10px] text-slate-400">
                Aktif: {activeBackendUrl}
              </span>
            )}
          </div>
          <input
            id={backendInputId}
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="http://192.168.1.50:8000"
            aria-describedby={backendHelpId}
            value={backendUrlInput}
            onChange={(e) => setBackendUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSaveBackendUrl();
              }
            }}
            className="w-full rounded-md border border-slate-700 bg-[#090c11] px-3 py-2 font-mono text-xs text-white placeholder:text-slate-600 focus:border-[#3b82f6] focus:outline-none"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleSaveBackendUrl}
              className="flex-1 rounded-md bg-[#2965af] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#3b82f6]"
            >
              Kaydet &amp; Yeniden Bağlan
            </button>
            <button
              type="button"
              onClick={handleResetBackendUrl}
              className="rounded-md border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700"
            >
              Varsayılan
            </button>
          </div>
          <p id={backendHelpId} className="text-[11px] leading-relaxed text-slate-400">
            Mobil cihazlarda yer istasyonu bilgisayarının aynı Wi-Fi veya hotspot
            ağındaki IP adresini girin (ör. <code className="font-mono text-slate-300">http://&lt;PC-IP&gt;:8000</code>).
          </p>
        </div>

        {/* Takım Güvenlik PIN'i */}
        <div className="space-y-2 rounded-lg border border-amber-500/25 bg-[#0b1017] p-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <label
              htmlFor={teamPinInputId}
              className="text-xs font-semibold text-amber-300"
            >
              Takım Güvenlik PIN&apos;i
            </label>
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                backendPinEnabled === true
                  ? "bg-amber-500/20 text-amber-200"
                  : backendPinEnabled === false
                    ? "bg-slate-700/60 text-slate-300"
                    : "bg-slate-800 text-slate-400"
              }`}
            >
              {backendPinEnabled === true
                ? "Backend PIN Aktif"
                : backendPinEnabled === false
                  ? "Backend PIN Kapalı"
                  : hasSavedPin
                    ? "Yerel PIN Kayıtlı"
                    : "PIN Yok"}
            </span>
          </div>
          <div className="flex gap-1.5">
            <input
              id={teamPinInputId}
              type="password"
              autoComplete="off"
              placeholder="X-Team-Pin değeri"
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#090c11] px-2.5 py-1.5 font-mono text-xs text-white placeholder:text-slate-600 focus:border-[#3b82f6] focus:outline-none"
            />
            <button
              type="button"
              onClick={handleSaveTeamPin}
              className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
            >
              Kaydet
            </button>
            <button
              type="button"
              onClick={() => {
                setTeamPin(null);
                setPinInput("");
                setHasSavedPin(false);
                setFeedback({ tone: "ok", text: "Yerel Takım PIN'i temizlendi." });
              }}
              className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
            >
              Sil
            </button>
          </div>
          <details className="text-[11px] text-slate-400">
            <summary className="cursor-pointer select-none font-medium text-slate-300 hover:text-white">
              Backend PIN&apos;ini ayarla / kaldır
            </summary>
            <div className="mt-2 space-y-1.5">
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="password"
                  autoComplete="off"
                  placeholder="Mevcut PIN (varsa)"
                  value={currentBackendPin}
                  onChange={(e) => setCurrentBackendPin(e.target.value)}
                  className="rounded border border-slate-700 bg-[#090c11] px-2 py-1 font-mono text-[11px] text-white placeholder:text-slate-600"
                />
                <input
                  type="password"
                  autoComplete="off"
                  placeholder="Yeni PIN (boş=kapat)"
                  value={newBackendPin}
                  onChange={(e) => setNewBackendPin(e.target.value)}
                  className="rounded border border-slate-700 bg-[#090c11] px-2 py-1 font-mono text-[11px] text-white placeholder:text-slate-600"
                />
              </div>
              <button
                type="button"
                disabled={busy || !backendReachable}
                onClick={() => void handleUpdateBackendPin()}
                className="w-full rounded border border-amber-500/40 bg-amber-500/15 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
              >
                Backend PIN Güncelle
              </button>
            </div>
          </details>
        </div>

        <div className="rounded-lg border border-slate-700/60 bg-[#0b1017] p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-slate-300">Bağlantı Durumu</span>
            <span
              className={`rounded px-2 py-0.5 font-semibold ${
                usbConnected || connectionStatus?.link_ok
                  ? "bg-emerald-500/20 text-emerald-300"
                  : backendReachable
                    ? "bg-amber-500/20 text-amber-300"
                    : "bg-red-500/20 text-red-300"
              }`}
            >
              {usbConnected
                ? "USB-OTG AKTİF"
                : connectionStatus?.link_ok
                  ? "ARAÇ BAĞLI"
                  : backendReachable
                    ? "HEARTBEAT BEKLENİYOR"
                    : "BACKEND KAPALI"}
            </span>
          </div>
          {usbConnected && usbInfo && (
            <p className="mt-1.5 font-mono text-[11px] text-emerald-200">
              {usbInfo}
            </p>
          )}
          {!usbConnected && connectionStatus && (
            <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11px] text-slate-400 tabular-nums">
              <span>Hat: {connectionStatus.connection_str}</span>
              <span>Otopilot: {connectionStatus.autopilot}</span>
              <span>Sistem ID: {connectionStatus.system_id ?? "—"}</span>
              <span>Tip: {connectionStatus.vehicle_type}</span>
            </div>
          )}
        </div>

        <div>
          <span className="mb-2 block text-xs font-medium uppercase tracking-wider text-slate-400">
            Bağlantı Türü
          </span>
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
            {(
              [
                ["udp", "UDP / SITL"],
                ["serial", "Seri Port"],
                ["tcp", "TCP"],
                ["custom", "Özel"],
                ["usb", "USB-OTG"],
              ] as [PresetId, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setPreset(id)}
                className={`rounded-md border px-2 py-1.5 text-xs font-medium transition-colors ${
                  preset === id
                    ? "border-[#3b82f6] bg-[#2965af]/30 text-white"
                    : "border-slate-700 bg-[#0b1017] text-slate-400 hover:text-white"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {preset === "udp" && (
          <label className="block space-y-1">
            <span className="text-xs text-slate-300">UDP Dinleme Adresi (SITL / MAVProxy)</span>
            <input
              type="text"
              value={udpAddr}
              onChange={(e) => setUdpAddr(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-[#090c11] px-3 py-2 font-mono text-xs text-white focus:border-[#3b82f6] focus:outline-none"
            />
          </label>
        )}

        {preset === "serial" && (
          <div className="space-y-2.5">
            <div className="flex items-end gap-2">
              <label className="flex-1 space-y-1">
                <span className="text-xs text-slate-300">COM / Seri Port (SiK, RFD900, USB)</span>
                {ports.length > 0 ? (
                  <select
                    value={selectedPort}
                    onChange={(e) => setSelectedPort(e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-[#090c11] px-3 py-2 font-mono text-xs text-white focus:border-[#3b82f6] focus:outline-none"
                  >
                    {ports.map((p) => (
                      <option key={p.device} value={p.device}>
                        {p.device} — {p.description}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    placeholder="/dev/ttyUSB0 veya COM4"
                    value={selectedPort}
                    onChange={(e) => setSelectedPort(e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-[#090c11] px-3 py-2 font-mono text-xs text-white focus:border-[#3b82f6] focus:outline-none"
                  />
                )}
              </label>
              <button
                type="button"
                onClick={() => void refreshPorts()}
                disabled={!backendReachable}
                className="rounded-md border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                Yenile
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs text-slate-300">Baud Rate</span>
              <select
                value={baud}
                onChange={(e) => setBaud(Number(e.target.value))}
                className="w-full rounded-md border border-slate-700 bg-[#090c11] px-3 py-2 font-mono text-xs text-white focus:border-[#3b82f6] focus:outline-none"
              >
                {BAUD_RATES.map((r) => (
                  <option key={r} value={r}>
                    {r} bps
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {preset === "tcp" && (
          <label className="block space-y-1">
            <span className="text-xs text-slate-300">TCP Adresi</span>
            <input
              type="text"
              value={tcpAddr}
              onChange={(e) => setTcpAddr(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-[#090c11] px-3 py-2 font-mono text-xs text-white focus:border-[#3b82f6] focus:outline-none"
            />
          </label>
        )}

        {preset === "custom" && (
          <label className="block space-y-1">
            <span className="text-xs text-slate-300">Özel pymavlink Bağlantı Dizesi</span>
            <input
              type="text"
              value={customAddr}
              onChange={(e) => setCustomAddr(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-[#090c11] px-3 py-2 font-mono text-xs text-white focus:border-[#3b82f6] focus:outline-none"
            />
          </label>
        )}

        {preset === "usb" && (
          <div className="space-y-2.5 rounded-lg border border-slate-700/60 bg-[#0b1017] p-3 text-xs">
            {!usbAvailable ? (
              <p className="leading-relaxed text-amber-200">
                Doğrudan USB-OTG seri MAVLink bağlantısı (SiK / RFD900 / Pixhawk USB)
                <strong> Android APK</strong> içinde yerel eklenti üzerinden çalışır.
                Tarayıcı veya masaüstü sürümünde <strong>Seri Port</strong> sekmesini kullanın.
              </p>
            ) : (
              <>
                <div className="flex items-end gap-2">
                  <label className="flex-1 space-y-1">
                    <span className="text-xs text-slate-300">USB-OTG Cihaz</span>
                    <select
                      value={selectedUsbDeviceId ?? ""}
                      onChange={(e) =>
                        setSelectedUsbDeviceId(
                          e.target.value ? Number(e.target.value) : undefined
                        )
                      }
                      className="w-full rounded-md border border-slate-700 bg-[#090c11] px-2.5 py-2 font-mono text-xs text-white"
                    >
                      {usbDevices.length === 0 ? (
                        <option value="">Cihaz bulunamadı</option>
                      ) : (
                        usbDevices.map((d) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.productName || d.deviceName} ({d.driver})
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => void refreshUsbDevices()}
                    className="rounded-md border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700"
                  >
                    Tara
                  </button>
                </div>
                <label className="block space-y-1">
                  <span className="text-xs text-slate-300">Baud Rate</span>
                  <select
                    value={usbBaud}
                    onChange={(e) => setUsbBaud(Number(e.target.value))}
                    className="w-full rounded-md border border-slate-700 bg-[#090c11] px-3 py-2 font-mono text-xs text-white"
                  >
                    {BAUD_RATES.map((r) => (
                      <option key={r} value={r}>
                        {r} bps
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            disabled={
              busy ||
              (preset === "usb" ? !usbAvailable : !backendReachable)
            }
            onClick={() => void handleConnect()}
            className="flex-1 rounded-lg bg-[#2965af] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b82f6] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy
              ? "Bağlanıyor…"
              : preset === "usb"
                ? "USB-OTG Bağlan"
                : "Bağlan / Uygula"}
          </button>
          <button
            type="button"
            disabled={
              busy ||
              (preset === "usb" ? !usbConnected : !backendReachable && !usbConnected)
            }
            onClick={() => void handleDisconnect()}
            className="rounded-lg border border-red-500/40 bg-red-500/15 px-4 py-2 text-xs font-semibold text-red-300 hover:bg-red-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {preset === "usb" || usbConnected ? "Kes" : "Bağlantıyı Kes"}
          </button>
        </div>

        {feedback && (
          <p
            className={`rounded-md px-3 py-2 text-xs ${
              feedback.tone === "ok"
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-red-500/15 text-red-300"
            }`}
          >
            {feedback.text}
          </p>
        )}

        <div className="space-y-3 border-t border-slate-700/60 pt-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">
              Özel Çevrimdışı Harita Tile URL&apos;si (isteğe bağlı)
            </span>
            <input
              type="text"
              placeholder="http://127.0.0.1:8080/tiles/{z}/{x}/{y}.png"
              value={customTileUrl}
              onChange={(e) => onCustomTileUrlChange(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-[#090c11] px-3 py-1.5 font-mono text-[11px] text-white placeholder:text-slate-600 focus:border-[#3b82f6] focus:outline-none"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between text-xs text-slate-300">
            <span>Kritik uyarılarda sesli ikaz</span>
            <input
              type="checkbox"
              checked={soundEnabled}
              onChange={(e) => onSoundEnabledChange(e.target.checked)}
              className="h-4 w-4 rounded border-slate-600 bg-slate-900"
            />
          </label>
        </div>
      </div>

      <form method="dialog" className="mt-5 flex justify-end border-t border-slate-700/60 pt-3">
        <button
          value="close"
          autoFocus
          className="rounded-lg border border-slate-600/60 bg-slate-800 px-4 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
        >
          Kapat
        </button>
      </form>
    </dialog>
  );
}
