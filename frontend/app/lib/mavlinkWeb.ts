import type { StatusMessage, TelemetryFrame } from "./telemetry";

export const MAV_CMD_NAV_RETURN_TO_LAUNCH = 20;
export const MAV_CMD_DO_SET_MODE = 176;
export const MAV_CMD_DO_SET_SERVO = 183;
export const MAV_CMD_COMPONENT_ARM_DISARM = 400;

export const MAV_TYPE_GCS = 6;
export const MAV_AUTOPILOT_INVALID = 8;
export const MAV_MODE_FLAG_CUSTOM_MODE_ENABLED = 1;
export const MAV_MODE_FLAG_SAFETY_ARMED = 128;

export const ARDUPILOT_PLANE_MODES: Record<string, number> = {
  MANUAL: 0,
  CIRCLE: 1,
  STABILIZE: 2,
  TRAINING: 3,
  ACRO: 4,
  FBWA: 5,
  FBWB: 6,
  CRUISE: 7,
  AUTOTUNE: 8,
  AUTO: 10,
  RTL: 11,
  LOITER: 12,
  TAKEOFF: 13,
  AVOID_ADSB: 14,
  GUIDED: 15,
  INITIALISING: 16,
  QSTABILIZE: 17,
  QHOVER: 18,
  QLOITER: 19,
  QLAND: 20,
  QRTL: 21,
  QAUTOTUNE: 22,
  QACRO: 23,
  THERMAL: 24,
  LOITERALTQLAND: 25,
  AUTOLAND: 26,
};

const ARDUPILOT_PLANE_MODES_REV: Record<number, string> = Object.fromEntries(
  Object.entries(ARDUPILOT_PLANE_MODES).map(([k, v]) => [v, k])
);

const ARDUPILOT_COPTER_MODES_REV: Record<number, string> = {
  0: "STABILIZE",
  1: "ACRO",
  2: "ALT_HOLD",
  3: "AUTO",
  4: "GUIDED",
  5: "LOITER",
  6: "RTL",
  7: "CIRCLE",
  8: "POSITION",
  9: "LAND",
  10: "OF_LOITER",
  11: "DRIFT",
  13: "SPORT",
  14: "FLIP",
  15: "AUTOTUNE",
  16: "POSHOLD",
  17: "BRAKE",
  18: "THROW",
  19: "AVOID_ADSB",
  20: "GUIDED_NOGPS",
  21: "SMART_RTL",
  22: "FLOWHOLD",
  23: "FOLLOW",
  24: "ZIGZAG",
  25: "SYSTEMID",
  26: "AUTOROTATE",
  27: "AUTO_RTL",
  28: "TURTLE",
  29: "RATE_ACRO",
};

/**
 * Mode number to send for a mode name. Plane and copter firmware number their
 * modes differently (plane RTL is 11, which a copter reads as DRIFT), so an
 * unknown vehicle or autopilot gets no number at all.
 */
export function ardupilotModeNumber(
  modeName: string,
  vehicleType: string | undefined,
  autopilot: string | undefined
): number | undefined {
  if (!autopilot?.startsWith("ArduPilot")) return undefined;
  if (vehicleType === "Döner Kanat") {
    const hit = Object.entries(ARDUPILOT_COPTER_MODES_REV).find(
      ([, name]) => name === modeName
    );
    return hit ? Number(hit[0]) : undefined;
  }
  if (vehicleType === "Sabit Kanat" || vehicleType === "VTOL") {
    return ARDUPILOT_PLANE_MODES[modeName];
  }
  return undefined;
}

const GPS_FIX_LABELS: Record<number, string> = {
  0: "GPS YOK",
  1: "FIX YOK",
  2: "2D FIX",
  3: "3D FIX",
  4: "DGPS",
  5: "RTK FLOAT",
  6: "RTK FIXED",
};

const SEVERITY_LABELS: Record<number, string> = {
  0: "EMERGENCY",
  1: "ALERT",
  2: "CRITICAL",
  3: "ERROR",
  4: "WARNING",
  5: "NOTICE",
  6: "INFO",
  7: "DEBUG",
};

