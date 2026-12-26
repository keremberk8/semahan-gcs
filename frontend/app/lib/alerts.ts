import { pointInPolygon } from "./geo";
import type { HssStatus, MapPoint, TelemetryFrame } from "./telemetry";

export type AlertItem = {
  id: string;
  severity: "critical" | "warning";
  message: string;
};

export function evaluateAlerts(
  frame: TelemetryFrame | null,
  mode: "live" | "replay",
  wsConnected: boolean,
  hssStatuses: HssStatus[],
  fencePolygon?: MapPoint[]
): AlertItem[] {
  const alerts: AlertItem[] = [];

  if (mode === "live" && wsConnected && frame && frame.link_ok === false) {
    const age =
      frame.heartbeat_age_s !== null && frame.heartbeat_age_s !== undefined
        ? `${frame.heartbeat_age_s.toFixed(1)} sn`
        : "bekleniyor";
    alerts.push({
      id: "link-lost",
      severity: "critical",
      message: `Araç HEARTBEAT sinyali yok (${age}). Bağlantıyı kontrol edin.`,
    });
  }

  if (frame) {
    if (
      (frame.battery_pct !== undefined && frame.battery_pct <= 10) ||
      (frame.battery_v !== undefined &&
        frame.battery_v > 0 &&
        frame.battery_v < 10.5)
    ) {
      alerts.push({
        id: "bat-crit",
        severity: "critical",
        message: `Kritik batarya seviyesi: ${
          frame.battery_v !== undefined ? `${frame.battery_v.toFixed(2)} V` : ""
        } ${frame.battery_pct !== undefined ? `(%${frame.battery_pct})` : ""}`.trim(),
      });
    } else if (frame.battery_pct !== undefined && frame.battery_pct <= 20) {
      alerts.push({
        id: "bat-warn",
        severity: "warning",
        message: `Düşük batarya uyarısı: %${frame.battery_pct}`,
      });
    }

    if (
      (frame.gps_fix !== undefined && frame.gps_fix < 3) ||
      (frame.gps_sats !== undefined && frame.gps_sats < 6)
    ) {
      alerts.push({
        id: "gps-weak",
        severity: "warning",
        message: `Zayıf GPS: ${frame.gps_fix_label ?? "FIX YOK"} (${frame.gps_sats ?? 0} uydu)`,
      });
    }

    if (
      frame.alt_m > 15 &&
      frame.airspeed_mps !== undefined &&
      frame.airspeed_mps > 0 &&
      frame.airspeed_mps < 11 &&
      frame.vehicle_type !== "Döner Kanat"
    ) {
      alerts.push({
        id: "stall-risk",
        severity: "critical",
        message: `Düşük hava hızı / Stall riski: ${frame.airspeed_mps.toFixed(1)} m/s`,
      });
    }
  }

  for (const s of hssStatuses) {
    if (s.status === "breach") {
      alerts.push({
        id: `hss-breach-${s.zone.id}`,
        severity: "critical",
        message: `HSS İHLALİ: ${s.zone.name} içine girildi (${Math.abs(s.clearance_m)} m içeride)!`,
      });
    } else if (s.status === "warning") {
      alerts.push({
        id: `hss-warn-${s.zone.id}`,
        severity: "warning",
        message: `HSS Yaklaşma: ${s.zone.name} sınırına ${s.clearance_m} m kaldı.`,
      });
    }
  }

  if (
    fencePolygon &&
    fencePolygon.length >= 3 &&
    frame &&
    frame.lat_deg !== undefined &&
    frame.lon_deg !== undefined &&
    Number.isFinite(frame.lat_deg) &&
    Number.isFinite(frame.lon_deg) &&
    !(frame.lat_deg === 0 && frame.lon_deg === 0) &&
    !pointInPolygon({ lat_deg: frame.lat_deg, lon_deg: frame.lon_deg }, fencePolygon)
  ) {
    alerts.push({
      id: "fence-breach",
      severity: "critical",
      message: "UÇUŞ ALANI DIŞINA ÇIKILDI!",
    });
  }

  return alerts;
}

let audioCtx: AudioContext | null = null;

export function playAlertBeep(severity: "critical" | "warning"): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioCtx) audioCtx = new AudioCtx();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = severity === "critical" ? "square" : "sine";
    osc.frequency.value = severity === "critical" ? 880 : 540;
    gain.gain.value = 0.04;
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    const now = audioCtx.currentTime;
    osc.start(now);
    osc.stop(now + (severity === "critical" ? 0.16 : 0.1));
  } catch {
    // Kullanıcı etkileşimi öncesi Web Audio engellenebilir; sessizce geç.
  }
}
