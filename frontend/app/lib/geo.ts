import type {
  HssStatus,
  HssZone,
  MapPoint,
  PlannedWaypoint,
  WaypointCommandType,
} from "./telemetry";

const EARTH_RADIUS_M = 6371000;
const M_PER_DEG_LAT = 111320;
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

export function offsetToLatLon(
  origin: MapPoint,
  north_m: number,
  east_m: number
): MapPoint {
  const mPerDegLon = M_PER_DEG_LAT * Math.cos(origin.lat_deg * DEG);
  return {
    lat_deg: origin.lat_deg + north_m / M_PER_DEG_LAT,
    lon_deg: origin.lon_deg + east_m / mPerDegLon,
  };
}

export function haversineDistanceM(a: MapPoint, b: MapPoint): number {
  const dLat = (b.lat_deg - a.lat_deg) * DEG;
  const dLon = (b.lon_deg - a.lon_deg) * DEG;
  const lat1 = a.lat_deg * DEG;
  const lat2 = b.lat_deg * DEG;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const h =
    sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDeg(a: MapPoint, b: MapPoint): number {
  const lat1 = a.lat_deg * DEG;
  const lat2 = b.lat_deg * DEG;
  const dLon = (b.lon_deg - a.lon_deg) * DEG;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * RAD + 360) % 360;
}

export function makeCirclePolygon(
  center: MapPoint,
  radiusM: number,
  steps = 48
): [number, number][][] {
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * 2 * Math.PI;
    const p = offsetToLatLon(
      center,
      Math.cos(angle) * radiusM,
      Math.sin(angle) * radiusM
    );
    ring.push([p.lon_deg, p.lat_deg]);
  }
  return [ring];
}

export function checkHssZones(
  position: MapPoint | null,
  zones: HssZone[],
  warningMarginM = 40
): HssStatus[] {
  if (!position) {
    return zones.map((zone) => ({
      zone,
      distance_m: Infinity,
      clearance_m: Infinity,
      status: "safe",
    }));
  }
  return zones.map((zone) => {
    const dist = haversineDistanceM(position, {
      lat_deg: zone.lat_deg,
      lon_deg: zone.lon_deg,
    });
    const clearance = dist - zone.radius_m;
    const status =
      clearance <= 0
        ? "breach"
        : clearance <= warningMarginM
          ? "warning"
          : "safe";
    return {
      zone,
      distance_m: Math.round(dist),
      clearance_m: Math.round(clearance),
      status,
    };
  });
}

export function computeRouteStats(
  waypoints: PlannedWaypoint[],
  cruiseSpeedMps = 20
): { totalDistanceM: number; estimatedTimeS: number } {
  const navWps = waypoints.filter(
    (wp) =>
      wp.type !== "DO_SET_SERVO" && wp.type !== "RTL" && wp.lat_deg !== 0
  );
  let total = 0;
  for (let i = 1; i < navWps.length; i++) {
    total += haversineDistanceM(navWps[i - 1], navWps[i]);
  }
  const speed = Math.max(1, cruiseSpeedMps);
  return {
    totalDistanceM: Math.round(total),
    estimatedTimeS: Math.round(total / speed),
  };
}

const WP_TO_CMD_ID: Record<WaypointCommandType, number> = {
  WAYPOINT: 16,
  LOITER_UNLIM: 17,
  LOITER_TURNS: 18,
  RTL: 20,
  LAND: 21,
  TAKEOFF: 22,
  DO_SET_SERVO: 183,
};

const CMD_ID_TO_WP: Record<number, WaypointCommandType> = {
  16: "WAYPOINT",
  17: "LOITER_UNLIM",
  18: "LOITER_TURNS",
  20: "RTL",
  21: "LAND",
  22: "TAKEOFF",
  183: "DO_SET_SERVO",
};

/**
 * Mission Planner / QGroundControl uyumlu QGC WPL 110 dışa aktarımı.
 */
export function exportQgcWpl110(
  waypoints: PlannedWaypoint[],
  home: MapPoint
): string {
  const lines: string[] = ["QGC WPL 110"];
  // seq 0: home
  lines.push(
    `0\t1\t0\t16\t0\t0\t0\t0\t${home.lat_deg.toFixed(7)}\t${home.lon_deg.toFixed(7)}\t0\t1`
  );
  waypoints.forEach((wp, idx) => {
    const seq = idx + 1;
    const cmdId = WP_TO_CMD_ID[wp.type] ?? 16;
    const frame = wp.type === "DO_SET_SERVO" ? 2 : 3;
    let p1 = 0;
    let p2 = 0;
    let p3 = 0;
    const p4 = 0;
    if (wp.type === "WAYPOINT") {
      p1 = wp.hold_s ?? 0;
      p2 = wp.radius_m ?? 0;
    } else if (wp.type === "TAKEOFF") {
      p1 = wp.pitch_deg ?? 15;
    } else if (wp.type === "LOITER_UNLIM") {
      p3 = wp.radius_m ?? 50;
    } else if (wp.type === "LOITER_TURNS") {
      p1 = wp.turns ?? 2;
      p3 = wp.radius_m ?? 50;
    } else if (wp.type === "DO_SET_SERVO") {
      p1 = wp.servo_channel ?? 9;
      p2 = wp.pwm ?? 1900;
    }
    const lat = wp.type === "DO_SET_SERVO" ? 0 : wp.lat_deg;
    const lon = wp.type === "DO_SET_SERVO" ? 0 : wp.lon_deg;
    const alt = wp.type === "DO_SET_SERVO" ? 0 : wp.alt_m;
    lines.push(
      `${seq}\t0\t${frame}\t${cmdId}\t${p1}\t${p2}\t${p3}\t${p4}\t${lat.toFixed(7)}\t${lon.toFixed(7)}\t${alt.toFixed(2)}\t1`
    );
  });
  return lines.join("\n") + "\n";
}

/**
 * QGC WPL 110 (.waypoints) dosya içeriğini parse eder.
 */
export function parseQgcWpl110(text: string): PlannedWaypoint[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0 || !lines[0].startsWith("QGC WPL")) {
    throw new Error("Geçersiz dosya formatı: 'QGC WPL 110' başlığı bulunamadı.");
  }
  const result: PlannedWaypoint[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(/\s+/);
    if (cols.length < 12) continue;
    const seq = Number(cols[0]);
    if (seq === 0) continue; // home atla
    const cmdId = Number(cols[3]);
    const wpType = CMD_ID_TO_WP[cmdId] ?? "WAYPOINT";
    const p1 = Number(cols[4]) || 0;
    const p2 = Number(cols[5]) || 0;
    const p3 = Number(cols[6]) || 0;
    const lat_deg = Number(cols[8]) || 0;
    const lon_deg = Number(cols[9]) || 0;
    const alt_m = Number(cols[10]) || 0;

    const wp: PlannedWaypoint = {
      type: wpType,
      lat_deg,
      lon_deg,
      alt_m,
    };
    if (wpType === "WAYPOINT") {
      wp.hold_s = p1;
      wp.radius_m = p2;
    } else if (wpType === "TAKEOFF") {
      wp.pitch_deg = p1 || 15;
    } else if (wpType === "LOITER_UNLIM") {
      wp.radius_m = p3 || 50;
    } else if (wpType === "LOITER_TURNS") {
      wp.turns = p1 || 2;
      wp.radius_m = p3 || 50;
    } else if (wpType === "DO_SET_SERVO") {
      wp.servo_channel = Math.round(p1 || 9);
      wp.pwm = Math.round(p2 || 1900);
    }
    result.push(wp);
  }
  return result;
}
