"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ArtificialHorizon from "./components/ArtificialHorizon";
import CompetitionPanel from "./components/CompetitionPanel";
import ConfirmDialog from "./components/ConfirmDialog";
import ConnectionDialog from "./components/ConnectionDialog";
import type { MapClickMode } from "./components/FlightMap";
import GeofencePanel from "./components/GeofencePanel";
import MissionPanel from "./components/MissionPanel";
import ParamsPanel from "./components/ParamsPanel";
import PayloadReleasePanel from "./components/PayloadReleasePanel";
import PreflightChecklist, {
  evaluatePreflightChecks,
} from "./components/PreflightChecklist";
import StatusConsole from "./components/StatusConsole";
import TelemetryChart, { type ChartPoint } from "./components/TelemetryChart";
import VehicleControlPanel from "./components/VehicleControlPanel";
import VideoStreamPanel from "./components/VideoStreamPanel";
import { evaluateAlerts, playAlertBeep } from "./lib/alerts";
import {
  apiFetch,
  DEFAULT_HOME,
  getBackendHttpUrl,
  getBackendWsUrl,
  getCustomBackendUrl,
} from "./lib/config";
import {
  downloadTelemetryCsv,
  downloadTelemetryJson,
} from "./lib/exportTelemetry";
import { checkHssZones, haversineDistanceM, offsetToLatLon } from "./lib/geo";
import {
  addUsbDataListener,
  ardupilotModeNumber,
  connectUsb,
  disconnectUsb,
  encodeCommandLong,
  encodeGcsHeartbeat,
  encodeSetMode,
  MAV_CMD_COMPONENT_ARM_DISARM,
  MAV_CMD_DO_SET_SERVO,
  MAV_CMD_NAV_RETURN_TO_LAUNCH,
  MavlinkParser,
  writeUsb,
} from "./lib/mavlinkWeb";
import { solveRelease, type ReleaseInputs } from "./lib/release";
import { loadReplay, replayDuration } from "./lib/replay";
import type {
  ConnectionStatus,
  HssZone,
  LockEvent,
  MapPoint,
  PlannedWaypoint,
  QrEvent,
  RecordingInfo,
  RivalUav,
  StatusMessage,
  TelemetryFrame,
} from "./lib/telemetry";

const FlightMap = dynamic(() => import("./components/FlightMap"), {
  ssr: false,
});

const CHART_WINDOW_S = 120;
const DEFAULT_WP_ALT_M = 95;
const HSS_STORAGE_KEY = "semahan_hss_zones";
const WAYPOINTS_STORAGE_KEY = "semahan_waypoints";
const FENCE_STORAGE_KEY = "semahan_fence_polygon";
const MAX_LIVE_EXPORT_FRAMES = 18000;

type Mode = "live" | "replay";
type MobilePane = "map" | "split" | "cockpit";
type SidebarTab =
  | "control"
  | "mission"
  | "payload"
  | "hss"
  | "competition"
  | "charts";
type ControlSubTab = "control" | "params";

const TAB_KEYS: SidebarTab[] = [
  "control",
  "mission",
  "payload",
  "hss",
  "competition",
  "charts",
];

type ViewState = {
  frame: TelemetryFrame | null;
  history: ChartPoint[];
  track: [number, number][];
};

type PendingConfirm = {
  title: string;
  description: string;
  confirmLabel: string;
  tone: "danger" | "warning" | "primary";
  action: () => Promise<void>;
} | null;

const EMPTY_VIEW: ViewState = { frame: null, history: [], track: [] };

function makeLocalDemoRivals(tSec: number): RivalUav[] {
  const origin: MapPoint = {
    lat_deg: DEFAULT_HOME.latitude,
    lon_deg: DEFAULT_HOME.longitude,
  };
  const specs = [
    { team_id: 12, rN: 260, rE: 340, omega: 0.08, phase: 0, alt: 95, spd: 22 },
    { team_id: 27, rN: 410, rE: 240, omega: -0.06, phase: 2.1, alt: 112, spd: 24 },
    { team_id: 44, rN: 190, rE: 460, omega: 0.055, phase: 4.2, alt: 82, spd: 19 },
  ];
  return specs.map((s) => {
    const a = s.phase + tSec * s.omega;
    const north = Math.sin(a) * s.rN;
    const east = Math.cos(a) * s.rE;
    const dNorth = Math.cos(a) * s.rN * s.omega;
    const dEast = -Math.sin(a) * s.rE * s.omega;
    const pt = offsetToLatLon(origin, north, east);
    const hdg = ((Math.atan2(dEast, dNorth) * 180) / Math.PI + 360) % 360;
    return {
      team_id: s.team_id,
      lat_deg: pt.lat_deg,
      lon_deg: pt.lon_deg,
      alt_m: s.alt + Math.sin(a * 2) * 4,
      hdg_deg: Math.round(hdg),
      speed_mps: s.spd,
      time_diff_ms: 80 + (s.team_id % 40),
    };
  });
}

function parseReplayFileText(text: string): TelemetryFrame[] {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("Kayıt dosyası boş.");
  }
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as TelemetryFrame[];
      }
      if (
        parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { frames?: unknown }).frames)
      ) {
        const list = (parsed as { frames: TelemetryFrame[] }).frames;
        if (list.length > 0) return list;
      }
    } catch {
      // JSONL olarak dene
    }
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const frames: TelemetryFrame[] = [];
  for (const line of lines) {
    const obj = JSON.parse(line) as TelemetryFrame;
    if (obj && typeof obj === "object" && typeof obj.time_s === "number") {
      frames.push(obj);
    }
  }
  if (frames.length === 0) {
    throw new Error("Dosyada geçerli telemetri karesi bulunamadı.");
  }
  return frames;
}

function isValidGpsCoord(lat?: number, lon?: number): boolean {
  return (
    lat !== undefined &&
    lon !== undefined &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    !(lat === 0 && lon === 0)
  );
}

function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