const ROTOR_TYPES = new Set([2, 3, 4, 13, 14, 15]);
const VTOL_TYPES = new Set([19, 20, 21, 22, 23, 24, 25, 26]);

type MsgMeta = {
  name: string;
  crcExtra: number;
  v2Len: number;
};

const MSG_META: Record<number, MsgMeta> = {
  0: { name: "HEARTBEAT", crcExtra: 50, v2Len: 9 },
  1: { name: "SYS_STATUS", crcExtra: 124, v2Len: 43 },
  11: { name: "SET_MODE", crcExtra: 89, v2Len: 6 },
  24: { name: "GPS_RAW_INT", crcExtra: 24, v2Len: 52 },
  30: { name: "ATTITUDE", crcExtra: 39, v2Len: 28 },
  33: { name: "GLOBAL_POSITION_INT", crcExtra: 104, v2Len: 28 },
  42: { name: "MISSION_CURRENT", crcExtra: 28, v2Len: 6 },
  62: { name: "NAV_CONTROLLER_OUTPUT", crcExtra: 183, v2Len: 26 },
  74: { name: "VFR_HUD", crcExtra: 20, v2Len: 20 },
  76: { name: "COMMAND_LONG", crcExtra: 152, v2Len: 33 },
  109: { name: "RADIO_STATUS", crcExtra: 185, v2Len: 9 },
  168: { name: "WIND", crcExtra: 1, v2Len: 12 },
  253: { name: "STATUSTEXT", crcExtra: 83, v2Len: 54 },
};

const RAD_TO_DEG = 180 / Math.PI;
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

export type ParsedMavlinkPacket = {
  version: 1 | 2;
  msgId: number;
  msgName: string;
  sysId: number;
  compId: number;
  seq: number;
  telemetry?: Partial<TelemetryFrame>;
  statusMessage?: StatusMessage;
  isVehicleHeartbeat?: boolean;
};

function crcAccumulate(byte: number, crc: number): number {
  let tmp = (byte ^ (crc & 0xff)) & 0xff;
  tmp = (tmp ^ ((tmp << 4) & 0xff)) & 0xff;
  return (
    ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) &
    0xffff
  );
}

export function crc16X25(bytes: Uint8Array, extra?: number): number {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = crcAccumulate(bytes[i], crc);
  }
  if (extra !== undefined) {
    crc = crcAccumulate(extra & 0xff, crc);
  }
  return crc;
}

function classifyVehicle(mavType: number): string {
  if (mavType === 1) return "Sabit Kanat";
  if (ROTOR_TYPES.has(mavType)) return "Döner Kanat";
  if (VTOL_TYPES.has(mavType)) return "VTOL";
  return "Diğer";
}

function decodeModeName(mavType: number, autopilot: number, customMode: number): string {
  if (autopilot === 3) {
    if (ROTOR_TYPES.has(mavType)) {
      return ARDUPILOT_COPTER_MODES_REV[customMode] ?? `MODE_${customMode}`;
    }
    return ARDUPILOT_PLANE_MODES_REV[customMode] ?? `MODE_${customMode}`;
  }
  return `MODE_${customMode}`;
}

function padPayload(raw: Uint8Array, targetLen: number): Uint8Array {
  if (raw.length >= targetLen) return raw;
  const padded = new Uint8Array(targetLen);
  padded.set(raw);
  return padded;
}

export class MavlinkParser {
  private buffer: Uint8Array = new Uint8Array(0);
  private statusCounter = 0;
  private lastTimeS = 0;

