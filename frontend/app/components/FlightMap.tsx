"use client";

import { setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import Map, {
  Layer,
  Marker,
  NavigationControl,
  Source,
  type MapLayerMouseEvent,
  type MapRef,
  type StyleSpecification,
} from "react-map-gl/maplibre";
import { DEFAULT_HOME } from "../lib/config";
import { makeCirclePolygon } from "../lib/geo";
import type {
  HssStatus,
  MapPoint,
  PlannedWaypoint,
  RivalUav,
} from "../lib/telemetry";

setWorkerUrl("/maplibre-gl-worker.mjs");

export type MapClickMode = "waypoint" | "target" | "hss" | "guided" | "fence";
export type MapLayerId = "vector" | "satellite" | "light" | "offline" | "custom";

type Props = {
  track: [number, number][];
  position: { lon: number; lat: number; hdg: number } | null;
  waypoints: PlannedWaypoint[];
  activeSeq: number | null;
  target: MapPoint | null;
  releasePoint: MapPoint | null;
  guidedTarget: MapPoint | null;
  hssStatuses: HssStatus[];
  clickMode: MapClickMode;
  onChangeClickMode: (mode: MapClickMode) => void;
  onMapClick: (lat_deg: number, lon_deg: number) => void;
  customTileUrl: string;
  homePoint?: MapPoint | null;
  focusTrigger?: number;
  fencePolygon?: MapPoint[];
  onMoveWaypoint?: (idx: number, lat: number, lon: number) => void;
  rivals?: RivalUav[];
};

const SATELLITE_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    esri: {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 19,
      attribution: "Tiles © Esri",
    },
  },
  layers: [
    {
      id: "esri-satellite",
      type: "raster",
      source: "esri",
      minzoom: 0,
      maxzoom: 19,
    },
  ],
};

function makeOfflineStyle(): StyleSpecification {
  const features: Array<{
    type: "Feature";
    geometry: { type: "LineString"; coordinates: [number, number][] };
    properties: { major: number };
  }> = [];
  const step = 0.002;
  const latMin = 39.68;
  const latMax = 39.88;
  const lonMin = 32.68;
  const lonMax = 32.92;
  for (let lat = latMin, i = 0; lat <= latMax; lat += step, i++) {
    features.push({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [lonMin, lat],
          [lonMax, lat],
        ],
      },
      properties: { major: i % 5 === 0 ? 1 : 0 },
    });
  }
  for (let lon = lonMin, i = 0; lon <= lonMax; lon += step, i++) {
    features.push({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [lon, latMin],
          [lon, latMax],
        ],
      },
      properties: { major: i % 5 === 0 ? 1 : 0 },
    });
  }
  return {
    version: 8,
    sources: {
      grid: {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features,
        },
      },
    },
    layers: [
      {
        id: "offline-bg",
        type: "background",
        paint: { "background-color": "#090d14" },
      },
      {
        id: "grid-minor",
        type: "line",
        source: "grid",
        filter: ["==", ["get", "major"], 0],
        paint: { "line-color": "#162032", "line-width": 1 },
      },
      {
        id: "grid-major",
        type: "line",
        source: "grid",
        filter: ["==", ["get", "major"], 1],
        paint: { "line-color": "#243552", "line-width": 1.4 },
      },
    ],
  };
}

function makeCustomRasterStyle(url: string): StyleSpecification {
  return {
    version: 8,
    sources: {
      custom: {
        type: "raster",
        tiles: [url],
        tileSize: 256,
        maxzoom: 19,
      },
    },
    layers: [
      { id: "custom-bg", type: "background", paint: { "background-color": "#090d14" } },
      { id: "custom-tiles", type: "raster", source: "custom", minzoom: 0, maxzoom: 19 },
    ],
  };
}

function wpBadge(wp: PlannedWaypoint, idx: number): { label: string; cls: string } {
  switch (wp.type) {
    case "TAKEOFF":
      return { label: "T", cls: "border-emerald-400 bg-emerald-600 text-white" };
    case "LOITER_UNLIM":
    case "LOITER_TURNS":
      return { label: "L", cls: "border-violet-400 bg-violet-600 text-white" };
    case "LAND":
      return { label: "İ", cls: "border-rose-400 bg-rose-600 text-white" };
    case "RTL":
      return { label: "H", cls: "border-red-400 bg-red-600 text-white" };
    default:
      return { label: String(idx + 1), cls: "border-[#3b82f6] bg-[#11161f] text-sky-200" };
  }
}

