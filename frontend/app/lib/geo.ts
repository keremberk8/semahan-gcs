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
    const wpType = CMD_ID_TO_WP[cmdId];
    // Falling back to WAYPOINT would turn coordinate-less commands into a 0,0 waypoint
    if (!wpType) {
      throw new Error(
        `Görev dosyası desteklenmeyen bir komut içeriyor (sıra ${seq}, MAV_CMD ${cmdId}).`
      );
    }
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

/**
 * Ray-casting algoritması ile noktanın poligon içinde olup olmadığını kontrol eder.
 */
export function pointInPolygon(pt: MapPoint, polygon: MapPoint[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const yi = polygon[i].lat_deg;
    const xi = polygon[i].lon_deg;
    const yj = polygon[j].lat_deg;
    const xj = polygon[j].lon_deg;
    const intersects =
      yi > pt.lat_deg !== yj > pt.lat_deg &&
      pt.lon_deg < ((xj - xi) * (pt.lat_deg - yi)) / (yj - yi + 1e-18) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Verilen poligon alanını kuzey-güney boustrophedon (çim biçme) deseninde tarayan
 * görev noktalarını üretir.
 */
export function generateSurveyGrid(
  polygon: MapPoint[],
  spacingM: number,
  altM: number
): PlannedWaypoint[] {
  if (polygon.length < 3) return [];
  const stepM = Math.max(10, spacingM);
  const origin: MapPoint = {
    lat_deg: polygon.reduce((s, p) => s + p.lat_deg, 0) / polygon.length,
    lon_deg: polygon.reduce((s, p) => s + p.lon_deg, 0) / polygon.length,
  };
  const mPerDegLon = M_PER_DEG_LAT * Math.cos(origin.lat_deg * DEG);

  const local = polygon.map((p) => ({
    n: (p.lat_deg - origin.lat_deg) * M_PER_DEG_LAT,
    e: (p.lon_deg - origin.lon_deg) * mPerDegLon,
  }));

  let minE = Infinity;
  let maxE = -Infinity;
  for (const p of local) {
    if (p.e < minE) minE = p.e;
    if (p.e > maxE) maxE = p.e;
  }

  const linesE: number[] = [];
  if (maxE - minE < stepM) {
    linesE.push((minE + maxE) / 2);
  } else {
    for (let e = minE + stepM * 0.5; e < maxE; e += stepM) {
      linesE.push(e);
    }
    if (linesE.length === 0) {
      linesE.push((minE + maxE) / 2);
    }
  }

  const waypoints: PlannedWaypoint[] = [];
  linesE.forEach((e, colIdx) => {
    const intersections: number[] = [];
    for (let i = 0, j = local.length - 1; i < local.length; j = i++) {
      const a = local[j];
      const b = local[i];
      if ((a.e <= e && b.e > e) || (b.e <= e && a.e > e)) {
        const t = (e - a.e) / (b.e - a.e);
        intersections.push(a.n + t * (b.n - a.n));
      }
    }
    intersections.sort((x, y) => x - y);
    if (intersections.length < 2) return;

    const pairs: [number, number][] = [];
    for (let k = 0; k + 1 < intersections.length; k += 2) {
      pairs.push([intersections[k], intersections[k + 1]]);
    }
    const northbound = colIdx % 2 === 0;
    const orderedPairs = northbound ? pairs : [...pairs].reverse();

    for (const [nStart, nEnd] of orderedPairs) {
      const seq = northbound ? [nStart, nEnd] : [nEnd, nStart];
      for (const n of seq) {
        const pt = offsetToLatLon(origin, n, e);
        waypoints.push({
          type: "WAYPOINT",
          lat_deg: pt.lat_deg,
          lon_deg: pt.lon_deg,
          alt_m: altM,
        });
      }
    }
  });

  return waypoints;
}

/**
 * Verilen home noktası ve yaklaşma başlığı (derece) için sabit kanat dikdörtgen
 * trafik/iniş yaklaşma deseni üretir.
 */
export function generateLandingPattern(
  home: MapPoint,
  approachDeg: number,
  altM: number
): PlannedWaypoint[] {
  const reverseRad = ((approachDeg + 180) % 360) * DEG;
  const rightRad = ((approachDeg + 90) % 360) * DEG;

  const project = (alongReverseM: number, crossRightM: number): MapPoint => {
    const north =
      Math.cos(reverseRad) * alongReverseM + Math.cos(rightRad) * crossRightM;
    const east =
      Math.sin(reverseRad) * alongReverseM + Math.sin(rightRad) * crossRightM;
    return offsetToLatLon(home, north, east);
  };

  const safeAlt = Math.max(25, Math.round(altM));
  const downwindEntry = project(120, 180);
  const baseTurn = project(360, 180);
  const finalAlign = project(360, 0);
  const shortFinal = project(140, 0);

  return [
    {
      type: "WAYPOINT",
      lat_deg: downwindEntry.lat_deg,
      lon_deg: downwindEntry.lon_deg,
      alt_m: safeAlt,
    },
    {
      type: "WAYPOINT",
      lat_deg: baseTurn.lat_deg,
      lon_deg: baseTurn.lon_deg,
      alt_m: Math.max(20, Math.round(safeAlt * 0.75)),
    },
    {
      type: "WAYPOINT",
      lat_deg: finalAlign.lat_deg,
      lon_deg: finalAlign.lon_deg,
      alt_m: Math.max(15, Math.round(safeAlt * 0.5)),
    },
    {
      type: "WAYPOINT",
      lat_deg: shortFinal.lat_deg,
      lon_deg: shortFinal.lon_deg,
      alt_m: Math.max(10, Math.round(safeAlt * 0.25)),
    },
    {
      type: "LAND",
      lat_deg: home.lat_deg,
      lon_deg: home.lon_deg,
      alt_m: 0,
    },
  ];
}