  feed(chunk: Uint8Array): ParsedMavlinkPacket[] {
    if (chunk.length === 0) return [];
    const merged = new Uint8Array(this.buffer.length + chunk.length);
    merged.set(this.buffer);
    merged.set(chunk, this.buffer.length);
    this.buffer = merged;

    const packets: ParsedMavlinkPacket[] = [];
    let offset = 0;

    while (offset < this.buffer.length) {
      const stx = this.buffer[offset];
      if (stx !== 0xfe && stx !== 0xfd) {
        offset++;
        continue;
      }

      if (stx === 0xfe) {
        if (this.buffer.length - offset < 8) break;
        const payloadLen = this.buffer[offset + 1];
        const frameLen = 6 + payloadLen + 2;
        if (this.buffer.length - offset < frameLen) break;

        const seq = this.buffer[offset + 2];
        const sysId = this.buffer[offset + 3];
        const compId = this.buffer[offset + 4];
        const msgId = this.buffer[offset + 5];
        const meta = MSG_META[msgId];
        if (!meta) {
          offset += frameLen;
          continue;
        }

        const crcData = this.buffer.subarray(offset + 1, offset + 6 + payloadLen);
        const expected = crc16X25(crcData, meta.crcExtra);
        const got =
          this.buffer[offset + 6 + payloadLen] |
          (this.buffer[offset + 6 + payloadLen + 1] << 8);
        if (expected !== got) {
          offset++;
          continue;
        }

        const payload = this.buffer.subarray(offset + 6, offset + 6 + payloadLen);
        const parsed = this.decodePayload(
          1,
          msgId,
          meta,
          sysId,
          compId,
          seq,
          payload
        );
        if (parsed) packets.push(parsed);
        offset += frameLen;
      } else {
        if (this.buffer.length - offset < 12) break;
        const payloadLen = this.buffer[offset + 1];
        const incompatFlags = this.buffer[offset + 2];
        const sigLen = incompatFlags & 0x01 ? 13 : 0;
        const frameLen = 10 + payloadLen + 2 + sigLen;
        if (this.buffer.length - offset < frameLen) break;

        const seq = this.buffer[offset + 4];
        const sysId = this.buffer[offset + 5];
        const compId = this.buffer[offset + 6];
        const msgId =
          this.buffer[offset + 7] |
          (this.buffer[offset + 8] << 8) |
          (this.buffer[offset + 9] << 16);
        const meta = MSG_META[msgId];
        if (!meta) {
          offset += frameLen;
          continue;
        }

        const crcData = this.buffer.subarray(offset + 1, offset + 10 + payloadLen);
        const expected = crc16X25(crcData, meta.crcExtra);
        const got =
          this.buffer[offset + 10 + payloadLen] |
          (this.buffer[offset + 10 + payloadLen + 1] << 8);
        if (expected !== got) {
          offset++;
          continue;
        }

        const payload = this.buffer.subarray(offset + 10, offset + 10 + payloadLen);
        const parsed = this.decodePayload(
          2,
          msgId,
          meta,
          sysId,
          compId,
          seq,
          payload
        );
        if (parsed) packets.push(parsed);
        offset += frameLen;
      }
    }

    this.buffer = this.buffer.slice(offset);
    return packets;
  }

  private decodePayload(
    version: 1 | 2,
    msgId: number,
    meta: MsgMeta,
    sysId: number,
    compId: number,
    seq: number,
    rawPayload: Uint8Array
  ): ParsedMavlinkPacket | null {
    const padded = padPayload(rawPayload, meta.v2Len);
    const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);

    if (msgId === 0) {
      const customMode = view.getUint32(0, true);
      const mavType = view.getUint8(4);
      const autopilot = view.getUint8(5);
      const baseMode = view.getUint8(6);
      const isVehicleHeartbeat =
        mavType !== MAV_TYPE_GCS && autopilot !== MAV_AUTOPILOT_INVALID;
      const autopilotLabel =
        autopilot === 3 ? "ArduPilot" : autopilot === 12 ? "PX4" : "Unknown";
      return {
        version,
        msgId,
        msgName: meta.name,
        sysId,
        compId,
        seq,
        isVehicleHeartbeat,
        telemetry: isVehicleHeartbeat
          ? {
              schema: 2,
              armed: Boolean(baseMode & MAV_MODE_FLAG_SAFETY_ARMED),
              flight_mode: decodeModeName(mavType, autopilot, customMode),
              autopilot: autopilotLabel,
              vehicle_type: classifyVehicle(mavType),
            }
          : undefined,
      };
    }

