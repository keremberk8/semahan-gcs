"""MAVLink -> normalize telemetri formatı (v2, v1 ile geriye uyumlu).

Düz JSON, SI birimleri, her alan adında birim soneki.
Tüm dönüşümler burada, MAVLink sınırında tek bir yerde yapılır.
"""

import math
from pymavlink import mavutil

GPS_FIX_LABELS: dict[int, str] = {
    0: "GPS YOK",
    1: "FIX YOK",
    2: "2D FIX",
    3: "3D FIX",
    4: "DGPS",
    5: "RTK FLOAT",
    6: "RTK FIXED",
}

SEVERITY_LABELS: dict[int, str] = {
    0: "EMERGENCY",
    1: "ALERT",
    2: "CRITICAL",
    3: "ERROR",
    4: "WARNING",
    5: "NOTICE",
    6: "INFO",
    7: "DEBUG",
}

_AUTOPILOT_MAP: dict[int, str] = {
    mavutil.mavlink.MAV_AUTOPILOT_ARDUPILOTMEGA: "ArduPilot",
    mavutil.mavlink.MAV_AUTOPILOT_PX4: "PX4",
}

def _enum_set(*names: str) -> set[int]:
    return {
        val
        for name in names
        if (val := getattr(mavutil.mavlink, name, None)) is not None
    }


_ROTOR_TYPES = _enum_set(
    "MAV_TYPE_QUADROTOR",
    "MAV_TYPE_HEXAROTOR",
    "MAV_TYPE_OCTOROTOR",
    "MAV_TYPE_TRICOPTER",
    "MAV_TYPE_HELICOPTER",
    "MAV_TYPE_COAXIAL",
)

_VTOL_TYPES = _enum_set(
    "MAV_TYPE_VTOL_DUOROTOR",
    "MAV_TYPE_VTOL_QUADROTOR",
    "MAV_TYPE_VTOL_TILTROTOR",
    "MAV_TYPE_VTOL_TAILSITTER_DUOROTOR",
    "MAV_TYPE_VTOL_TAILSITTER_QUADROTOR",
    "MAV_TYPE_VTOL_FIXEDROTOR",
    "MAV_TYPE_VTOL_TAILSITTER",
    "MAV_TYPE_VTOL_TILTWING",
)


def _classify_vehicle(mav_type: int) -> str:
    if mav_type == mavutil.mavlink.MAV_TYPE_FIXED_WING:
        return "Sabit Kanat"
    if mav_type in _ROTOR_TYPES:
        return "Döner Kanat"
    if mav_type in _VTOL_TYPES:
        return "VTOL"
    return "Diğer"


def _normalize_rssi_pct(rssi: int) -> int | None:
    if rssi <= 0 or rssi == 255:
        return None
    # SiK / 3DR radyolar 0..254 arası ham değer döndürür (genelde 100..210).
    return max(0, min(100, round((rssi / 254.0) * 100)))


def normalize(msg) -> dict:
    """Tek bir MAVLink mesajını normalize sözlük parçasına dönüştürür."""
    kind = msg.get_type()

    if kind == "HEARTBEAT":
        # GCS ve diğer yardımcı bileşenlerin heartbeat'lerini filtrelemek bridge'in işidir.
        armed = bool(msg.base_mode & mavutil.mavlink.MAV_MODE_FLAG_SAFETY_ARMED)
        try:
            flight_mode = mavutil.mode_string_v10(msg)
        except Exception:
            flight_mode = f"MODE_{msg.custom_mode}"
        return {
            "schema": 2,
            "armed": armed,
            "flight_mode": str(flight_mode),
            "autopilot": _AUTOPILOT_MAP.get(msg.autopilot, "Unknown"),
            "vehicle_type": _classify_vehicle(msg.type),
        }

    if kind == "GLOBAL_POSITION_INT":
        data: dict = {
            "schema": 2,
            "time_s": msg.time_boot_ms / 1000.0,
            "alt_m": msg.relative_alt / 1000.0,
            "alt_msl_m": msg.alt / 1000.0,
            "lat_deg": msg.lat / 1e7,
            "lon_deg": msg.lon / 1e7,
            "climb_mps": round(-msg.vz / 100.0, 2),
        }
        if msg.hdg != 65535:
            data["hdg_deg"] = (msg.hdg / 100.0) % 360.0
        return data

    if kind == "ATTITUDE":
        return {
            "roll_deg": round(math.degrees(msg.roll), 2),
            "pitch_deg": round(math.degrees(msg.pitch), 2),
            "yaw_deg": round((math.degrees(msg.yaw) + 360.0) % 360.0, 2),
        }

    if kind == "VFR_HUD":
        return {
            "airspeed_mps": round(float(msg.airspeed), 2),
            "groundspeed_mps": round(float(msg.groundspeed), 2),
            "throttle_pct": int(msg.throttle),
            "climb_mps": round(float(msg.climb), 2),
            "hdg_deg": float(msg.heading) % 360.0,
        }

    if kind == "SYS_STATUS":
        data = {}
        if msg.voltage_battery != 65535:
            data["battery_v"] = round(msg.voltage_battery / 1000.0, 2)
        if msg.current_battery >= 0:
            data["battery_a"] = round(msg.current_battery / 100.0, 2)
        if msg.battery_remaining >= 0:
            data["battery_pct"] = int(msg.battery_remaining)
        return data

    if kind == "GPS_RAW_INT":
        fix_type = int(msg.fix_type)
        data = {
            "gps_fix": fix_type,
            "gps_fix_label": GPS_FIX_LABELS.get(fix_type, f"FIX {fix_type}"),
            "gps_sats": int(msg.satellites_visible),
        }
        if msg.eph != 65535:
            data["gps_hdop"] = round(msg.eph / 100.0, 2)
        return data

    if kind == "RADIO_STATUS":
        rssi = int(msg.rssi)
        remrssi = int(msg.remrssi)
        data = {
            "rssi": rssi,
            "remrssi": remrssi,
        }
        quality = _normalize_rssi_pct(rssi)
        if quality is not None:
            data["link_quality_pct"] = quality
        return data

    if kind == "MISSION_CURRENT":
        return {
            "wp_seq": int(msg.seq),
        }

    if kind == "NAV_CONTROLLER_OUTPUT":
        return {
            "wp_dist_m": round(float(msg.wp_dist), 1),
            "nav_bearing_deg": round(float(msg.nav_bearing) % 360.0, 1),
            "alt_error_m": round(float(msg.alt_error), 2),
        }

    if kind == "WIND":
        return {
            "wind_speed_mps": round(float(msg.speed), 2),
            "wind_dir_deg": round((float(msg.direction) + 360.0) % 360.0, 1),
        }

    return {}


def normalize_statustext(msg, msg_id: int, time_s: float) -> dict:
    """STATUSTEXT mesajını zaman damgalı uyarı kaydına çevirir."""
    raw_text = msg.text
    if isinstance(raw_text, (bytes, bytearray)):
        text = raw_text.decode("utf-8", errors="ignore")
    else:
        text = str(raw_text)
    severity = int(msg.severity)
    return {
        "id": msg_id,
        "time_s": round(float(time_s), 2),
        "severity": severity,
        "severity_label": SEVERITY_LABELS.get(severity, "INFO"),
        "text": text.rstrip("\x00").strip(),
    }
