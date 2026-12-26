import type { TelemetryFrame } from "./telemetry";

export const TELEMETRY_EXPORT_COLUMNS = [
  "time_s",
  "alt_m",
  "airspeed_mps",
  "groundspeed_mps",
  "climb_mps",
  "battery_v",
  "battery_a",
  "battery_pct",
  "lat_deg",
  "lon_deg",
  "roll_deg",
  "pitch_deg",
  "hdg_deg",
  "gps_sats",
  "flight_mode",
  "armed",
] as const;

export type TelemetryExportColumn = (typeof TELEMETRY_EXPORT_COLUMNS)[number];

export type TelemetryExportRow = Record<
  TelemetryExportColumn,
  number | string | boolean | null
>;

export function toExportRow(frame: TelemetryFrame): TelemetryExportRow {
  return {
    time_s: frame.time_s ?? null,
    alt_m: frame.alt_m ?? null,
    airspeed_mps: frame.airspeed_mps ?? null,
    groundspeed_mps: frame.groundspeed_mps ?? null,
    climb_mps: frame.climb_mps ?? null,
    battery_v: frame.battery_v ?? null,
    battery_a: frame.battery_a ?? null,
    battery_pct: frame.battery_pct ?? null,
    lat_deg: frame.lat_deg ?? null,
    lon_deg: frame.lon_deg ?? null,
    roll_deg: frame.roll_deg ?? null,
    pitch_deg: frame.pitch_deg ?? null,
    hdg_deg: frame.hdg_deg ?? null,
    gps_sats: frame.gps_sats ?? null,
    flight_mode: frame.flight_mode ?? null,
    armed: frame.armed ?? null,
  };
}

function escapeCsvValue(value: number | string | boolean | null): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export function telemetryToCsv(frames: TelemetryFrame[]): string {
  const header = TELEMETRY_EXPORT_COLUMNS.join(",");
  const lines = frames.map((frame) => {
    const row = toExportRow(frame);
    return TELEMETRY_EXPORT_COLUMNS.map((col) => escapeCsvValue(row[col])).join(
      ","
    );
  });
  return [header, ...lines].join("\n") + "\n";
}

function makeFilename(prefix: string, ext: "csv" | "json"): string {
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    "-",
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ].join("");
  return `${prefix}-${stamp}.${ext}`;
}

function triggerDownload(content: string, mimeType: string, filename: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function downloadTelemetryCsv(
  frames: TelemetryFrame[],
  prefix = "semahan-telemetri"
): void {
  const csv = telemetryToCsv(frames);
  triggerDownload(csv, "text/csv;charset=utf-8", makeFilename(prefix, "csv"));
}

export function downloadTelemetryJson(
  frames: TelemetryFrame[],
  prefix = "semahan-telemetri"
): void {
  const payload = frames.map(toExportRow);
  const json = JSON.stringify(payload, null, 2);
  triggerDownload(
    json,
    "application/json;charset=utf-8",
    makeFilename(prefix, "json")
  );
}