    if (msgId === 1) {
      const voltageMv = view.getUint16(14, true);
      const currentCa = view.getInt16(16, true);
      const batteryPct = view.getInt8(30);
      const telemetry: Partial<TelemetryFrame> = {};
      if (voltageMv !== 65535) {
        telemetry.battery_v = Math.round((voltageMv / 1000) * 100) / 100;
      }
      if (currentCa >= 0) {
        telemetry.battery_a = Math.round((currentCa / 100) * 100) / 100;
      }
      if (batteryPct >= 0) {
        telemetry.battery_pct = batteryPct;
      }
      return { version, msgId, msgName: meta.name, sysId, compId, seq, telemetry };
    }

    if (msgId === 24) {
      const eph = view.getUint16(20, true);
      const fixType = view.getUint8(28);
      const sats = view.getUint8(29);
      const telemetry: Partial<TelemetryFrame> = {
        gps_fix: fixType,
        gps_fix_label: GPS_FIX_LABELS[fixType] ?? `FIX ${fixType}`,
        gps_sats: sats,
      };
      if (eph !== 65535) {
        telemetry.gps_hdop = Math.round((eph / 100) * 100) / 100;
      }
      return { version, msgId, msgName: meta.name, sysId, compId, seq, telemetry };
    }

    if (msgId === 30) {
      const roll = view.getFloat32(4, true);
      const pitch = view.getFloat32(8, true);
      const yaw = view.getFloat32(12, true);
      return {
        version,
        msgId,
        msgName: meta.name,
        sysId,
        compId,
        seq,
        telemetry: {
          roll_deg: Math.round(roll * RAD_TO_DEG * 100) / 100,
          pitch_deg: Math.round(pitch * RAD_TO_DEG * 100) / 100,
          yaw_deg: Math.round((((yaw * RAD_TO_DEG) % 360) + 360) % 360 * 100) / 100,
        },
      };
    }

    if (msgId === 33) {
      const timeBootMs = view.getUint32(0, true);
      const lat = view.getInt32(4, true);
      const lon = view.getInt32(8, true);
      const altMsl = view.getInt32(12, true);
      const relAlt = view.getInt32(16, true);
      const vz = view.getInt16(24, true);
      const hdg = view.getUint16(26, true);
      const timeS = timeBootMs / 1000;
      this.lastTimeS = timeS;
      const telemetry: Partial<TelemetryFrame> = {
        schema: 2,
        time_s: timeS,
        alt_m: relAlt / 1000,
        alt_msl_m: altMsl / 1000,
        lat_deg: lat / 1e7,
        lon_deg: lon / 1e7,
        climb_mps: Math.round((-vz / 100) * 100) / 100,
      };
      if (hdg !== 65535) {
        telemetry.hdg_deg = (hdg / 100) % 360;
      }
      return { version, msgId, msgName: meta.name, sysId, compId, seq, telemetry };
    }

    if (msgId === 42) {
      return {
        version,
        msgId,
        msgName: meta.name,
        sysId,
        compId,
        seq,
        telemetry: {
          wp_seq: view.getUint16(0, true),
        },
      };
    }

    if (msgId === 62) {
      const altError = view.getFloat32(8, true);
      const navBearing = view.getInt16(20, true);
      const wpDist = view.getUint16(24, true);
      return {
        version,
        msgId,
        msgName: meta.name,
        sysId,
        compId,
        seq,
        telemetry: {
          alt_error_m: Math.round(altError * 100) / 100,
          nav_bearing_deg: Math.round((((navBearing % 360) + 360) % 360) * 10) / 10,
          wp_dist_m: Math.round(wpDist * 10) / 10,
        },
      };
    }

