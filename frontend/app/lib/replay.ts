import type { TelemetryFrame } from "./telemetry";

export const REPLAY_URL = "/replay/flight.json";

export async function loadReplay(): Promise<TelemetryFrame[]> {
  const res = await fetch(REPLAY_URL);
  if (!res.ok) {
    throw new Error(`Tekrar kaydı bulunamadı: ${REPLAY_URL} (HTTP ${res.status})`);
  }
  const frames: unknown = await res.json();
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new Error("Tekrar kaydı boş.");
  }
  return frames as TelemetryFrame[];
}

export function replayDuration(frames: TelemetryFrame[]): number {
  if (frames.length === 0) return 0;
  return frames[frames.length - 1].time_s - frames[0].time_s;
}
