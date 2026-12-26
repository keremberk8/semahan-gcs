"""SEMAHAN Savaşan İHA — Yarışma sunucusu yöneticisi ve demo rakip üreteci."""

from __future__ import annotations

import collections
import json
import math
import threading
import time
import urllib.request
from datetime import datetime, timezone
from typing import Any

GOLBASI_LAT = 39.7825
GOLBASI_LON = 32.8012
_M_PER_DEG_LAT = 111320.0
_M_PER_DEG_LON = _M_PER_DEG_LAT * math.cos(math.radians(GOLBASI_LAT))


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _rival_ne_offset(team_id: int, t: float) -> tuple[float, float, float]:
    """Ankara Gölbaşı merkezli yumuşak yörünge/sekiz çizme konumları (kuzey, doğu, irtifa)."""
    if team_id == 12:
        w = 0.055
        north_m = 80.0 + 380.0 * math.cos(w * t)
        east_m = 120.0 + 380.0 * math.sin(w * t)
        alt_m = 102.0 + 6.0 * math.sin(t * 0.18)
        return north_m, east_m, alt_m
    if team_id == 27:
        w = 0.042
        north_m = -120.0 + 500.0 * math.sin(w * t)
        east_m = -60.0 + 280.0 * math.sin(2.0 * w * t)
        alt_m = 88.0 + 8.0 * math.cos(t * 0.14)
        return north_m, east_m, alt_m
    # team_id == 44
    w = 0.048
    phase = w * t + 2.1
    north_m = 200.0 + 320.0 * math.cos(phase)
    east_m = -180.0 + 520.0 * math.sin(phase)
    alt_m = 118.0 + 5.0 * math.sin(t * 0.21)
    return north_m, east_m, alt_m


class CompetitionManager:
    """Thread-safe yarışma yapılandırması, olay günlükleri ve demo rakip İHA üreteci."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._t0 = time.monotonic()
        self._server_url: str = ""
        self._team_number: int = 1
        self._enabled: bool = False
        self._demo_rivals_enabled: bool = False
        self._last_error: str | None = None
        self._last_sent_iso: str | None = None
        self._lock_events: collections.deque[dict[str, Any]] = collections.deque(maxlen=50)
        self._qr_events: collections.deque[dict[str, Any]] = collections.deque(maxlen=50)
        self._next_event_id = 1

    def configure(
        self,
        server_url: str | None = None,
        team_number: int | None = None,
        enabled: bool | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            if server_url is not None:
                url = server_url.strip()
                # "10.0.0.10:8080" şeklinde yazılan adres de çalışsın
                self._server_url = url if not url or "://" in url else f"http://{url}"
            if team_number is not None:
                self._team_number = int(team_number)
            if enabled is not None:
                self._enabled = bool(enabled)
        return self.get_status()

    def set_demo_rivals(self, enabled: bool) -> dict[str, Any]:
        with self._lock:
            self._demo_rivals_enabled = bool(enabled)
        return self.get_status()

    def add_lock_event(
        self,
        target_team_id: int,
        duration_s: float,
        autonomous: bool = True,
    ) -> dict[str, Any]:
        with self._lock:
            event = {
                "id": self._next_event_id,
                "target_team_id": int(target_team_id),
                "duration_s": round(float(duration_s), 2),
                "autonomous": bool(autonomous),
                "timestamp_iso": _utc_now_iso(),
            }
            self._next_event_id += 1
            self._lock_events.append(event)
            return dict(event)

    def add_qr_event(self, text: str) -> dict[str, Any]:
        with self._lock:
            event = {
                "id": self._next_event_id,
                "text": text.strip(),
                "timestamp_iso": _utc_now_iso(),
            }
            self._next_event_id += 1
            self._qr_events.append(event)
            return dict(event)

    def get_rivals(self) -> list[dict[str, Any]]:
        with self._lock:
            if not self._demo_rivals_enabled:
                return []
            t = time.monotonic() - self._t0

        rivals: list[dict[str, Any]] = []
        dt = 0.05
        for idx, team_id in enumerate((12, 27, 44)):
            n0, e0, alt_m = _rival_ne_offset(team_id, t)
            n1, e1, _ = _rival_ne_offset(team_id, t + dt)
            vn = (n1 - n0) / dt
            ve = (e1 - e0) / dt
            hdg_deg = (math.degrees(math.atan2(ve, vn)) + 360.0) % 360.0
            speed_mps = math.hypot(vn, ve)
            lat_deg = GOLBASI_LAT + n0 / _M_PER_DEG_LAT
            lon_deg = GOLBASI_LON + e0 / _M_PER_DEG_LON
            rivals.append({
                "team_id": team_id,
                "lat_deg": round(lat_deg, 7),
                "lon_deg": round(lon_deg, 7),
                "alt_m": round(alt_m, 2),
                "hdg_deg": round(hdg_deg, 1),
                "speed_mps": round(speed_mps, 2),
                "time_diff_ms": int(110 + 55 * abs(math.sin(t * 0.7 + idx * 1.1))),
            })
        return rivals

    def send_telemetry(self, frame: dict[str, Any]) -> bool:
        """Bir telemetri paketini yarışma sunucusuna gönderir; ağ hatasını durum bilgisine yazar."""
        with self._lock:
            enabled = self._enabled
            server_url = self._server_url
            team_number = self._team_number

        if not enabled or not server_url:
            return False

        now = datetime.now(timezone.utc)
        payload = {
            "takim_numarasi": team_number,
            "iha_enlem": frame.get("lat_deg", 0.0),
            "iha_boylam": frame.get("lon_deg", 0.0),
            "iha_irtifa": frame.get("alt_m", 0.0),
            "iha_dikilme": frame.get("pitch_deg", 0.0),
            "iha_yonelme": frame.get("hdg_deg", 0.0),
            "iha_yatis": frame.get("roll_deg", 0.0),
            "iha_hiz": frame.get("airspeed_mps", frame.get("groundspeed_mps", 0.0)),
            "iha_batarya": frame.get("battery_pct", 0),
            "iha_otonom": 1 if frame.get("flight_mode") in ("AUTO", "GUIDED", "RTL") else 0,
            "iha_kilitlenme": 0,
            "hedef_merkez_X": 0,
            "hedef_merkez_Y": 0,
            "hedef_genislik": 0,
            "hedef_yukseklik": 0,
            "gps_saati": {
                "saat": now.hour,
                "dakika": now.minute,
                "saniye": now.second,
                "milisaniye": now.microsecond // 1000,
            },
        }
        url = f"{server_url.rstrip('/')}/api/telemetri_gonder"
        try:
            request = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            # HTTP hata kodları (4xx/5xx) burada istisna olarak gelir
            with urllib.request.urlopen(request, timeout=2.0):
                pass
            with self._lock:
                self._last_error = None
                self._last_sent_iso = _utc_now_iso()
            return True
        except Exception as exc:
            with self._lock:
                self._last_error = str(exc)
            return False

    def get_status(self) -> dict[str, Any]:
        rivals = self.get_rivals()
        with self._lock:
            return {
                "server_url": self._server_url,
                "team_number": self._team_number,
                "enabled": self._enabled,
                "demo_rivals_enabled": self._demo_rivals_enabled,
                "rival_count": len(rivals),
                "lock_events": list(self._lock_events),
                "qr_events": list(self._qr_events),
                "last_error": self._last_error,
                "last_sent_iso": self._last_sent_iso,
            }