    if (msgId === 74) {
      const airspeed = view.getFloat32(0, true);
      const groundspeed = view.getFloat32(4, true);
      const climb = view.getFloat32(12, true);
      const heading = view.getInt16(16, true);
      const throttle = view.getUint16(18, true);
      return {
        version,
        msgId,
        msgName: meta.name,
        sysId,
        compId,
        seq,
        telemetry: {
          airspeed_mps: Math.round(airspeed * 100) / 100,
          groundspeed_mps: Math.round(groundspeed * 100) / 100,
          climb_mps: Math.round(climb * 100) / 100,
          hdg_deg: ((heading % 360) + 360) % 360,
          throttle_pct: throttle,
        },
      };
    }

    if (msgId === 109) {
      const rssi = view.getUint8(4);
      const remrssi = view.getUint8(5);
      const telemetry: Partial<TelemetryFrame> = { rssi, remrssi };
      if (rssi > 0 && rssi !== 255) {
        telemetry.link_quality_pct = Math.max(0, Math.min(100, Math.round((rssi / 254) * 100)));
      }
      return { version, msgId, msgName: meta.name, sysId, compId, seq, telemetry };
    }

    if (msgId === 168) {
      const direction = view.getFloat32(0, true);
      const speed = view.getFloat32(4, true);
      return {
        version,
        msgId,
        msgName: meta.name,
        sysId,
        compId,
        seq,
        telemetry: {
          wind_speed_mps: Math.round(speed * 100) / 100,
          wind_dir_deg: Math.round((((direction % 360) + 360) % 360) * 10) / 10,
        },
      };
    }

    if (msgId === 253) {
      const severity = view.getUint8(0);
      const rawText = padded.subarray(1, 51);
      const nulIdx = rawText.indexOf(0);
      const text = utf8Decoder
        .decode(nulIdx >= 0 ? rawText.subarray(0, nulIdx) : rawText)
        .trim();
      this.statusCounter += 1;
      const statusMessage: StatusMessage = {
        id: this.statusCounter,
        time_s: Math.round(this.lastTimeS * 100) / 100,
        severity,
        severity_label: SEVERITY_LABELS[severity] ?? "INFO",
        text,
      };
      return { version, msgId, msgName: meta.name, sysId, compId, seq, statusMessage };
    }

    return null;
  }
}

let txSeq = 0;
function nextTxSeq(): number {
  const s = txSeq;
  txSeq = (txSeq + 1) & 0xff;
  return s;
}

function encodeMavlinkV2Frame(
  msgId: number,
  payload: Uint8Array,
  crcExtra: number,
  seq?: number,
  sysId = 255,
  compId = 190
): Uint8Array {
  let len = payload.length;
  while (len > 1 && payload[len - 1] === 0) {
    len -= 1;
  }
  const trimmed = payload.subarray(0, len);
  const frame = new Uint8Array(10 + len + 2);
  frame[0] = 0xfd;
  frame[1] = len;
  frame[2] = 0;
  frame[3] = 0;
  frame[4] = (seq ?? nextTxSeq()) & 0xff;
  frame[5] = sysId & 0xff;
  frame[6] = compId & 0xff;
  frame[7] = msgId & 0xff;
  frame[8] = (msgId >> 8) & 0xff;
  frame[9] = (msgId >> 16) & 0xff;
  frame.set(trimmed, 10);
  const crc = crc16X25(frame.subarray(1, 10 + len), crcExtra);
  frame[10 + len] = crc & 0xff;
  frame[10 + len + 1] = (crc >> 8) & 0xff;
  return frame;
}

export function encodeGcsHeartbeat(seq?: number): Uint8Array {
  const payload = new Uint8Array(9);
  const view = new DataView(payload.buffer);
  view.setUint32(0, 0, true); // custom_mode
  view.setUint8(4, MAV_TYPE_GCS);
  view.setUint8(5, MAV_AUTOPILOT_INVALID);
  view.setUint8(6, 0); // base_mode
  view.setUint8(7, 4); // MAV_STATE_ACTIVE
  view.setUint8(8, 3); // mavlink_version
  return encodeMavlinkV2Frame(0, payload, MSG_META[0].crcExtra, seq);
}

