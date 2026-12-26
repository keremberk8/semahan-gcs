/**
 * Normalize telemetri formatı (v2, v1 ile geriye uyumlu).
 * Arayüz hiçbir zaman ham MAVLink görmez; canlı ve tekrar modları aynı şekli kullanır.
 */
export type StatusMessage = {
  id: number;
  time_s: number;
  severity: number;
  severity_label: string;
  text: string;
};

export type TelemetryFrame = {
  schema: number;
  time_s: number;
  alt_m: number;
  alt_msl_m?: number;
  lat_deg?: number;
  lon_deg?: number;
  hdg_deg?: number;
  roll_deg?: number;
  pitch_deg?: number;
  yaw_deg?: number;
  climb_mps?: number;
  throttle_pct?: number;
  battery_v?: number;
  battery_a?: number;
  battery_pct?: number;
  wp_seq?: number;
  wp_dist_m?: number;
  nav_bearing_deg?: number;
  alt_error_m?: number;
  airspeed_mps?: number;
  groundspeed_mps?: number;
  gps_fix?: number;
  gps_fix_label?: string;
  gps_sats?: number;
  gps_hdop?: number;
  rssi?: number;
  remrssi?: number;
  link_quality_pct?: number;
  wind_speed_mps?: number;
  wind_dir_deg?: number;
  armed?: boolean;
  flight_mode?: string;
  autopilot?: string;
  vehicle_type?: string;
  link_ok?: boolean;
  heartbeat_age_s?: number | null;
  connection_str?: string;
  socket_open?: boolean;
  last_error?: string | null;
  recent_messages?: StatusMessage[];
  rivals?: RivalUav[];
};

export type RivalUav = {
  team_id: number;
  lat_deg: number;
  lon_deg: number;
  alt_m: number;
  hdg_deg: number;
  speed_mps: number;
  time_diff_ms: number;
};

export type AutopilotParam = {
  name: string;
  value: number;
  param_type: number;
};

export type RecordingInfo = {
  name: string;
  size_bytes: number;
  modified_iso: string;
  frame_count: number;
};

export type LockEvent = {
  id?: number;
  time_iso?: string;
  target_team_id: number;
  duration_s: number;
  autonomous?: boolean;
};

export type QrEvent = {
  id?: number;
  time_iso?: string;
  text: string;
};

export type SerialPortInfo = {
  device: string;
  description: string;
  hwid: string;
};

export type ConnectionStatus = {
  connected: boolean;
  link_ok: boolean;
  heartbeat_age_s: number | null;
  connection_str: string;
  baud: number;
  system_id: number | null;
  component_id: number | null;
  autopilot: string;
  vehicle_type: string;
  available_modes: string[];
  last_error: string | null;
};

export type WaypointCommandType =
  | "WAYPOINT"
  | "TAKEOFF"
  | "LOITER_UNLIM"
  | "LOITER_TURNS"
  | "LAND"
  | "RTL"
  | "DO_SET_SERVO";

export type PlannedWaypoint = {
  type: WaypointCommandType;
  lat_deg: number;
  lon_deg: number;
  alt_m: number;
  hold_s?: number;
  radius_m?: number;
  pitch_deg?: number;
  turns?: number;
  servo_channel?: number;
  pwm?: number;
};

export type MapPoint = {
  lat_deg: number;
  lon_deg: number;
};

export type HssZone = {
  id: string;
  name: string;
  lat_deg: number;
  lon_deg: number;
  radius_m: number;
};

export type HssStatus = {
  zone: HssZone;
  distance_m: number;
  clearance_m: number;
  status: "safe" | "warning" | "breach";
};