export default function FlightMap({
  track,
  position,
  waypoints,
  activeSeq,
  target,
  releasePoint,
  guidedTarget,
  hssStatuses,
  clickMode,
  onChangeClickMode,
  onMapClick,
  customTileUrl,
  homePoint,
  focusTrigger = 0,
  fencePolygon = [],
  onMoveWaypoint,
  rivals = [],
}: Props) {
  const mapRef = useRef<MapRef>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const centeredOnceRef = useRef(false);
  const lastFocusTriggerRef = useRef(focusTrigger);
  const positionRef = useRef(position);
  const homePointRef = useRef(homePoint);
  const [layer, setLayer] = useState<MapLayerId>("vector");
  const [follow, setFollow] = useState(true);

  useEffect(() => {
    positionRef.current = position;
  }, [position]);

  useEffect(() => {
    homePointRef.current = homePoint;
  }, [homePoint]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      mapRef.current?.resize();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const offlineStyle = useMemo(() => makeOfflineStyle(), []);

  const mapStyle = useMemo<string | StyleSpecification>(() => {
    if (layer === "satellite") return SATELLITE_STYLE;
    if (layer === "light") return "https://tiles.openfreemap.org/styles/liberty";
    if (layer === "offline") return offlineStyle;
    if (layer === "custom" && customTileUrl.trim()) {
      return makeCustomRasterStyle(customTileUrl.trim());
    }
    return "https://tiles.openfreemap.org/styles/fiord";
  }, [layer, offlineStyle, customTileUrl]);

  // İlk konum geldiğinde veya takip açıkken İHA'ya odaklan
  useEffect(() => {
    if (!position || !mapRef.current) return;
    if (!centeredOnceRef.current) {
      mapRef.current.jumpTo({ center: [position.lon, position.lat], zoom: 14.5 });
      centeredOnceRef.current = true;
      return;
    }
    if (follow) {
      mapRef.current.easeTo({
        center: [position.lon, position.lat],
        duration: 400,
      });
    }
  }, [position, follow]);

  // Klavye kısayolu (F) ile İHA'ya odaklan
  useEffect(() => {
    if (focusTrigger === lastFocusTriggerRef.current) return;
    lastFocusTriggerRef.current = focusTrigger;
    const targetPos = positionRef.current;
    const targetHome = homePointRef.current;
    const center: [number, number] | null = targetPos
      ? [targetPos.lon, targetPos.lat]
      : targetHome
        ? [targetHome.lon_deg, targetHome.lat_deg]
        : null;
    if (center && mapRef.current) {
      mapRef.current.easeTo({
        center,
        zoom: Math.max(mapRef.current.getZoom(), 14.2),
        duration: 500,
      });
    }
    const id = setTimeout(() => setFollow(true), 0);
    return () => clearTimeout(id);
  }, [focusTrigger]);

  function centerOnAircraft() {
    if (!position || !mapRef.current) return;
    setFollow(true);
    mapRef.current.easeTo({
      center: [position.lon, position.lat],
      zoom: Math.max(mapRef.current.getZoom(), 14.2),
      duration: 500,
    });
  }

  const trackFeature = useMemo(
    () => ({
      type: "Feature" as const,
      geometry: { type: "LineString" as const, coordinates: track },
      properties: {},
    }),
    [track]
  );

  const navWaypoints = useMemo(
    () =>
      waypoints
        .map((wp, idx) => ({ wp, idx }))
        .filter(({ wp }) => wp.type !== "DO_SET_SERVO" && wp.type !== "RTL" && wp.lat_deg !== 0),
    [waypoints]
  );

  const routeFeature = useMemo(
    () => ({
      type: "Feature" as const,
      geometry: {
        type: "LineString" as const,
        coordinates: navWaypoints.map(({ wp }) => [wp.lon_deg, wp.lat_deg]),
      },
      properties: {},
    }),
    [navWaypoints]
  );

  const releaseLineFeature = useMemo(
    () =>
      target && releasePoint
        ? {
            type: "Feature" as const,
            geometry: {
              type: "LineString" as const,
              coordinates: [
                [releasePoint.lon_deg, releasePoint.lat_deg],
                [target.lon_deg, target.lat_deg],
              ],
            },
            properties: {},
          }
        : null,
    [target, releasePoint]
  );

  const hssFillCollection = useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: hssStatuses.map(({ zone, status }) => ({
        type: "Feature" as const,
        geometry: {
          type: "Polygon" as const,
          coordinates: makeCirclePolygon(
            { lat_deg: zone.lat_deg, lon_deg: zone.lon_deg },
            zone.radius_m
          ),
        },
        properties: { status },
      })),
    }),
    [hssStatuses]
  );

  const hssBufferCollection = useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: hssStatuses.map(({ zone }) => ({
        type: "Feature" as const,
        geometry: {
          type: "Polygon" as const,
          coordinates: makeCirclePolygon(
            { lat_deg: zone.lat_deg, lon_deg: zone.lon_deg },
            zone.radius_m + 40
          ),
        },
        properties: {},
      })),
    }),
    [hssStatuses]
  );

  const fenceLineFeature = useMemo(() => {
    if (fencePolygon.length < 2) return null;
    const coords: [number, number][] = fencePolygon.map((p) => [p.lon_deg, p.lat_deg]);
    if (fencePolygon.length >= 3) {
      coords.push([fencePolygon[0].lon_deg, fencePolygon[0].lat_deg]);
    }
    return {
      type: "Feature" as const,
      geometry: { type: "LineString" as const, coordinates: coords },
      properties: {},
    };
  }, [fencePolygon]);

  const fenceFillFeature = useMemo(() => {
    if (fencePolygon.length < 3) return null;
    const ring: [number, number][] = fencePolygon.map((p) => [p.lon_deg, p.lat_deg]);
    ring.push([fencePolygon[0].lon_deg, fencePolygon[0].lat_deg]);
    return {
      type: "Feature" as const,
      geometry: { type: "Polygon" as const, coordinates: [ring] },
      properties: {},
    };
  }, [fencePolygon]);

  function handleClick(e: MapLayerMouseEvent) {
    onMapClick(e.lngLat.lat, e.lngLat.lng);
  }

  return (
    <div ref={containerRef} className="relative h-full w-full">
      <Map
        ref={mapRef}
        initialViewState={{ ...DEFAULT_HOME, zoom: 14 }}
        mapStyle={mapStyle}
        style={{ width: "100%", height: "100%" }}
        onClick={handleClick}
        onDragStart={() => setFollow(false)}
        cursor="crosshair"
      >
        <NavigationControl position="bottom-right" />

        {/* Dış uçuş alanı (Poligon Fence) */}
        {fenceFillFeature && (
          <Source id="fence-fill" type="geojson" data={fenceFillFeature}>
            <Layer
              id="fence-fill-layer"
              type="fill"
              paint={{
                "fill-color": "#06b6d4",
                "fill-opacity": 0.08,
              }}
            />
          </Source>
        )}
        {fenceLineFeature && (
          <Source id="fence-line" type="geojson" data={fenceLineFeature}>
            <Layer
              id="fence-outline-layer"
              type="line"
              paint={{
                "line-color": "#22d3ee",
                "line-width": 2.2,
                "line-dasharray": [3, 2],
              }}
            />
          </Source>
        )}

        {/* HSS buffer & yasaklı alan */}
        <Source id="hss-buffer" type="geojson" data={hssBufferCollection}>
          <Layer
            id="hss-buffer-line"
            type="line"
            paint={{
              "line-color": "#f59e0b",
              "line-width": 1.5,
              "line-dasharray": [3, 3],
              "line-opacity": 0.7,
            }}
          />
        </Source>
        <Source id="hss-fill" type="geojson" data={hssFillCollection}>
          <Layer
            id="hss-fill-layer"
            type="fill"
            paint={{
              "fill-color": "#ef4444",
              "fill-opacity": 0.22,
            }}
          />
          <Layer
            id="hss-outline-layer"
            type="line"
            paint={{
              "line-color": "#ef4444",
              "line-width": 2,
            }}
          />
        </Source>

        {/* Görev rotası */}
        <Source id="route" type="geojson" data={routeFeature}>
          <Layer
            id="route-line"
            type="line"
            paint={{
              "line-color": "#94a3b8",
              "line-width": 2,
              "line-dasharray": [2, 2],
            }}
          />
        </Source>

        {/* Canlı / Tekrar uçuş izi */}
        <Source id="track" type="geojson" data={trackFeature}>
          <Layer
            id="track-line"
            type="line"
            paint={{
              "line-color": "#3b82f6",
              "line-width": 3,
            }}
            layout={{ "line-cap": "round", "line-join": "round" }}
          />
        </Source>

        {/* Yük bırakma hattı */}
        {releaseLineFeature && (
          <Source id="release-line" type="geojson" data={releaseLineFeature}>
            <Layer
              id="release-line-layer"
              type="line"
              paint={{
                "line-color": "#d95926",
                "line-width": 2,
                "line-dasharray": [1.5, 1.5],
              }}
            />
          </Source>
        )}

        {/* Poligon köşe noktaları */}
        {fencePolygon.map((pt, i) => (
          <Marker
            key={`fence-v-${i}-${pt.lat_deg}-${pt.lon_deg}`}
            longitude={pt.lon_deg}
            latitude={pt.lat_deg}
            anchor="center"
          >
            <div className="pointer-events-none h-2.5 w-2.5 rounded-full border border-white bg-cyan-400 shadow" />
          </Marker>
        ))}

        {/* HSS etiketleri */}
        {hssStatuses.map(({ zone }) => (
          <Marker
            key={zone.id}
            longitude={zone.lon_deg}
            latitude={zone.lat_deg}
            anchor="center"
          >
            <div className="pointer-events-none rounded bg-red-950/85 px-1.5 py-0.5 text-[10px] font-bold text-red-200 border border-red-500/40 whitespace-nowrap">
              {zone.name} ({zone.radius_m}m)
            </div>
          </Marker>
        ))}

        {/* Waypoint işaretleri (sürüklenebilir) */}
        {navWaypoints.map(({ wp, idx }) => {
          const active = activeSeq !== null && activeSeq === idx + 1;
          const badge = wpBadge(wp, idx);
          return (
            <Marker
              key={`wp-${idx}`}
              longitude={wp.lon_deg}
              latitude={wp.lat_deg}
              anchor="center"
              draggable={Boolean(onMoveWaypoint)}
              onDragEnd={(e) => {
                onMoveWaypoint?.(idx, e.lngLat.lat, e.lngLat.lng);
              }}
            >
              <div
                title="Taşımak için sürükleyin"
                className={`flex h-6 w-6 cursor-grab items-center justify-center rounded-full border-2 text-[11px] font-bold shadow-md active:cursor-grabbing ${
                  active
                    ? "border-white bg-[#2965af] text-white ring-4 ring-[#3b82f6]/40"
                    : badge.cls
                }`}
              >
                {badge.label}
              </div>
            </Marker>
          );
        })}

        {/* Home noktası */}
        {homePoint && (
          <Marker
            longitude={homePoint.lon_deg}
            latitude={homePoint.lat_deg}
            anchor="center"
          >
            <div
              title={`Home (${homePoint.lat_deg.toFixed(5)}, ${homePoint.lon_deg.toFixed(5)})`}
              aria-label="Home noktası"
              className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-emerald-200 bg-emerald-600 text-[11px] font-bold text-white shadow-md"
            >
              H
            </div>
          </Marker>
        )}

        {/* Guided hedef */}
        {guidedTarget && (
          <Marker
            longitude={guidedTarget.lon_deg}
            latitude={guidedTarget.lat_deg}
            anchor="center"
          >
            <div className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-emerald-300 bg-emerald-600/80 text-[10px] font-bold text-white shadow">
              G
            </div>
          </Marker>
        )}

        {/* Hedef */}
        {target && (
          <Marker longitude={target.lon_deg} latitude={target.lat_deg} anchor="center">
            <svg width="26" height="26" viewBox="0 0 26 26">
              <circle cx="13" cy="13" r="8" fill="none" stroke="#ffffff" strokeWidth="2" />
              <circle cx="13" cy="13" r="2" fill="#ffffff" />
              <path d="M13 1 V6 M13 20 V25 M1 13 H6 M20 13 H25" stroke="#ffffff" strokeWidth="2" />
            </svg>
          </Marker>
        )}

        {/* Bırakma noktası */}
        {releasePoint && (
          <Marker
            longitude={releasePoint.lon_deg}
            latitude={releasePoint.lat_deg}
            anchor="center"
          >
            <svg width="24" height="24" viewBox="0 0 24 24">
              <circle
                cx="12"
                cy="12"
                r="8"
                fill="rgba(217,89,38,0.28)"
                stroke="#d95926"
                strokeWidth="2.5"
              />
              <path d="M12 6 V18 M6 12 H18" stroke="#d95926" strokeWidth="2" />
            </svg>
          </Marker>
        )}

        {/* Rakip İHA işaretleri */}
        {rivals.map((rival) => (
          <Marker
            key={`rival-${rival.team_id}`}
            longitude={rival.lon_deg}
            latitude={rival.lat_deg}
            anchor="center"
          >
            <div className="pointer-events-none flex flex-col items-center">
              <span className="mb-0.5 rounded border border-red-400/60 bg-amber-950/90 px-1 py-0 text-[9px] font-bold font-mono text-amber-200 whitespace-nowrap">
                #{rival.team_id}
              </span>
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                style={{ transform: `rotate(${rival.hdg_deg}deg)` }}
                aria-label={`Rakip İHA #${rival.team_id}`}
              >
                <path
                  d="M12 2 L20 20 L12 15 L4 20 Z"
                  fill="#f59e0b"
                  stroke="#ef4444"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </Marker>
        ))}

        {/* SEMAHAN İHA silüeti */}
        {position && (
          <Marker
            longitude={position.lon}
            latitude={position.lat}
            rotation={position.hdg}
            rotationAlignment="map"
          >
            <svg width="32" height="32" viewBox="0 0 32 32" aria-label="SEMAHAN İHA konumu">
              <path
                d="M16 2 L19 11 L30 16 L30 19 L19 17 L18 25 L23 28 L23 30 L16 28 L9 30 L9 28 L14 25 L13 17 L2 19 L2 16 L13 11 Z"
                fill="#ffffff"
                stroke="#2965af"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            </svg>
          </Marker>
        )}
      </Map>

      {/* Üst harita araç çubukları (mobilde üst üste, geniş ekranda sağ/sol) */}
      <div className="pointer-events-none absolute inset-x-2 top-2 z-10 flex flex-col items-start gap-1.5 sm:inset-x-3 sm:top-3 sm:flex-row sm:items-start sm:justify-between">
        {/* Harita tıklama araç çubuğu */}
        <div
          aria-label="Harita araçları"
          className="pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-lg border border-slate-600/40 bg-[#0d121a]/90 p-1 shadow-lg backdrop-blur"
        >
          {(
            [
              ["waypoint", "Waypoint"],
              ["target", "Hedef"],
              ["hss", "HSS Ekle"],
              ["fence", "Alan Sınırı"],
              ["guided", "Guided Git"],
            ] as [MapClickMode, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onChangeClickMode(id)}
              className={`min-h-[28px] rounded-md px-2 py-1 text-[10.5px] font-semibold transition-colors sm:px-2.5 sm:text-[11px] ${
                clickMode === id
                  ? id === "hss"
                    ? "bg-red-600 text-white"
                    : id === "target"
                      ? "bg-[#d95926] text-white"
                      : id === "fence"
                        ? "bg-cyan-600 text-white"
                        : id === "guided"
                          ? "bg-emerald-600 text-white"
                          : "bg-[#2965af] text-white"
                  : "text-slate-300 hover:bg-slate-800 hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
          <span className="mx-0.5 h-4 w-px bg-slate-700" aria-hidden="true" />
          <button
            type="button"
            onClick={() => (follow ? setFollow(false) : centerOnAircraft())}
            className={`min-h-[28px] rounded-md px-2 py-1 text-[10.5px] font-medium transition-colors sm:text-[11px] ${
              follow
                ? "bg-sky-500/20 text-sky-300"
                : "text-slate-300 hover:bg-slate-800 hover:text-white"
            }`}
          >
            {follow ? "Takip Açık" : "Odaklan"}
          </button>
        </div>

        {/* Katman seçici */}
        <div
          aria-label="Harita katmanları"
          className="pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-lg border border-slate-600/40 bg-[#0d121a]/90 p-1 shadow-lg backdrop-blur"
        >
          {(
            [
              ["vector", "Vektör"],
              ["satellite", "Uydu"],
              ["light", "Açık"],
              ["offline", "Offline Grid"],
              ...(customTileUrl.trim() ? ([["custom", "Özel"]] as [MapLayerId, string][]) : []),
            ] as [MapLayerId, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setLayer(id)}
              className={`min-h-[28px] rounded-md px-2 py-1 text-[10.5px] font-medium transition-colors sm:text-[11px] ${
                layer === id
                  ? "bg-[#2965af] text-white"
                  : "text-slate-300 hover:bg-slate-800 hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