export function encodeCommandLong(
  sysId: number,
  compId: number,
  command: number,
  params: [number?, number?, number?, number?, number?, number?, number?] = [],
  seq?: number,
  confirmation = 0
): Uint8Array {
  const payload = new Uint8Array(33);
  const view = new DataView(payload.buffer);
  for (let i = 0; i < 7; i++) {
    view.setFloat32(i * 4, params[i] ?? 0, true);
  }
  view.setUint16(28, command, true);
  view.setUint8(30, sysId & 0xff);
  view.setUint8(31, compId & 0xff);
  view.setUint8(32, confirmation & 0xff);
  return encodeMavlinkV2Frame(76, payload, MSG_META[76].crcExtra, seq);
}

export function encodeSetMode(
  sysId: number,
  customMode: number,
  seq?: number
): Uint8Array {
  const payload = new Uint8Array(6);
  const view = new DataView(payload.buffer);
  view.setUint32(0, customMode >>> 0, true);
  view.setUint8(4, sysId & 0xff);
  view.setUint8(5, MAV_MODE_FLAG_CUSTOM_MODE_ENABLED);
  return encodeMavlinkV2Frame(11, payload, MSG_META[11].crcExtra, seq);
}

// --- Android Capacitor USB-OTG köprüsü ---

export type UsbDeviceInfo = {
  deviceId: number;
  vendorId: number;
  productId: number;
  deviceName: string;
  productName: string;
  driver: string;
};

type UsbPluginHandle = {
  remove: () => Promise<void>;
};

type UsbSerialMavlinkPlugin = {
  listDevices: () => Promise<{ devices?: UsbDeviceInfo[] }>;
  connect: (opts: {
    deviceId?: number;
    baudRate: number;
  }) => Promise<{
    ok: boolean;
    deviceName?: string;
    baudRate?: number;
    driver?: string;
  }>;
  write: (opts: { base64: string }) => Promise<void>;
  disconnect: () => Promise<void>;
  addListener: (
    eventName: "usbData",
    listenerFunc: (event: { data?: string }) => void
  ) => Promise<UsbPluginHandle>;
};

type CapacitorWindow = Window & {
  Capacitor?: {
    Plugins?: {
      UsbSerialMavlink?: UsbSerialMavlinkPlugin;
    };
  };
};

function getUsbPlugin(): UsbSerialMavlinkPlugin | null {
  if (typeof window === "undefined") return null;
  const plugin = (window as CapacitorWindow).Capacitor?.Plugins?.UsbSerialMavlink;
  return plugin ?? null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === "function") {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }
  return Buffer.from(bytes).toString("base64");
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const buf = Buffer.from(b64, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export function isUsbOtgAvailable(): boolean {
  return getUsbPlugin() !== null;
}

export async function listUsbDevices(): Promise<UsbDeviceInfo[]> {
  const plugin = getUsbPlugin();
  if (!plugin) return [];
  const res = await plugin.listDevices();
  return Array.isArray(res?.devices) ? res.devices : [];
}

export async function connectUsb(
  deviceId: number | undefined,
  baudRate: number
): Promise<{ ok: boolean; deviceName?: string; baudRate?: number; driver?: string }> {
  const plugin = getUsbPlugin();
  if (!plugin) {
    throw new Error("USB-OTG eklentisi yalnızca Android APK içinde kullanılabilir.");
  }
  return plugin.connect({ deviceId, baudRate });
}

export async function writeUsb(bytes: Uint8Array): Promise<void> {
  const plugin = getUsbPlugin();
  if (!plugin) {
    throw new Error("USB-OTG bağlantısı aktif değil.");
  }
  await plugin.write({ base64: bytesToBase64(bytes) });
}

export async function disconnectUsb(): Promise<void> {
  const plugin = getUsbPlugin();
  if (!plugin) return;
  await plugin.disconnect();
}

export async function addUsbDataListener(
  cb: (bytes: Uint8Array) => void
): Promise<UsbPluginHandle | null> {
  const plugin = getUsbPlugin();
  if (!plugin) return null;
  return plugin.addListener("usbData", (ev) => {
    if (typeof ev?.data === "string" && ev.data.length > 0) {
      cb(base64ToBytes(ev.data));
    }
  });
}