function formatTimer(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = Math.floor(totalSeconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function appendFrame(view: ViewState, f: TelemetryFrame): ViewState {
  const hasRealTime = f.time_s > 0 || view.history.length === 0;
  const lastPoint = view.history[view.history.length - 1];
  const history =
    !hasRealTime || (lastPoint && lastPoint.time_s === f.time_s)
      ? view.history
      : [
          ...view.history.filter((p) => p.time_s >= f.time_s - CHART_WINDOW_S),
          {
            time_s: f.time_s,
            alt_m: f.alt_m,
            airspeed_mps: f.airspeed_mps,
            battery_v: f.battery_v,
            battery_a: f.battery_a,
          },
        ];

  let track = view.track;
  if (
    f.lat_deg !== undefined &&
    f.lon_deg !== undefined &&
    !(f.lat_deg === 0 && f.lon_deg === 0)
  ) {
    const lastFix = track[track.length - 1];
    if (!lastFix || lastFix[0] !== f.lon_deg || lastFix[1] !== f.lat_deg) {
      track = [...track, [f.lon_deg, f.lat_deg]];
    }
  }

  return { frame: f, history, track };
}

function fmt(value: number, digits = 1): string {
  return (value + 0).toFixed(digits);
}

function clock(s: number): string {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

function StatTile({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="rounded-lg border border-slate-700/50 bg-[#11161f] px-2.5 py-2">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        {label}
      </div>
      <div className="mt-0.5 text-lg font-bold leading-tight tabular-nums text-white">
        {value}
      </div>
      {sub && <div className="text-[10px] tabular-nums text-slate-400">{sub}</div>}
    </div>
  );
}

export default function Home() {
  const [mode, setMode] = useState<Mode>("live");
  const [mobilePane, setMobilePane] = useState<MobilePane>("split");
  const [activeTab, setActiveTab] = useState<SidebarTab>("control");
  const [controlSubTab, setControlSubTab] = useState<ControlSubTab>("control");
  const [backendVersion, setBackendVersion] = useState(0);
  const [backendSeenReachable, setBackendSeenReachable] = useState(false);
  const [liveView, setLiveView] = useState<ViewState>(EMPTY_VIEW);
  const [wsConnected, setWsConnected] = useState(false);
  const [connStatus, setConnStatus] = useState<ConnectionStatus | null>(null);
  const [statusMessages, setStatusMessages] = useState<StatusMessage[]>([]);

  // Android Capacitor USB-OTG doğrudan MAVLink modu
  const [usbConnected, setUsbConnected] = useState(false);
  const [usbLinkOk, setUsbLinkOk] = useState(false);
  const [usbInfo, setUsbInfo] = useState<string | null>(null);

  const [frames, setFrames] = useState<TelemetryFrame[]>([]);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [replaySource, setReplaySource] = useState<string>("__demo__");
  const [recordings, setRecordings] = useState<RecordingInfo[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  const [clickMode, setClickMode] = useState<MapClickMode>("waypoint");
  const [waypoints, setWaypoints] = useState<PlannedWaypoint[]>([]);
  const [fencePolygon, setFencePolygon] = useState<MapPoint[]>([]);
  const [uploading, setUploading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [missionFeedback, setMissionFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  const [guidedTarget, setGuidedTarget] = useState<MapPoint | null>(null);
  const [commandFeedback, setCommandFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);
  const [commandBusy, setCommandBusy] = useState(false);

  // Savaşan İHA / Yarışma durumu
  const [compServerUrl, setCompServerUrl] = useState("");
  const [compTeamNumber, setCompTeamNumber] = useState(1);
  const [compDemoBackend, setCompDemoBackend] = useState(false);
  const [compDemoLocal, setCompDemoLocal] = useState(false);
  const [compLockEvents, setCompLockEvents] = useState<LockEvent[]>([]);
  const [compQrEvents, setCompQrEvents] = useState<QrEvent[]>([]);
  const [localDemoTick, setLocalDemoTick] = useState(0);
  const [selectedTargetTeamId, setSelectedTargetTeamId] = useState<number | null>(
    null
  );
  const [lockElapsedS, setLockElapsedS] = useState(0);
  const [lockRunning, setLockRunning] = useState(false);

  const [target, setTarget] = useState<MapPoint | null>(null);
  const [release, setRelease] = useState<ReleaseInputs>({
    groundspeed_mps: 20,
    altitude_m: 95,
    heading_deg: 60,
    wind_speed_mps: 4.5,
    wind_from_deg: 245,
    use_drag: true,
    mass_kg: 1.5,
    cd: 0.75,
    area_m2: 0.025,
    air_density_kgm3: 1.12,
  });

  const [hssZones, setHssZones] = useState<HssZone[]>([]);
  const [liveAutoHome, setLiveAutoHome] = useState<MapPoint | null>(null);
  const [customHomePoint, setCustomHomePoint] = useState<MapPoint | null>(null);
  const [focusTrigger, setFocusTrigger] = useState(0);
  const [armedSeconds, setArmedSeconds] = useState(0);
  const [storageReady, setStorageReady] = useState(false);
  const [liveFrameCount, setLiveFrameCount] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);
  const [customTileUrl, setCustomTileUrl] = useState("");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm>(null);

  const lastBeepRef = useRef<number>(0);
  const liveFramesRef = useRef<TelemetryFrame[]>([]);
  const replayFileInputRef = useRef<HTMLInputElement>(null);

  const usbParserRef = useRef<MavlinkParser | null>(null);
  const usbListenerRef = useRef<{ remove: () => Promise<void> } | null>(null);
  const usbHbTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const usbWatchdogRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const usbLastHbRef = useRef<number>(0);
  const usbSysIdRef = useRef<number>(1);
  const usbCompIdRef = useRef<number>(1);
  const usbFrameRef = useRef<TelemetryFrame>({ schema: 2, time_s: 0, alt_m: 0 });
  const usbStatusMsgsRef = useRef<StatusMessage[]>([]);

  const lockStartMsRef = useRef<number>(0);
  const lockLoggedRef = useRef<boolean>(false);

  // HSS, görev planı ve poligon fence'i localStorage'dan hidrasyon sonrası yükle.
  useEffect(() => {
    let cancelled = false;
    const id = setTimeout(() => {
      if (cancelled) return;
      try {
        const rawHss = window.localStorage.getItem(HSS_STORAGE_KEY);
        if (rawHss) {
          const parsedHss: unknown = JSON.parse(rawHss);
          if (Array.isArray(parsedHss)) {
            const validZones = parsedHss.filter(
              (item): item is HssZone =>
                Boolean(item) &&
                typeof item === "object" &&
                typeof (item as HssZone).id === "string" &&
                typeof (item as HssZone).name === "string" &&
                Number.isFinite((item as HssZone).lat_deg) &&
                Number.isFinite((item as HssZone).lon_deg) &&
                Number.isFinite((item as HssZone).radius_m) &&
                (item as HssZone).radius_m > 0
            );
            setHssZones(validZones);
          }
        }
        const rawWps = window.localStorage.getItem(WAYPOINTS_STORAGE_KEY);
        if (rawWps) {
          const parsedWps: unknown = JSON.parse(rawWps);
          if (Array.isArray(parsedWps)) {
            const validWps = parsedWps.filter(
              (item): item is PlannedWaypoint =>
                Boolean(item) &&
                typeof item === "object" &&
                typeof (item as PlannedWaypoint).type === "string" &&
                Number.isFinite((item as PlannedWaypoint).lat_deg) &&
                Number.isFinite((item as PlannedWaypoint).lon_deg) &&
                Number.isFinite((item as PlannedWaypoint).alt_m)
            );
            setWaypoints(validWps);
          }
        }
        const rawFence = window.localStorage.getItem(FENCE_STORAGE_KEY);
        if (rawFence) {
          const parsedFence: unknown = JSON.parse(rawFence);
          if (Array.isArray(parsedFence)) {
            const validFence = parsedFence.filter(
              (item): item is MapPoint =>
                Boolean(item) &&
                typeof item === "object" &&
                Number.isFinite((item as MapPoint).lat_deg) &&
                Number.isFinite((item as MapPoint).lon_deg)
            );
            setFencePolygon(validFence);
          }
        }
      } catch {
        // localStorage erişilemiyorsa varsayılan boş listelerle devam et
      } finally {
        setStorageReady(true);
      }
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, []);

  useEffect(() => {
    if (!storageReady) return;
    try {
      window.localStorage.setItem(HSS_STORAGE_KEY, JSON.stringify(hssZones));
    } catch {
      // Depolama kotası veya gizli mod hatalarını sessizce geç
    }
  }, [hssZones, storageReady]);

  useEffect(() => {
    if (!storageReady) return;
    try {
      window.localStorage.setItem(
        WAYPOINTS_STORAGE_KEY,
        JSON.stringify(waypoints)
      );
    } catch {
      // Depolama kotası veya gizli mod hatalarını sessizce geç
    }
  }, [waypoints, storageReady]);

  useEffect(() => {
    if (!storageReady) return;
    try {
      window.localStorage.setItem(
        FENCE_STORAGE_KEY,
        JSON.stringify(fencePolygon)
      );
    } catch {
      // Depolama kotası veya gizli mod hatalarını sessizce geç
    }
  }, [fencePolygon, storageReady]);

  // USB-OTG temizlik fonksiyonu
  const teardownUsb = useCallback(async () => {
    if (usbHbTimerRef.current) {
      clearInterval(usbHbTimerRef.current);
      usbHbTimerRef.current = null;
    }
    if (usbWatchdogRef.current) {
      clearInterval(usbWatchdogRef.current);
      usbWatchdogRef.current = null;
    }
    if (usbListenerRef.current) {
      await usbListenerRef.current.remove().catch(() => {});
      usbListenerRef.current = null;
    }
    await disconnectUsb().catch(() => {});
    usbParserRef.current = null;
    setUsbConnected(false);
    setUsbLinkOk(false);
    setUsbInfo(null);
  }, []);

  const connectUsbMode = useCallback(
    async (deviceId: number | undefined, baudRate: number) => {
      await teardownUsb();
      const res = await connectUsb(deviceId, baudRate);
      if (!res?.ok) {
        throw new Error("USB-OTG cihazı açılamadı.");
      }
      const parser = new MavlinkParser();
      usbParserRef.current = parser;
      usbLastHbRef.current = 0;
      usbFrameRef.current = {
        schema: 2,
        time_s: 0,
        alt_m: 0,
        link_ok: false,
        connection_str: `USB-OTG ${baudRate} bps`,
      };
      usbStatusMsgsRef.current = [];
      liveFramesRef.current = [];
      setLiveView(EMPTY_VIEW);
      setLiveFrameCount(0);
      setLiveAutoHome(null);
      setCustomHomePoint(null);
      setStatusMessages([]);
      setMode("live");
      setUsbConnected(true);
      setUsbLinkOk(false);
      setUsbInfo(
        `${res.deviceName ?? "USB Seri"} · ${res.driver ?? "Seri"} · ${res.baudRate ?? baudRate} bps`
      );

      const handle = await addUsbDataListener((bytes) => {
        const activeParser = usbParserRef.current;
        if (!activeParser) return;
        const packets = activeParser.feed(bytes);
        let dirty = false;
        for (const pkt of packets) {
          if (pkt.isVehicleHeartbeat) {
            usbSysIdRef.current = pkt.sysId;
            usbCompIdRef.current = pkt.compId;
            usbLastHbRef.current = Date.now();
            setUsbLinkOk(true);
          }
          if (pkt.telemetry) {
            usbFrameRef.current = {
              ...usbFrameRef.current,
              ...pkt.telemetry,
              link_ok: Date.now() - usbLastHbRef.current < 3000,
              heartbeat_age_s: usbLastHbRef.current
                ? (Date.now() - usbLastHbRef.current) / 1000
                : null,
            };
            dirty = true;
          }
          if (pkt.statusMessage) {
            usbStatusMsgsRef.current = [
              ...usbStatusMsgsRef.current,
              pkt.statusMessage,
            ].slice(-50);
            setStatusMessages(usbStatusMsgsRef.current);
          }
        }
        if (dirty) {
          const snapshot: TelemetryFrame = { ...usbFrameRef.current };
          setLiveView((v) => appendFrame(v, snapshot));
          if (isValidGpsCoord(snapshot.lat_deg, snapshot.lon_deg)) {
            setLiveAutoHome((prev) =>
              prev ?? { lat_deg: snapshot.lat_deg!, lon_deg: snapshot.lon_deg! }
            );
          }
          const buf = liveFramesRef.current;
          buf.push(snapshot);
          if (buf.length > MAX_LIVE_EXPORT_FRAMES) {
            buf.splice(0, buf.length - MAX_LIVE_EXPORT_FRAMES);
          }
          setLiveFrameCount(buf.length);
        }
      });
      usbListenerRef.current = handle;

      // 1 Hz GCS HEARTBEAT
      void writeUsb(encodeGcsHeartbeat()).catch(() => {});
      usbHbTimerRef.current = setInterval(() => {
        void writeUsb(encodeGcsHeartbeat()).catch(() => {});
      }, 1000);

      // 3s Heartbeat zaman aşımı izleyici
      usbWatchdogRef.current = setInterval(() => {
        const last = usbLastHbRef.current;
        const ok = last > 0 && Date.now() - last < 3000;
        setUsbLinkOk(ok);
        const ageS = last > 0 ? (Date.now() - last) / 1000 : null;
        usbFrameRef.current = {
          ...usbFrameRef.current,
          link_ok: ok,
          heartbeat_age_s: ageS,
        };
        setLiveView((v) =>
          v.frame ? { ...v, frame: { ...v.frame, link_ok: ok, heartbeat_age_s: ageS } } : v
        );
      }, 500);
    },
    [teardownUsb]
  );

  useEffect(() => {
    return () => {
      if (usbHbTimerRef.current) clearInterval(usbHbTimerRef.current);
      if (usbWatchdogRef.current) clearInterval(usbWatchdogRef.current);
      void usbListenerRef.current?.remove().catch(() => {});
    };
  }, []);

  // Localhost dışındaki deploy ortamlarında (özel backend kayıtlı değilse) doğrudan TEKRAR modunda başla.
  useEffect(() => {
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(
      window.location.hostname
    );
    if (!local && !getCustomBackendUrl()) {
      const id = setTimeout(() => {
        setMode("replay");
        setPlaying(true);
      }, 0);
      return () => clearTimeout(id);
    }
  }, []);

  // Canlı WebSocket bağlantısı (Tekrar veya doğrudan USB-OTG modunda açılmaz)
  useEffect(() => {
    if (mode !== "live" || usbConnected) return;

    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    function connect() {
      ws = new WebSocket(getBackendWsUrl());
      ws.onopen = () => {
        setWsConnected(true);
        setBackendSeenReachable(true);
      };
      ws.onmessage = (event) => {
        const f: TelemetryFrame = JSON.parse(event.data);
        setLiveView((v) => appendFrame(v, f));
        if (isValidGpsCoord(f.lat_deg, f.lon_deg)) {
          setLiveAutoHome((prev) =>
            prev ?? { lat_deg: f.lat_deg!, lon_deg: f.lon_deg! }
          );
        }
        const buf = liveFramesRef.current;
        buf.push(f);
        if (buf.length > MAX_LIVE_EXPORT_FRAMES) {
          buf.splice(0, buf.length - MAX_LIVE_EXPORT_FRAMES);
        }
        setLiveFrameCount(buf.length);
        if (Array.isArray(f.recent_messages)) {
          setStatusMessages(f.recent_messages);
        }
      };
      ws.onclose = () => {
        setWsConnected(false);
        if (!stopped) retry = setTimeout(connect, 2000);
      };
      ws.onerror = () => {
        ws?.close();
      };
    }
    connect();

    return () => {
      stopped = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, [mode, usbConnected, backendVersion]);

  const refreshCompetitionStatus = useCallback(async () => {
    try {
      const res = await apiFetch("/competition/status");
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data?.server_url === "string") setCompServerUrl(data.server_url);
      if (typeof data?.team_number === "number") setCompTeamNumber(data.team_number);
      setCompDemoBackend(Boolean(data?.demo_rivals_enabled));
      if (Array.isArray(data?.lock_events)) setCompLockEvents(data.lock_events);
      if (Array.isArray(data?.qr_events)) setCompQrEvents(data.qr_events);
    } catch {
      // backend kapalı olabilir
    }
  }, []);

  const refreshRecordings = useCallback(async () => {
    try {
      const res = await apiFetch("/recordings");
      if (!res.ok) return;
      const data = await res.json();
      const list: RecordingInfo[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.recordings)
          ? data.recordings
          : [];
      setRecordings(list);
    } catch {
      // backend kapalı olabilir
    }
  }, []);

  // Backend erişilebilir olduğunda kayıt listesini ve yarışma durumunu çek
  useEffect(() => {
    if (!wsConnected) return;
    const id = setTimeout(() => {
      void refreshRecordings();
      void refreshCompetitionStatus();
    }, 0);
    return () => clearTimeout(id);
  }, [wsConnected, backendVersion, refreshRecordings, refreshCompetitionStatus]);

  // Canlı modda bağlantı meta verilerini (available_modes, system_id vb.) periyodik güncelle
  useEffect(() => {
    if (mode !== "live" || !wsConnected || usbConnected) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await apiFetch("/connection/status");
        if (res.ok && !cancelled) {
          setConnStatus((await res.json()) as ConnectionStatus);
        }
      } catch {
        // sessiz geç
      }
    };
    void load();
    const id = setInterval(() => void load(), 3000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [mode, wsConnected, usbConnected, backendVersion]);

  // Yerel demo rakip animasyon sayacı (offline Replay/demo modunda)
  useEffect(() => {
    if (!compDemoLocal) return;
    const id = setInterval(() => setLocalDemoTick((t) => t + 0.25), 250);
    return () => clearInterval(id);
  }, [compDemoLocal]);

  // 4.0s Kilitlenme sayacı ve otomatik lock-event kaydı
  useEffect(() => {
    if (!lockRunning) return;
    const id = setInterval(() => {
      const elapsed = Math.min(4.0, (Date.now() - lockStartMsRef.current) / 1000);
      setLockElapsedS(elapsed);
      if (elapsed >= 4.0 && !lockLoggedRef.current) {
        lockLoggedRef.current = true;
        setLockRunning(false);
        const targetId = selectedTargetTeamId ?? 0;
        if (wsConnected) {
          void apiFetch("/competition/lock-event", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              target_team_id: targetId,
              duration_s: 4.0,
              autonomous: true,
            }),
          })
            .then((r) => (r.ok ? refreshCompetitionStatus() : null))
            .catch(() => {});
        } else {
          setCompLockEvents((prev) =>
            [
              {
                id: Date.now(),
                time_iso: new Date().toISOString(),
                target_team_id: targetId,
                duration_s: 4.0,
                autonomous: true,
              },
              ...prev,
            ].slice(0, 50)
          );
        }
      }
    }, 100);
    return () => clearInterval(id);
  }, [lockRunning, selectedTargetTeamId, wsConnected, refreshCompetitionStatus]);

  // Tekrar modunda dahili flight.json yükle
  useEffect(() => {
    if (mode !== "replay" || replaySource !== "__demo__" || frames.length > 0) return;
    let cancelled = false;
    loadReplay()
      .then((f) => {
        if (cancelled) return;
        setFrames(f);
        setReplayError(null);
      })
      .catch((e: Error) => {
        if (!cancelled) setReplayError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, replaySource, frames.length]);

  const replayView = useMemo(
    () =>
      frames.length === 0
        ? EMPTY_VIEW
        : frames.slice(0, index + 1).reduce(appendFrame, EMPTY_VIEW),
    [frames, index]
  );

  const view = mode === "replay" ? replayView : liveView;
  const frame = view.frame;
  const backendLiveReady =
    mode === "live" && !usbConnected && wsConnected && Boolean(frame?.link_ok);
  const liveReady =
    mode === "live" &&
    (usbConnected ? usbLinkOk : wsConnected && Boolean(frame?.link_ok));
  const activeConnected = usbConnected ? usbLinkOk : wsConnected;

  const displayedRivals = useMemo<RivalUav[]>(() => {
    if (Array.isArray(frame?.rivals) && frame.rivals.length > 0) {
      return frame.rivals;
    }
    if (compDemoLocal) {
      return makeLocalDemoRivals(localDemoTick);
    }
    return [];
  }, [frame, compDemoLocal, localDemoTick]);

  useEffect(() => {
    if (mode !== "replay" || !playing || frames.length === 0) return;
    if (index >= frames.length - 1) {
      const id = setTimeout(() => setPlaying(false), 0);
      return () => clearTimeout(id);
    }
    const rawGap = (frames[index + 1].time_s - frames[index].time_s) * 1000;
    const gapMs = Math.min(Math.max(rawGap / speed, 20), 1000);
    const id = setTimeout(() => setIndex((i) => i + 1), gapMs);
    return () => clearTimeout(id);
  }, [mode, playing, frames, index, speed]);

  const position = useMemo(
    () =>
      frame &&
      frame.lat_deg !== undefined &&
      frame.lon_deg !== undefined &&
      !(frame.lat_deg === 0 && frame.lon_deg === 0)
        ? { lon: frame.lon_deg, lat: frame.lat_deg, hdg: frame.hdg_deg ?? 0 }
        : null,
    [frame]
  );

  const replayAutoHome = useMemo<MapPoint | null>(() => {
    const firstValid = frames.find((f) => isValidGpsCoord(f.lat_deg, f.lon_deg));
    return firstValid
      ? { lat_deg: firstValid.lat_deg!, lon_deg: firstValid.lon_deg! }
      : null;
  }, [frames]);

  const homePoint =
    customHomePoint ?? (mode === "replay" ? replayAutoHome : liveAutoHome);

  const homeDistanceM = useMemo(
    () =>
      position && homePoint
        ? haversineDistanceM(homePoint, {
            lat_deg: position.lat,
            lon_deg: position.lon,
          })
        : null,
    [position, homePoint]
  );

  const isArmed = Boolean(frame?.armed);
  useEffect(() => {
    if (!isArmed) return;
    const id = setInterval(() => {
      setArmedSeconds((s) => s + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [isArmed]);

  const hssStatuses = useMemo(
    () =>
      checkHssZones(
        position ? { lat_deg: position.lat, lon_deg: position.lon } : null,
        hssZones
      ),
    [position, hssZones]
  );

  const preflightAuto = useMemo(
    () => evaluatePreflightChecks(frame, mode, activeConnected, hssStatuses),
    [frame, mode, activeConnected, hssStatuses]
  );

  const alerts = useMemo(
    () => evaluateAlerts(frame, mode, activeConnected, hssStatuses, fencePolygon),
    [frame, mode, activeConnected, hssStatuses, fencePolygon]
  );

  useEffect(() => {
    if (!soundEnabled || alerts.length === 0) return;
    const hasCritical = alerts.some((a) => a.severity === "critical");
    const now = Date.now();
    const interval = hasCritical ? 4000 : 12000;
    if (now - lastBeepRef.current > interval) {
      playAlertBeep(hasCritical ? "critical" : "warning");
      lastBeepRef.current = now;
    }
  }, [alerts, soundEnabled]);

  const postCommand = useCallback(
    async (
      endpoint: string,
      body?: Record<string, unknown>,
      successFallback = "Komut uygulandı."
    ) => {
      setCommandBusy(true);
      setCommandFeedback(null);
      try {
        if (usbConnected) {
          const sys = usbSysIdRef.current;
          const comp = usbCompIdRef.current;
          if (endpoint === "/command/arm") {
            const arm = Boolean(body?.arm);
            await writeUsb(
              encodeCommandLong(sys, comp, MAV_CMD_COMPONENT_ARM_DISARM, [
                arm ? 1 : 0,
              ])
            );
            setCommandFeedback({
              tone: "ok",
              text: `USB-OTG üzerinden ${arm ? "ARM" : "DISARM"} komutu gönderildi.`,
            });
            return;
          }
          if (endpoint === "/command/rtl") {
            await writeUsb(
              encodeCommandLong(sys, comp, MAV_CMD_NAV_RETURN_TO_LAUNCH, [])
            );
            setCommandFeedback({
              tone: "ok",
              text: "USB-OTG üzerinden RTL komutu gönderildi.",
            });
            return;
          }
          if (endpoint === "/command/mode") {
            const modeName = String(body?.mode ?? "").toUpperCase();
            const customMode = ardupilotModeNumber(
              modeName,
              usbFrameRef.current.vehicle_type,
              usbFrameRef.current.autopilot
            );
            if (customMode === undefined) {
              throw new Error(
                `'${modeName}' modu bu araç için USB-OTG üzerinden gönderilemiyor.`
              );
            }
            await writeUsb(encodeSetMode(sys, customMode));
            setCommandFeedback({
              tone: "ok",
              text: `USB-OTG üzerinden mod ${modeName} gönderildi.`,
            });
            return;
          }
          if (endpoint === "/command/servo") {
            const channel = Number(body?.channel ?? 9);
            const pwm = Number(body?.pwm ?? 1900);
            await writeUsb(
              encodeCommandLong(sys, comp, MAV_CMD_DO_SET_SERVO, [channel, pwm])
            );
            setCommandFeedback({
              tone: "ok",
              text: `USB-OTG CH${channel} → ${pwm} µs gönderildi.`,
            });
            return;
          }
          throw new Error("Bu komut doğrudan USB-OTG modunda desteklenmiyor.");
        }

        const res = await apiFetch(endpoint, {
          method: "POST",
          headers: body ? { "Content-Type": "application/json" } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(
            typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
          );
        }
        setCommandFeedback({
          tone: "ok",
          text: typeof data?.message === "string" ? data.message : successFallback,
        });
      } catch (err) {
        setCommandFeedback({
          tone: "err",
          text: err instanceof Error ? err.message : "Komut başarısız oldu.",
        });
      } finally {
        setCommandBusy(false);
      }
    },
    [usbConnected]
  );

  const requestRtl = useCallback(() => {
    setPendingConfirm({
      title: "ACİL RTL Başlat?",
      description:
        "Araç mevcut görevi iptal edip eve dönüş (Return To Launch) moduna geçecek.",
      confirmLabel: "ACİL RTL BAŞLAT",
      tone: "danger",
      action: () => postCommand("/command/rtl"),
    });
  }, [postCommand]);

  // Masaüstü klavye kısayolları (form alanları ve açık dialoglar dışında)
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (document.querySelector("dialog[open]")) return;
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (
        tag === "INPUT" ||
        tag === "SELECT" ||
        tag === "TEXTAREA" ||
        targetEl?.isContentEditable
      ) {
        return;
      }

      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "r") {
        if (liveReady) {
          e.preventDefault();
          requestRtl();
        }
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key >= "1" && e.key <= "6") {
        const nextTab = TAB_KEYS[Number(e.key) - 1];
        if (nextTab) {
          setActiveTab(nextTab);
        }
        return;
      }

      if (e.key.toLowerCase() === "f") {
        setFocusTrigger((n) => n + 1);
        return;
      }

      if (e.code === "Space" || e.key === " ") {
        if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY") return;
        if (mode === "replay" && frames.length > 0) {
          e.preventDefault();
          setPlaying((p) => !p);
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [liveReady, mode, frames.length, requestRtl]);

  function switchMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    setLiveView(EMPTY_VIEW);
    liveFramesRef.current = [];
    setLiveFrameCount(0);
    setLiveAutoHome(null);
    setCustomHomePoint(null);
    setArmedSeconds(0);
    setIndex(0);
    setPlaying(next === "replay");
    setMissionFeedback(null);
    setCommandFeedback(null);
    if (next === "replay") {
      setWsConnected(false);
      setStatusMessages([]);
      if (backendSeenReachable) {
        void refreshRecordings();
      }
    }
  }

  async function handleSelectReplaySource(value: string) {
    setReplaySource(value);
    setPlaying(false);
    setIndex(0);
    setReplayError(null);
    if (value === "__demo__") {
      setFrames([]);
      try {
        const demo = await loadReplay();
        setFrames(demo);
      } catch (err) {
        setReplayError(err instanceof Error ? err.message : "Demo yüklenemedi.");
      }
      return;
    }
    if (value === "__local__") return;
    try {
      const res = await apiFetch(`/recordings/${encodeURIComponent(value)}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
        );
      }
      const list = Array.isArray(data?.frames) ? (data.frames as TelemetryFrame[]) : [];
      if (list.length === 0) {
        throw new Error("Kayıt dosyası boş.");
      }
      setFrames(list);
      setPlaying(true);
    } catch (err) {
      setReplayError(
        err instanceof Error ? err.message : "Backend kaydı yüklenemedi."
      );
    }
  }

  async function handleOpenLocalReplayFile(file: File | undefined) {
    if (!file) return;
    try {
      const text = await file.text();
      const loaded = parseReplayFileText(text);
      setReplaySource("__local__");
      setFrames(loaded);
      setIndex(0);
      setReplayError(null);
      setPlaying(true);
    } catch (err) {
      setReplayError(
        err instanceof Error ? err.message : "Yerel kayıt dosyası okunamadı."
      );
    } finally {
      if (replayFileInputRef.current) replayFileInputRef.current.value = "";
    }
  }

  async function handleToggleDemoRivals(next: boolean) {
    if (wsConnected) {
      try {
        const res = await apiFetch("/competition/demo-rivals", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: next }),
        });
        if (res.ok) {
          setCompDemoBackend(next);
          setCompDemoLocal(false);
          void refreshCompetitionStatus();
          return;
        }
      } catch {
        // offline fallback'a düş
      }
    }
    setCompDemoLocal(next);
    setCompDemoBackend(false);
  }

  function handleMoveWaypoint(idx: number, lat_deg: number, lon_deg: number) {
    setWaypoints((prev) =>
      prev.map((wp, i) => (i === idx ? { ...wp, lat_deg, lon_deg } : wp))
    );
    setMissionFeedback(null);
  }

  function handleMapClick(lat_deg: number, lon_deg: number) {
    if (clickMode === "fence") {
      setFencePolygon((prev) => [...prev, { lat_deg, lon_deg }]);
      return;
    }
    if (clickMode === "target") {
      setTarget({ lat_deg, lon_deg });
      setClickMode("waypoint");
      setActiveTab("payload");
      return;
    }
    if (clickMode === "hss") {
      setHssZones((prev) => [
        ...prev,
        {
          id: `hss-${Date.now()}`,
          name: `HSS-${prev.length + 1}`,
          lat_deg,
          lon_deg,
          radius_m: 100,
        },
      ]);
      setClickMode("waypoint");
      setActiveTab("hss");
      return;
    }
    if (clickMode === "guided") {
      setGuidedTarget({ lat_deg, lon_deg });
      setClickMode("waypoint");
      if (backendLiveReady) {
        void postCommand("/command/guided-goto", {
          lat_deg,
          lon_deg,
          alt_m: Math.max(50, Math.round(frame?.alt_m ?? DEFAULT_WP_ALT_M)),
        });
      } else {
        setCommandFeedback({
          tone: "err",
          text: "GUIDED hedef göndermek için backend üzerinden canlı araç bağlantısı gerekir.",
        });
      }
      return;
    }
    setWaypoints((prev) => [
      ...prev,
      { type: "WAYPOINT", lat_deg, lon_deg, alt_m: DEFAULT_WP_ALT_M },
    ]);
    setMissionFeedback(null);
  }

  function useCurrentConditions() {
    if (!frame) return;
    setRelease((prev) => ({
      ...prev,
      groundspeed_mps:
        Math.round((frame.groundspeed_mps ?? prev.groundspeed_mps) * 10) / 10,
      altitude_m: Math.round(Math.max(1, frame.alt_m) * 10) / 10,
      heading_deg: Math.round(frame.hdg_deg ?? prev.heading_deg),
      wind_speed_mps:
        frame.wind_speed_mps !== undefined
          ? Math.round(frame.wind_speed_mps * 10) / 10
          : prev.wind_speed_mps,
      wind_from_deg:
        frame.wind_dir_deg !== undefined
          ? Math.round(frame.wind_dir_deg)
          : prev.wind_from_deg,
    }));
  }

  async function uploadMission() {
    setUploading(true);
    setMissionFeedback(null);
    try {
      const res = await apiFetch("/mission", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ waypoints }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
        );
      }
      setMissionFeedback({
        tone: "ok",
        text: `${data?.count ?? waypoints.length} görev öğesi araca yüklendi.`,
      });
    } catch (err) {
      setMissionFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Görev yüklenemedi.",
      });
    } finally {
      setUploading(false);
    }
  }

  async function downloadMission() {
    setDownloading(true);
    setMissionFeedback(null);
    try {
      const res = await apiFetch("/mission");
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
        );
      }
      const list = Array.isArray(data?.waypoints) ? data.waypoints : [];
      setWaypoints(list);
      setMissionFeedback({
        tone: "ok",
        text: `Araçtan ${list.length} görev öğesi okundu.`,
      });
    } catch (err) {
      setMissionFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Görev okunamadı.",
      });
    } finally {
      setDownloading(false);
    }
  }

  async function clearVehicleMission() {
    setMissionFeedback(null);
    try {
      const res = await apiFetch("/mission", {
        method: "DELETE",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === "string" ? data.detail : `HTTP ${res.status}`
        );
      }
      setMissionFeedback({
        tone: "ok",
        text: "Araçtaki görev temizlendi.",
      });
    } catch (err) {
      setMissionFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Görev silinemedi.",
      });
    }
  }

  const activeSeq =
    frame?.wp_seq !== undefined && frame.wp_seq >= 1 ? frame.wp_seq : null;

  const solution = release.altitude_m > 0 ? solveRelease(release) : null;
  const releasePoint =
    target && solution
      ? offsetToLatLon(target, solution.offset_north_m, solution.offset_east_m)
      : null;
  const releaseDistM = solution
    ? Math.hypot(solution.offset_north_m, solution.offset_east_m)
    : 0;

  function addDropToMission() {
    if (!releasePoint) return;
    setWaypoints((prev) => [
      ...prev,
      {
        type: "WAYPOINT",
        lat_deg: releasePoint.lat_deg,
        lon_deg: releasePoint.lon_deg,
        alt_m: Math.max(10, Math.round(release.altitude_m)),
      },
      {
        type: "DO_SET_SERVO",
        lat_deg: 0,
        lon_deg: 0,
        alt_m: 0,
        servo_channel: 9,
        pwm: 1900,
      },
    ]);
    setMissionFeedback({
      tone: "ok",
      text: "Bırakma noktası ve CH9 servo tetik komutu göreve eklendi.",
    });
    setActiveTab("mission");
  }

  const totalS = replayDuration(frames);
  const elapsedS =
    frames.length > 0 ? frames[index].time_s - frames[0].time_s : 0;

  const linkLabel =
    mode === "replay"
      ? "TEKRAR"
      : usbConnected
        ? usbLinkOk
          ? "USB-OTG"
          : "USB BEKLİYOR"
        : !wsConnected
          ? "SUNUCU YOK"
          : frame?.link_ok
            ? "BAĞLI"
            : "SİNYAL YOK";

  const linkColor =
    mode === "replay"
      ? "text-orange-300 border-orange-500/40 bg-orange-500/15"
      : usbConnected
        ? usbLinkOk
          ? "text-emerald-300 border-emerald-500/40 bg-emerald-500/15"
          : "text-amber-300 border-amber-500/40 bg-amber-500/15"
        : !wsConnected
          ? "text-red-300 border-red-500/40 bg-red-500/15"
          : frame?.link_ok
            ? "text-emerald-300 border-emerald-500/40 bg-emerald-500/15"
            : "text-amber-300 border-amber-500/40 bg-amber-500/15";

  const linkDot =
    mode === "replay"
      ? "bg-orange-400"
      : usbConnected
        ? usbLinkOk
          ? "bg-emerald-400"
          : "bg-amber-400"
        : !wsConnected
          ? "bg-red-500"
          : frame?.link_ok
            ? "bg-emerald-400"
            : "bg-amber-400";

  const exportCount = mode === "replay" ? frames.length : liveFrameCount;

  const statusPills = (
    <>
      <span
        className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-bold xl:px-2.5 xl:text-[11px] ${linkColor}`}
      >
        <span className={`h-2 w-2 rounded-full ${linkDot}`} />
        {linkLabel}
      </span>
      <span
        className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold xl:px-2.5 xl:text-[11px] ${
          frame?.armed
            ? "border-red-500/50 bg-red-500/20 text-red-200"
            : "border-slate-600/60 bg-slate-800/60 text-slate-300"
        }`}
      >
        {frame?.armed ? "ARMED" : "DISARMED"}
      </span>
      <span className="shrink-0 whitespace-nowrap rounded-full border border-sky-500/35 bg-[#2965af]/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-200 xl:px-2.5 xl:text-[11px]">
        {frame?.flight_mode ?? "—"}
      </span>
      <span className="shrink-0 whitespace-nowrap rounded-full border border-slate-700 bg-[#11161f] px-2 py-0.5 text-[10px] tabular-nums text-slate-200 xl:px-2.5 xl:text-[11px]">
        GPS: {frame?.gps_fix_label ?? "—"}
        {frame?.gps_sats !== undefined ? ` (${frame.gps_sats})` : ""}
      </span>
      <span className="shrink-0 whitespace-nowrap rounded-full border border-slate-700 bg-[#11161f] px-2 py-0.5 text-[10px] tabular-nums text-slate-200 xl:px-2.5 xl:text-[11px]">
        Pil: {frame?.battery_pct !== undefined ? `%${frame.battery_pct}` : "—"}
        {frame?.battery_v !== undefined ? ` · ${frame.battery_v.toFixed(1)}V` : ""}
      </span>
      <span className="shrink-0 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] tabular-nums text-emerald-200 xl:px-2.5 xl:text-[11px]">
        Home: {homeDistanceM !== null ? formatDistance(homeDistanceM) : "—"}
      </span>
      <span
        className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] tabular-nums xl:px-2.5 xl:text-[11px] ${
          isArmed
            ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
            : "border-slate-700 bg-[#11161f] text-slate-300"
        }`}
      >
        Süre: {formatTimer(armedSeconds)}
      </span>
    </>
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[#090c11] text-white">
      {/* Üst Header */}
      <header className="safe-top safe-x flex shrink-0 items-center justify-between gap-2 border-b border-slate-700/50 bg-[#0d121a] pb-2">
        <div className="flex min-w-0 items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/semahan-logo-dark.svg"
            alt="SEMAHAN İHA Takımı"
            className="h-7 w-auto shrink-0 object-contain sm:h-8"
          />
          <div className="hidden border-l border-slate-700/70 pl-3 xl:block">
            <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-sky-400">
              Yer Kontrol İstasyonu
            </div>
            <div className="text-[10px] text-slate-400">
              {frame?.vehicle_type ?? "Sabit Kanat"} · {frame?.autopilot ?? "MAVLink v2"}
            </div>
          </div>
        </div>

        {/* Orta durum rozetleri (masaüstü) */}
        <div className="hidden min-w-0 items-center gap-1.5 lg:flex xl:gap-2">
          {statusPills}
        </div>

        {/* Sağ eylemler */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            className={`hidden whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-medium transition-colors sm:inline-flex ${
              soundEnabled
                ? "border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700"
                : "border-slate-700/70 bg-transparent text-slate-500 hover:text-slate-300"
            }`}
            title="Sesli ikaz"
          >
            {soundEnabled ? "Ses Açık" : "Sessiz"}
          </button>
          <button
            type="button"
            onClick={() => setVideoOpen((v) => !v)}
            className={`whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-medium transition-colors sm:px-2.5 ${
              videoOpen
                ? "border-[#3b82f6] bg-[#2965af] text-white"
                : "border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700"
            }`}
          >
            FPV
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="whitespace-nowrap rounded-md border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 sm:px-2.5"
          >
            Bağlantı
          </button>
          <div className="flex shrink-0 overflow-hidden rounded-md border border-slate-600 text-[10.5px] font-semibold sm:text-[11px]">
            {(
              [
                ["live", "CANLI"],
                ["replay", "TEKRAR"],
              ] as [Mode, string][]
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => switchMode(m)}
                className={`whitespace-nowrap px-2 py-1 transition-colors sm:px-2.5 ${
                  mode === m
                    ? m === "replay"
                      ? "bg-[#d95926] text-white"
                      : "bg-[#2965af] text-white"
                    : "bg-[#11161f] text-slate-400 hover:text-white"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Mobil / Tablet yatay kaydırılabilir durum rozet şeridi */}
      <div
        role="region"
        aria-label="Telemetri durum özeti"
        tabIndex={0}
        className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-slate-700/50 bg-[#0b1017] px-2.5 py-1.5 lg:hidden"
      >
        {statusPills}
      </div>

      {/* Mobil / Tablet görünüm seçici */}
      <div
        role="group"
        aria-label="Mobil görünüm seçici"
        className="grid shrink-0 grid-cols-3 border-b border-slate-700/50 bg-[#0d121a] lg:hidden"
      >
        {(
          [
            ["map", "Harita"],
            ["split", "Bölünmüş"],
            ["cockpit", "Kokpit"],
          ] as [MobilePane, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={mobilePane === id}
            onClick={() => setMobilePane(id)}
            className={`min-h-[38px] border-b-2 text-xs font-semibold transition-colors ${
              mobilePane === id
                ? "border-[#3b82f6] bg-[#11161f] text-white"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Ana Kokpit */}
      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Sol: Harita + Uyarı Şeridi + FPV PiP + Tekrar Çubuğu */}
        <section
          className={`relative min-w-0 flex-col ${
            mobilePane === "cockpit"
              ? "hidden lg:flex lg:flex-1"
              : mobilePane === "map"
                ? "flex min-h-0 flex-1"
                : "flex h-[46%] min-h-[190px] shrink-0 lg:h-auto lg:min-h-0 lg:flex-1"
          }`}
        >
          {/* Güvenlik uyarı şeridi */}
          {alerts.length > 0 && (
            <div
              role="alert"
              className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-red-500/40 bg-red-950/70 px-2.5 py-1 text-[11px] sm:gap-2 sm:px-3 sm:py-1.5 sm:text-xs"
            >
              {alerts.map((a) => (
                <span
                  key={a.id}
                  className={`rounded px-2 py-0.5 font-semibold ${
                    a.severity === "critical"
                      ? "bg-red-600 text-white"
                      : "bg-amber-500/90 text-slate-950"
                  }`}
                >
                  {a.message}
                </span>
              ))}
            </div>
          )}

          {/* Backend kapalıyken dostane öneri */}
          {mode === "live" && !wsConnected && !usbConnected && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-950/40 px-2.5 py-1.5 text-[11px] text-amber-100 sm:flex-nowrap sm:gap-3 sm:px-3 sm:text-xs">
              <span className="min-w-0" suppressHydrationWarning>
                Backend ({getBackendHttpUrl()}) yanıt vermiyor. Canlı telemetri için backend&apos;i başlatın veya demo uçuşunu izleyin.
              </span>
              <button
                type="button"
                onClick={() => switchMode("replay")}
                className="shrink-0 rounded bg-[#d95926] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#ea6a36]"
              >
                Tekrar Moduna Geç
              </button>
            </div>
          )}

          <div className="relative min-h-0 flex-1">
            <FlightMap
              track={view.track}
              position={position}
              waypoints={waypoints}
              activeSeq={activeSeq}
              target={target}
              releasePoint={releasePoint}
              guidedTarget={guidedTarget}
              hssStatuses={hssStatuses}
              clickMode={clickMode}
              onChangeClickMode={setClickMode}
              onMapClick={handleMapClick}
              customTileUrl={customTileUrl}
              homePoint={homePoint}
              focusTrigger={focusTrigger}
              fencePolygon={fencePolygon}
              onMoveWaypoint={handleMoveWaypoint}
              rivals={displayedRivals}
            />
            <VideoStreamPanel
              open={videoOpen}
              onClose={() => setVideoOpen(false)}
              lockElapsedS={lockElapsedS}
              lockRunning={lockRunning}
              targetTeamId={selectedTargetTeamId}
            />
          </div>

          {mode === "replay" && (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-slate-700/60 bg-[#0d121a] px-2.5 py-1.5 sm:gap-2 sm:px-3 sm:py-2">
              <select
                aria-label="Kayıt kaynağı"
                value={replaySource}
                onChange={(e) => void handleSelectReplaySource(e.target.value)}
                className="max-w-[160px] shrink-0 rounded-md border border-slate-600 bg-[#11161f] px-2 py-1 text-[11px] text-slate-200"
              >
                <option value="__demo__">Dahili Demo (Ankara)</option>
                {replaySource === "__local__" && (
                  <option value="__local__">Yerel Dosya</option>
                )}
                {recordings.map((rec) => (
                  <option key={rec.name} value={rec.name}>
                    {rec.name} ({rec.frame_count})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => replayFileInputRef.current?.click()}
                className="shrink-0 rounded-md border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
              >
                Dosya Aç
              </button>
              <input
                ref={replayFileInputRef}
                type="file"
                accept=".json,.jsonl,application/json"
                className="hidden"
                onChange={(e) =>
                  void handleOpenLocalReplayFile(e.target.files?.[0])
                }
              />

              {replayError ? (
                <span className="text-xs text-red-400">{replayError}</span>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setPlaying((p) => !p)}
                    disabled={frames.length === 0}
                    className="w-20 shrink-0 rounded-md bg-[#d95926] py-1 text-[11px] font-bold uppercase tracking-wider text-white hover:bg-[#ea6a36] disabled:opacity-40"
                  >
                    {playing ? "Duraklat" : "Oynat"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIndex(0);
                      setPlaying(true);
                    }}
                    disabled={frames.length === 0}
                    className="shrink-0 rounded-md border border-slate-600 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800 disabled:opacity-40 sm:px-2.5"
                  >
                    Başa Sar
                  </button>
                  <select
                    aria-label="Oynatma hızı"
                    value={speed}
                    onChange={(e) => setSpeed(Number(e.target.value))}
                    className="shrink-0 rounded-md border border-slate-600 bg-[#11161f] px-2 py-1 font-mono text-[11px] text-slate-200"
                  >
                    <option value={0.5}>0.5x</option>
                    <option value={1}>1x</option>
                    <option value={2}>2x</option>
                    <option value={4}>4x</option>
                  </select>
                  <input
                    type="range"
                    aria-label="Uçuş zaman çubuğu"
                    min={0}
                    max={Math.max(frames.length - 1, 0)}
                    value={index}
                    onChange={(e) => setIndex(Number(e.target.value))}
                    disabled={frames.length === 0}
                    className="h-1.5 min-w-[90px] flex-1 cursor-pointer accent-[#d95926]"
                  />
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                    {clock(elapsedS)} / {clock(totalS)}
                  </span>
                </>
              )}
            </div>
          )}
        </section>

        {/* Sağ Kokpit Paneli (mobilde tam genişlik, lg'de 400px) */}
        <aside
          className={`w-full flex-col border-t border-slate-700/50 bg-[#0d121a] lg:w-[400px] lg:shrink-0 lg:border-l lg:border-t-0 ${
            mobilePane === "map"
              ? "hidden lg:flex lg:overflow-hidden"
              : "cockpit-scroll safe-scroll-bottom flex min-h-0 flex-1 overflow-y-auto lg:flex-none lg:overflow-hidden lg:pb-0"
          }`}
        >
          <div className="shrink-0 space-y-2.5 border-b border-slate-700/50 p-3">
            <ArtificialHorizon
              rollDeg={frame?.roll_deg}
              pitchDeg={frame?.pitch_deg}
              headingDeg={frame?.hdg_deg}
              airspeedMps={frame?.airspeed_mps}
              altitudeM={frame?.alt_m}
              climbMps={frame?.climb_mps}
              flightMode={frame?.flight_mode}
              armed={frame?.armed}
            />
            <div className="grid grid-cols-3 gap-2">
              <StatTile
                label="İrtifa"
                value={frame ? `${fmt(frame.alt_m)} m` : "—"}
                sub={frame?.climb_mps !== undefined ? `VSI ${frame.climb_mps >= 0 ? "+" : ""}${fmt(frame.climb_mps)}` : undefined}
              />
              <StatTile
                label="Hava Hızı"
                value={frame?.airspeed_mps !== undefined ? `${fmt(frame.airspeed_mps)} m/s` : "—"}
                sub={frame?.throttle_pct !== undefined ? `Gaz %${frame.throttle_pct}` : undefined}
              />
              <StatTile
                label="Yer Hızı"
                value={frame?.groundspeed_mps !== undefined ? `${fmt(frame.groundspeed_mps)} m/s` : "—"}
                sub={frame?.hdg_deg !== undefined ? `HDG ${Math.round(frame.hdg_deg)}°` : undefined}
              />
              <StatTile
                label="Batarya"
                value={frame?.battery_v !== undefined ? `${fmt(frame.battery_v, 2)} V` : "—"}
                sub={frame?.battery_a !== undefined ? `${fmt(frame.battery_a, 1)} A` : undefined}
              />
              <StatTile
                label="Şarj"
                value={frame?.battery_pct !== undefined ? `%${frame.battery_pct}` : "—"}
                sub={frame?.link_quality_pct !== undefined ? `RF %${frame.link_quality_pct}` : undefined}
              />
              <StatTile
                label="GPS"
                value={frame?.gps_fix_label ?? "—"}
                sub={frame?.gps_sats !== undefined ? `${frame.gps_sats} uydu` : undefined}
              />
            </div>
          </div>

          {/* Sekmeler */}
          <nav
            aria-label="Kokpit sekmeleri"
            className="grid shrink-0 grid-cols-6 border-b border-slate-700/50 bg-[#0b1017] text-[10px] font-semibold sm:text-[11px]"
          >
            {(
              [
                ["control", "Kontrol"],
                ["mission", "Görev"],
                ["payload", "Yük"],
                ["hss", "HSS"],
                ["competition", "Yarışma"],
                ["charts", "Grafik"],
              ] as [SidebarTab, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`min-h-[38px] whitespace-nowrap border-b-2 px-0.5 py-2.5 transition-colors lg:min-h-0 ${
                  activeTab === id
                    ? "border-[#3b82f6] bg-[#11161f] text-white"
                    : "border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {/* Aktif sekme içeriği */}
          <div className="space-y-3 p-3 lg:cockpit-scroll lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
            {activeTab === "control" && (
              <>
                <div
                  role="group"
                  aria-label="Kontrol alt sekme"
                  className="grid grid-cols-2 gap-1 rounded-lg border border-slate-700/50 bg-[#0b1017] p-1 text-[11px] font-semibold"
                >
                  {(
                    [
                      ["control", "Kontrol"],
                      ["params", "Parametreler"],
                    ] as [ControlSubTab, string][]
                  ).map(([subId, label]) => (
                    <button
                      key={subId}
                      type="button"
                      aria-pressed={controlSubTab === subId}
                      onClick={() => setControlSubTab(subId)}
                      className={`rounded-md py-1.5 transition-colors ${
                        controlSubTab === subId
                          ? "bg-[#2965af] text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {controlSubTab === "params" ? (
                  <ParamsPanel
                    liveReady={backendLiveReady}
                    backendReachable={wsConnected}
                  />
                ) : (
                  <>
                    <PreflightChecklist
                      frame={frame}
                      mode={mode}
                      wsConnected={activeConnected}
                      hssStatuses={hssStatuses}
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700/50 bg-[#11161f] px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          Home Noktası
                        </div>
                        <div className="font-mono text-[11px] tabular-nums text-emerald-200">
                          {homePoint
                            ? `${homePoint.lat_deg.toFixed(5)}, ${homePoint.lon_deg.toFixed(5)}`
                            : "İlk GPS bekleniyor"}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={!position}
                        onClick={() => {
                          if (!position) return;
                          setCustomHomePoint({
                            lat_deg: position.lat,
                            lon_deg: position.lon,
                          });
                        }}
                        className="shrink-0 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        Mevcut Konumu Home Yap
                      </button>
                    </div>

                    <VehicleControlPanel
                      frame={frame}
                      liveReady={liveReady}
                      availableModes={connStatus?.available_modes ?? []}
                      commandBusy={commandBusy}
                      commandFeedback={commandFeedback}
                      onRequestArm={(arm) => {
                        const failedWarning =
                          arm && preflightAuto.failedLabels.length > 0
                            ? `Uyarı: Eksik otomatik kontroller — ${preflightAuto.failedLabels.join(", ")}. `
                            : "";
                        setPendingConfirm({
                          title: arm ? "Aracı ARM Et?" : "Aracı DISARM Et?",
                          description: arm
                            ? `${failedWarning}Pervaneler ve motorlar aktif hale getirilecek. Saha güvenliğini kontrol ettiniz mi?`
                            : "Motor gücü kesilecek. Uçuşta DISARM tehlikelidir.",
                          confirmLabel: arm ? "Evet, ARM Et" : "Evet, DISARM Et",
                          tone: arm ? "warning" : "danger",
                          action: () => postCommand("/command/arm", { arm }),
                        });
                      }}
                      onRequestRtl={requestRtl}
                      onSelectMode={(m) =>
                        void postCommand("/command/mode", { mode: m })
                      }
                      onRequestServo={(channel, pwm) =>
                        setPendingConfirm({
                          title: "Faydalı Yük / Servo Tetikle?",
                          description: `CH${channel} kanalına ${pwm} µs PWM sinyali gönderilecek ve yük bırakma mekanizması çalışabilir.`,
                          confirmLabel: "Tetikle",
                          tone: "warning",
                          action: () =>
                            postCommand("/command/servo", { channel, pwm }),
                        })
                      }
                    />
                  </>
                )}
              </>
            )}

            {activeTab === "mission" && (
              <MissionPanel
                waypoints={waypoints}
                onChangeWaypoints={setWaypoints}
                activeSeq={activeSeq}
                wpDistM={frame?.wp_dist_m}
                home={
                  homePoint ??
                  (position
                    ? { lat_deg: position.lat, lon_deg: position.lon }
                    : { lat_deg: DEFAULT_HOME.latitude, lon_deg: DEFAULT_HOME.longitude })
                }
                fencePolygon={fencePolygon}
                liveReady={backendLiveReady}
                uploading={uploading}
                downloading={downloading}
                feedback={missionFeedback}
                onFeedback={setMissionFeedback}
                onUpload={() => void uploadMission()}
                onDownload={() => void downloadMission()}
                onRequestClearVehicle={() =>
                  setPendingConfirm({
                    title: "Araçtaki Görevi Sil?",
                    description:
                      "Otopilot hafızasındaki tüm görev öğeleri kalıcı olarak silinecek.",
                    confirmLabel: "Görevi Sil",
                    tone: "danger",
                    action: () => clearVehicleMission(),
                  })
                }
              />
            )}

            {activeTab === "payload" && (
              <PayloadReleasePanel
                target={target}
                releasePoint={releasePoint}
                release={release}
                solution={solution}
                releaseDistM={releaseDistM}
                armingTargetMode={clickMode === "target"}
                onToggleTargetMode={() =>
                  setClickMode((m) => (m === "target" ? "waypoint" : "target"))
                }
                onChangeRelease={setRelease}
                onUseCurrent={useCurrentConditions}
                hasFrame={Boolean(frame)}
                onAddDropToMission={addDropToMission}
              />
            )}

            {activeTab === "hss" && (
              <GeofencePanel
                zones={hssZones}
                statuses={hssStatuses}
                onChangeZones={setHssZones}
                armingHssMode={clickMode === "hss"}
                onToggleHssMode={() =>
                  setClickMode((m) => (m === "hss" ? "waypoint" : "hss"))
                }
                fencePolygon={fencePolygon}
                onChangeFencePolygon={setFencePolygon}
                armingFenceMode={clickMode === "fence"}
                onToggleFenceMode={() =>
                  setClickMode((m) => (m === "fence" ? "waypoint" : "fence"))
                }
                backendReachable={wsConnected}
                liveReady={backendLiveReady}
              />
            )}

            {activeTab === "competition" && (
              <CompetitionPanel
                frame={frame}
                position={position}
                rivals={displayedRivals}
                demoRivalsEnabled={wsConnected ? compDemoBackend : compDemoLocal}
                demoRivalsLocal={compDemoLocal && !wsConnected}
                onDemoRivalsToggle={handleToggleDemoRivals}
                backendReachable={wsConnected}
                liveReady={backendLiveReady}
                serverUrl={compServerUrl}
                teamNumber={compTeamNumber}
                onServerUrlChange={setCompServerUrl}
                onTeamNumberChange={setCompTeamNumber}
                lockElapsedS={lockElapsedS}
                lockRunning={lockRunning}
                onToggleLock={() => {
                  if (lockRunning) {
                    setLockRunning(false);
                  } else {
                    const startingFresh = lockElapsedS >= 4.0;
                    const baseElapsed = startingFresh ? 0 : lockElapsedS;
                    if (startingFresh) {
                      setLockElapsedS(0);
                      lockLoggedRef.current = false;
                    }
                    lockStartMsRef.current = Date.now() - baseElapsed * 1000;
                    setLockRunning(true);
                  }
                }}
                onResetLock={() => {
                  setLockRunning(false);
                  setLockElapsedS(0);
                  lockLoggedRef.current = false;
                }}
                selectedTargetTeamId={selectedTargetTeamId}
                onSelectTargetTeamId={setSelectedTargetTeamId}
                onTrackRival={(rival) => {
                  setGuidedTarget({
                    lat_deg: rival.lat_deg,
                    lon_deg: rival.lon_deg,
                  });
                  if (backendLiveReady) {
                    void postCommand("/command/guided-goto", {
                      lat_deg: rival.lat_deg,
                      lon_deg: rival.lon_deg,
                      alt_m: Math.max(50, Math.round(rival.alt_m || DEFAULT_WP_ALT_M)),
                    });
                  }
                }}
                lockEvents={compLockEvents}
                qrEvents={compQrEvents}
                onRefreshStatus={() => void refreshCompetitionStatus()}
                onAppendLocalQrEvent={(ev) =>
                  setCompQrEvents((prev) => [ev, ...prev].slice(0, 50))
                }
              />
            )}

            {activeTab === "charts" && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700/50 bg-[#11161f] px-3 py-2 text-xs">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Telemetri Dışa Aktar
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-slate-300">
                      {exportCount} kayıtlı kare
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={exportCount === 0}
                      onClick={() =>
                        downloadTelemetryCsv(
                          mode === "replay" ? frames : liveFramesRef.current,
                          `semahan-${mode}`
                        )
                      }
                      className="rounded-md border border-sky-500/40 bg-[#2965af]/25 px-2.5 py-1.5 text-[11px] font-semibold text-sky-200 transition-colors hover:bg-[#2965af]/45 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      CSV İndir
                    </button>
                    <button
                      type="button"
                      disabled={exportCount === 0}
                      onClick={() =>
                        downloadTelemetryJson(
                          mode === "replay" ? frames : liveFramesRef.current,
                          `semahan-${mode}`
                        )
                      }
                      className="rounded-md border border-slate-600 bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition-colors hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      JSON İndir
                    </button>
                  </div>
                </div>
                <TelemetryChart
                  title="İrtifa & Hava Hızı"
                  data={view.history}
                  domain={[0, "auto"]}
                  series={[
                    { key: "alt_m", label: "İrtifa", color: "#3b82f6", unit: "m" },
                    { key: "airspeed_mps", label: "IAS", color: "#22d3ee", unit: "m/s" },
                  ]}
                />
                <TelemetryChart
                  title="Batarya & Akım"
                  data={view.history}
                  series={[
                    { key: "battery_v", label: "Voltaj", color: "#f97316", unit: "V" },
                    { key: "battery_a", label: "Akım", color: "#facc15", unit: "A" },
                  ]}
                />
                <StatusConsole messages={statusMessages} />
              </div>
            )}
          </div>
        </aside>
      </main>

      {/* Bağlantı ve Ayarlar Modalı */}
      <ConnectionDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        connectionStatus={connStatus}
        onStatusChange={setConnStatus}
        customTileUrl={customTileUrl}
        onCustomTileUrlChange={setCustomTileUrl}
        soundEnabled={soundEnabled}
        onSoundEnabledChange={setSoundEnabled}
        backendReachable={wsConnected}
        onBackendUrlUpdated={() => setBackendVersion((v) => v + 1)}
        usbConnected={usbConnected}
        usbInfo={usbInfo}
        onConnectUsb={connectUsbMode}
        onDisconnectUsb={teardownUsb}
      />

      {/* Kritik Komut Onay Modalı */}
      <ConfirmDialog
        open={pendingConfirm !== null}
        title={pendingConfirm?.title ?? ""}
        description={pendingConfirm?.description ?? ""}
        confirmLabel={pendingConfirm?.confirmLabel ?? "Onayla"}
        tone={pendingConfirm?.tone ?? "danger"}
        onCancel={() => setPendingConfirm(null)}
        onConfirm={() => {
          const action = pendingConfirm?.action;
          setPendingConfirm(null);
          if (action) void action();
        }}
      />
    </div>
  );
}
