"""SEMAHAN İHA Takımı — Dahili ArduPlane MAVLink v2 Simülatörü ve Replay Üretici.

Kullanım:
  Canlı simülatör (UDP 127.0.0.1:14550):
    python sim_vehicle_mock.py

  Frontend replay dosyası üretme (120 sn Türkiye demo uçuşu):
    python sim_vehicle_mock.py --export-replay ../frontend/public/replay/flight.json
"""

from __future__ import annotations

import argparse
import json
import math
import os
import time
from pathlib import Path

os.environ.setdefault("MAVLINK20", "1")

from pymavlink import mavutil

# Ankara Gölbaşı / Mogan civarı uçuş sahası
HOME_LAT = 39.7825
HOME_LON = 32.8012
M_PER_DEG_LAT = 111320.0

DEFAULT_PARAMS: dict[str, float] = {
    "RTL_ALTITUDE": 80.0,
    "AIRSPEED_CRUISE": 21.0,
    "AIRSPEED_MIN": 12.0,
    "AIRSPEED_MAX": 32.0,
    "BATT_LOW_VOLT": 21.6,
    "BATT_CRT_VOLT": 20.4,
    "FENCE_ENABLE": 1.0,
    "FENCE_ACTION": 1.0,
    "WP_RADIUS": 45.0,
    "WP_LOITER_RAD": 60.0,
    "TKOFF_THR_MINSPD": 8.0,
    "LIM_ROLL_CD": 4500.0,
    "PTCH_LIM_MAX_DEG": 20.0,
    "SERVO9_FUNCTION": 0.0,
}

PLANE_MODES = {
    "MANUAL": 0,
    "CIRCLE": 1,
    "STABILIZE": 2,
    "TRAINING": 3,
    "ACRO": 4,
    "FBWA": 5,
    "FBWB": 6,
    "CRUISE": 7,
    "AUTOTUNE": 8,
    "AUTO": 10,
    "RTL": 11,
    "LOITER": 12,
    "TAKEOFF": 13,
    "AVOID_ADSB": 14,
    "GUIDED": 15,
    "LAND": 17,
    "AUTOLAND": 25,
}
MODE_ID_TO_NAME = {v: k for k, v in PLANE_MODES.items()}


def _offset_latlon(lat: float, lon: float, north_m: float, east_m: float) -> tuple[float, float]:
    m_per_deg_lon = M_PER_DEG_LAT * math.cos(math.radians(lat))
    return lat + north_m / M_PER_DEG_LAT, lon + east_m / m_per_deg_lon


def _latlon_to_ne(ref_lat: float, ref_lon: float, lat: float, lon: float) -> tuple[float, float]:
    north_m = (lat - ref_lat) * M_PER_DEG_LAT
    m_per_deg_lon = M_PER_DEG_LAT * math.cos(math.radians(ref_lat))
    east_m = (lon - ref_lon) * m_per_deg_lon
    return north_m, east_m


def _wrap_angle_diff(target_deg: float, current_deg: float) -> float:
    return (target_deg - current_deg + 180.0) % 360.0 - 180.0


class SimVehicle:
    def __init__(self, home_lat: float = HOME_LAT, home_lon: float = HOME_LON):
        self.home_lat = home_lat
        self.home_lon = home_lon
        self.time_s = 0.0
        self.armed = True
        self.mode_name = "AUTO"
        self.alt_m = 95.0
        self.target_alt_m = 95.0
        self.airspeed_mps = 21.0
        self.wind_speed_mps = 4.5
        self.wind_from_deg = 245.0
        self.groundspeed_mps = 20.5
        self.hdg_deg = 60.0
        self.roll_deg = 0.0
        self.pitch_deg = 1.5
        self.climb_mps = 0.0
        self.throttle_pct = 58
        self.battery_v = 24.8
        self.battery_a = 12.4
        self.battery_pct = 94
        self.gps_fix = 3
        self.gps_sats = 14
        self.gps_hdop = 0.72
        self.rssi = 198
        self.remrssi = 192
        self.north_m = -220.0
        self.east_m = -280.0
        self.lat_deg, self.lon_deg = _offset_latlon(home_lat, home_lon, self.north_m, self.east_m)
        self.wp_seq = 1
        self.wp_dist_m = 0.0
        self.nav_bearing_deg = 60.0

        # Varsayılan Türkiye demo rotası (seq 0 = home)
        default_offsets = [
            (0.0, 0.0, 0.0),
            (220.0, 220.0, 95.0),
            (180.0, 620.0, 105.0),
            (-180.0, 580.0, 100.0),
            (-240.0, 120.0, 90.0),
            (40.0, -240.0, 95.0),
        ]
        self.mission: list[dict] = []
        for idx, (n, e, alt) in enumerate(default_offsets):
            lat, lon = _offset_latlon(home_lat, home_lon, n, e)
            self.mission.append({
                "seq": idx,
                "frame": mavutil.mavlink.MAV_FRAME_GLOBAL_RELATIVE_ALT_INT,
                "command": mavutil.mavlink.MAV_CMD_NAV_WAYPOINT,
                "param1": 0.0, "param2": 0.0, "param3": 0.0, "param4": 0.0,
                "x": int(round(lat * 1e7)),
                "y": int(round(lon * 1e7)),
                "z": float(alt),
            })

        self.guided_target: tuple[float, float, float] | None = None
        self.orbit_angle = 0.0
        self.upload_expected = 0
        self.upload_buffer: dict[int, dict] = {}
        self.fence: list[dict] = []
        self.fence_upload_expected = 0
        self.fence_upload_buffer: dict[int, dict] = {}
        self.params: dict[str, float] = dict(DEFAULT_PARAMS)
        self.greeted_gcs = False
        self.pending_texts: list[tuple[int, str]] = []

    def _current_target(self) -> tuple[float, float, float]:
        if self.mode_name == "RTL":
            return 0.0, 0.0, 80.0
        if self.mode_name in ("LAND", "AUTOLAND"):
            return 0.0, 0.0, 5.0
        if self.mode_name == "GUIDED" and self.guided_target is not None:
            n, e = _latlon_to_ne(self.home_lat, self.home_lon, self.guided_target[0], self.guided_target[1])
            return n, e, self.guided_target[2]
        nav_items = [m for m in self.mission if m["seq"] >= 1 and m["command"] != mavutil.mavlink.MAV_CMD_DO_SET_SERVO]
        if not nav_items:
            return 0.0, 0.0, 95.0
        idx = (self.wp_seq - 1) % len(nav_items)
        # Ensure wp_seq points to a nav item
        wp = nav_items[idx]
        n, e = _latlon_to_ne(self.home_lat, self.home_lon, wp["x"] / 1e7, wp["y"] / 1e7)
        return n, e, float(wp["z"]) if wp["z"] > 0 else 95.0

    def step(self, dt: float) -> None:
        self.time_s += dt
        if not self.armed and self.alt_m <= 1.0:
            self.groundspeed_mps = 0.0
            self.airspeed_mps = 0.0
            self.climb_mps = 0.0
            self.roll_deg = 0.0
            self.pitch_deg = 0.0
            self.throttle_pct = 0
            self.battery_a = 0.8
            return

        if self.mode_name in ("LOITER", "CIRCLE"):
            self.orbit_angle = (self.orbit_angle + dt * 0.16) % (2.0 * math.pi)
            radius = 120.0
            target_n = math.cos(self.orbit_angle) * radius
            target_e = math.sin(self.orbit_angle) * radius
            desired_hdg = (math.degrees(math.atan2(target_e - self.east_m, target_n - self.north_m)) + 360.0) % 360.0
            self.target_alt_m = 95.0
            self.wp_dist_m = math.hypot(target_n - self.north_m, target_e - self.east_m)
            self.nav_bearing_deg = desired_hdg
        else:
            tn, te, talt = self._current_target()
            self.target_alt_m = talt
            dn = tn - self.north_m
            de = te - self.east_m
            dist = math.hypot(dn, de)
            self.wp_dist_m = dist
            desired_hdg = (math.degrees(math.atan2(de, dn)) + 360.0) % 360.0
            self.nav_bearing_deg = desired_hdg

            if self.mode_name == "AUTO" and dist < 45.0 and len(self.mission) > 1:
                self.wp_seq += 1
                if self.wp_seq >= len(self.mission):
                    self.wp_seq = 1
                while self.wp_seq < len(self.mission) and self.mission[self.wp_seq]["command"] == mavutil.mavlink.MAV_CMD_DO_SET_SERVO:
                    srv = self.mission[self.wp_seq]
                    self.pending_texts.append((5, f"AUTO servo tetiklendi: CH{int(srv['param1'])} PWM {int(srv['param2'])}"))
                    self.wp_seq += 1
                    if self.wp_seq >= len(self.mission):
                        self.wp_seq = 1

        err_deg = _wrap_angle_diff(desired_hdg, self.hdg_deg)
        max_turn_rate = 24.0  # deg/s
        turn_rate = max(-max_turn_rate, min(max_turn_rate, err_deg * 1.15))
        self.hdg_deg = (self.hdg_deg + turn_rate * dt) % 360.0

        # Gerçekçi roll açısı (yatış) ve yumuşatma
        target_roll = max(-32.0, min(32.0, turn_rate * 1.25))
        self.roll_deg += (target_roll - self.roll_deg) * min(1.0, dt * 3.0)

        # İrtifa kontrolü
        alt_err = self.target_alt_m - self.alt_m
        self.climb_mps = max(-3.5, min(3.5, alt_err * 0.25))
        self.alt_m = max(0.0, self.alt_m + self.climb_mps * dt)
        target_pitch = max(-12.0, min(14.0, self.climb_mps * 2.8))
        self.pitch_deg += (target_pitch - self.pitch_deg) * min(1.0, dt * 3.0)

        # Hava hızı + rüzgar vektörü
        self.airspeed_mps = 21.0 + 1.2 * math.sin(self.time_s * 0.25) - self.climb_mps * 0.4
        push_rad = math.radians(self.wind_from_deg + 180.0)
        hdg_rad = math.radians(self.hdg_deg)
        vn = self.airspeed_mps * math.cos(hdg_rad) + self.wind_speed_mps * math.cos(push_rad)
        ve = self.airspeed_mps * math.sin(hdg_rad) + self.wind_speed_mps * math.sin(push_rad)
        self.groundspeed_mps = math.hypot(vn, ve)
        self.north_m += vn * dt
        self.east_m += ve * dt
        self.lat_deg, self.lon_deg = _offset_latlon(self.home_lat, self.home_lon, self.north_m, self.east_m)

        # Batarya & gaz & sinyal
        self.throttle_pct = max(22, min(95, int(55 + self.climb_mps * 8 + math.sin(self.time_s * 0.4) * 3)))
        self.battery_a = round(8.5 + (self.throttle_pct / 100.0) * 11.5, 2)
        self.battery_v = max(19.2, round(24.8 - self.time_s * 0.0085 - (self.battery_a - 12.0) * 0.04, 2))
        self.battery_pct = max(15, int(round(94 - self.time_s * 0.08)))
        self.rssi = int(196 + 8 * math.sin(self.time_s * 0.18))
        self.remrssi = int(190 + 7 * math.cos(self.time_s * 0.15))

    def to_replay_frame(self) -> dict:
        return {
            "schema": 2,
            "time_s": round(self.time_s, 2),
            "alt_m": round(self.alt_m, 2),
            "alt_msl_m": round(self.alt_m + 972.0, 2),
            "lat_deg": round(self.lat_deg, 7),
            "lon_deg": round(self.lon_deg, 7),
            "hdg_deg": round(self.hdg_deg, 1),
            "roll_deg": round(self.roll_deg, 2),
            "pitch_deg": round(self.pitch_deg, 2),
            "yaw_deg": round(self.hdg_deg, 2),
            "airspeed_mps": round(self.airspeed_mps, 2),
            "groundspeed_mps": round(self.groundspeed_mps, 2),
            "climb_mps": round(self.climb_mps, 2),
            "throttle_pct": self.throttle_pct,
            "battery_v": round(self.battery_v, 2),
            "battery_a": round(self.battery_a, 2),
            "battery_pct": self.battery_pct,
            "gps_fix": self.gps_fix,
            "gps_fix_label": "3D FIX",
            "gps_sats": self.gps_sats,
            "gps_hdop": self.gps_hdop,
            "rssi": self.rssi,
            "remrssi": self.remrssi,
            "link_quality_pct": max(0, min(100, round((self.rssi / 254.0) * 100))),
            "wp_seq": self.wp_seq,
            "wp_dist_m": round(self.wp_dist_m, 1),
            "nav_bearing_deg": round(self.nav_bearing_deg, 1),
            "alt_error_m": round(self.target_alt_m - self.alt_m, 2),
            "wind_speed_mps": self.wind_speed_mps,
            "wind_dir_deg": self.wind_from_deg,
            "armed": self.armed,
            "flight_mode": self.mode_name,
            "autopilot": "ArduPilot",
            "vehicle_type": "Sabit Kanat",
            "link_ok": True,
            "heartbeat_age_s": 0.1,
        }


def export_replay(out_path: Path, duration_s: float = 120.0, hz: float = 5.0) -> None:
    sim = SimVehicle()
    dt = 1.0 / hz
    frames = []
    for _ in range(int(duration_s * hz)):
        sim.step(dt)
        frames.append(sim.to_replay_frame())
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(frames, ensure_ascii=False), encoding="utf-8")
    print(f"Replay kaydedildi: {out_path} ({len(frames)} kare, {duration_s:.0f} sn)")


def _handle_incoming(conn, sim: SimVehicle, msg) -> None:
    kind = msg.get_type()
    src_sys = msg.get_srcSystem()
    src_comp = msg.get_srcComponent()

    if kind == "HEARTBEAT":
        if not sim.greeted_gcs:
            sim.pending_texts.append((6, "SEMAHAN ArduPlane SITL hazir (Golbasi/Ankara)"))
            sim.pending_texts.append((6, "EKF3 IMU0/IMU1 origin set, 3D GPS Fix (14 uydu)"))
            sim.greeted_gcs = True
        return

    if kind == "COMMAND_LONG":
        cmd = int(msg.command)
        if cmd == mavutil.mavlink.MAV_CMD_COMPONENT_ARM_DISARM:
            sim.armed = msg.param1 >= 0.5
            state_txt = "ARM edildi" if sim.armed else "DISARM edildi"
            sim.pending_texts.append((5, f"SEMAHAN: Arac {state_txt}"))
            conn.mav.command_ack_send(cmd, mavutil.mavlink.MAV_RESULT_ACCEPTED)
        elif cmd == mavutil.mavlink.MAV_CMD_DO_SET_SERVO:
            ch = int(round(msg.param1))
            pwm = int(round(msg.param2))
            sim.pending_texts.append((5, f"SEMAHAN: Faydali yuk birakildi (CH{ch} PWM {pwm})"))
            conn.mav.command_ack_send(cmd, mavutil.mavlink.MAV_RESULT_ACCEPTED)
        elif cmd == mavutil.mavlink.MAV_CMD_NAV_RETURN_TO_LAUNCH:
            sim.mode_name = "RTL"
            sim.pending_texts.append((4, "SEMAHAN: ACIL RTL baslatildi"))
            conn.mav.command_ack_send(cmd, mavutil.mavlink.MAV_RESULT_ACCEPTED)
        elif cmd == mavutil.mavlink.MAV_CMD_DO_SET_MODE:
            mode_id = int(round(msg.param2))
            if mode_id in MODE_ID_TO_NAME:
                sim.mode_name = MODE_ID_TO_NAME[mode_id]
                sim.pending_texts.append((6, f"Mod degistirildi: {sim.mode_name}"))
                conn.mav.command_ack_send(cmd, mavutil.mavlink.MAV_RESULT_ACCEPTED)
            else:
                conn.mav.command_ack_send(cmd, mavutil.mavlink.MAV_RESULT_UNSUPPORTED)
        else:
            conn.mav.command_ack_send(cmd, mavutil.mavlink.MAV_RESULT_ACCEPTED)

    elif kind == "SET_MODE":
        mode_id = int(msg.custom_mode)
        if mode_id in MODE_ID_TO_NAME:
            sim.mode_name = MODE_ID_TO_NAME[mode_id]
            sim.pending_texts.append((6, f"Mod degistirildi: {sim.mode_name}"))
            conn.mav.command_ack_send(mavutil.mavlink.MAV_CMD_DO_SET_MODE, mavutil.mavlink.MAV_RESULT_ACCEPTED)
        else:
            conn.mav.command_ack_send(mavutil.mavlink.MAV_CMD_DO_SET_MODE, mavutil.mavlink.MAV_RESULT_DENIED)

    elif kind == "MISSION_COUNT":
        mtype = int(getattr(msg, "mission_type", mavutil.mavlink.MAV_MISSION_TYPE_MISSION))
        if mtype == mavutil.mavlink.MAV_MISSION_TYPE_FENCE:
            sim.fence_upload_expected = int(msg.count)
            sim.fence_upload_buffer = {}
            if sim.fence_upload_expected == 0:
                sim.fence = []
                sim.pending_texts.append((6, "SEMAHAN: Geofence yuklendi"))
                conn.mav.mission_ack_send(src_sys, src_comp, mavutil.mavlink.MAV_MISSION_ACCEPTED, mtype)
            else:
                conn.mav.mission_request_int_send(src_sys, src_comp, 0, mtype)
        else:
            sim.upload_expected = int(msg.count)
            sim.upload_buffer = {}
            if sim.upload_expected == 0:
                sim.mission = []
                conn.mav.mission_ack_send(src_sys, src_comp, mavutil.mavlink.MAV_MISSION_ACCEPTED, mtype)
            else:
                conn.mav.mission_request_int_send(src_sys, src_comp, 0, mtype)

    elif kind in ("MISSION_ITEM_INT", "MISSION_ITEM"):
        mtype = int(getattr(msg, "mission_type", mavutil.mavlink.MAV_MISSION_TYPE_MISSION))
        if mtype != mavutil.mavlink.MAV_MISSION_TYPE_FENCE and int(msg.current) == 2:
            # Guided goto
            scale = 1e7 if kind == "MISSION_ITEM_INT" else 1.0
            sim.guided_target = (float(msg.x) / scale, float(msg.y) / scale, float(msg.z))
            sim.mode_name = "GUIDED"
            sim.pending_texts.append((6, f"GUIDED hedef guncellendi ({msg.z:.0f} m)"))
            return

        seq = int(msg.seq)
        scale = 1 if kind == "MISSION_ITEM_INT" else 1e7
        parsed = {
            "seq": seq,
            "frame": int(msg.frame),
            "command": int(msg.command),
            "param1": float(msg.param1),
            "param2": float(msg.param2),
            "param3": float(msg.param3),
            "param4": float(msg.param4),
            "x": int(round(float(msg.x) * scale)),
            "y": int(round(float(msg.y) * scale)),
            "z": float(msg.z),
        }

        if mtype == mavutil.mavlink.MAV_MISSION_TYPE_FENCE:
            sim.fence_upload_buffer[seq] = parsed
            next_seq = len(sim.fence_upload_buffer)
            if next_seq < sim.fence_upload_expected:
                conn.mav.mission_request_int_send(src_sys, src_comp, next_seq, mtype)
            else:
                sim.fence = [sim.fence_upload_buffer[i] for i in range(sim.fence_upload_expected)]
                sim.pending_texts.append((6, "SEMAHAN: Geofence yuklendi"))
                conn.mav.mission_ack_send(src_sys, src_comp, mavutil.mavlink.MAV_MISSION_ACCEPTED, mtype)
            return

        sim.upload_buffer[seq] = parsed
        next_seq = len(sim.upload_buffer)
        if next_seq < sim.upload_expected:
            conn.mav.mission_request_int_send(src_sys, src_comp, next_seq, mtype)
        else:
            sim.mission = [sim.upload_buffer[i] for i in range(sim.upload_expected)]
            if len(sim.mission) > 1:
                sim.wp_seq = 1
            sim.pending_texts.append((6, f"Gorev yuklendi: {max(0, len(sim.mission) - 1)} oge"))
            conn.mav.mission_ack_send(src_sys, src_comp, mavutil.mavlink.MAV_MISSION_ACCEPTED, mtype)

    elif kind == "MISSION_REQUEST_LIST":
        mtype = int(getattr(msg, "mission_type", mavutil.mavlink.MAV_MISSION_TYPE_MISSION))
        items = sim.fence if mtype == mavutil.mavlink.MAV_MISSION_TYPE_FENCE else sim.mission
        conn.mav.mission_count_send(src_sys, src_comp, len(items), mtype)

    elif kind in ("MISSION_REQUEST_INT", "MISSION_REQUEST"):
        mtype = int(getattr(msg, "mission_type", mavutil.mavlink.MAV_MISSION_TYPE_MISSION))
        items = sim.fence if mtype == mavutil.mavlink.MAV_MISSION_TYPE_FENCE else sim.mission
        seq = int(msg.seq)
        if 0 <= seq < len(items):
            it = items[seq]
            conn.mav.mission_item_int_send(
                src_sys,
                src_comp,
                it["seq"],
                it["frame"],
                it["command"],
                0,
                1,
                it["param1"],
                it["param2"],
                it["param3"],
                it["param4"],
                it["x"],
                it["y"],
                it["z"],
                mtype,
            )

    elif kind == "MISSION_CLEAR_ALL":
        mtype = int(getattr(msg, "mission_type", mavutil.mavlink.MAV_MISSION_TYPE_MISSION))
        if mtype == mavutil.mavlink.MAV_MISSION_TYPE_FENCE:
            sim.fence = []
            sim.pending_texts.append((5, "Geofence temizlendi"))
        else:
            sim.mission = sim.mission[:1]
            sim.wp_seq = 0
            sim.pending_texts.append((5, "Gorev temizlendi"))
        conn.mav.mission_ack_send(src_sys, src_comp, mavutil.mavlink.MAV_MISSION_ACCEPTED, mtype)

    elif kind == "PARAM_REQUEST_LIST":
        param_items = sorted(sim.params.items())
        total = len(param_items)
        for idx, (name, value) in enumerate(param_items):
            conn.mav.param_value_send(
                name.encode("ascii"),
                float(value),
                mavutil.mavlink.MAV_PARAM_TYPE_REAL32,
                total,
                idx,
            )

    elif kind == "PARAM_SET":
        raw_id = msg.param_id
        name = (
            raw_id.decode("utf-8", errors="ignore")
            if isinstance(raw_id, (bytes, bytearray))
            else str(raw_id)
        ).rstrip("\x00").strip()
        if name:
            sim.params[name] = float(msg.param_value)
            param_items = sorted(sim.params.items())
            idx = next((i for i, (k, _) in enumerate(param_items) if k == name), 0)
            ptype = int(getattr(msg, "param_type", mavutil.mavlink.MAV_PARAM_TYPE_REAL32))
            conn.mav.param_value_send(
                name.encode("ascii")[:16],
                float(sim.params[name]),
                ptype,
                len(param_items),
                idx,
            )


def run_simulator(target: str) -> None:
    conn = mavutil.mavlink_connection(
        target,
        source_system=1,
        source_component=1,
        dialect="ardupilotmega",
    )
    sim = SimVehicle()
    print(f"[SEMAHAN SIM] ArduPlane MAVLink v2 yayini -> {target} (Ankara Golbasi)")

    last_tick = time.monotonic()
    last_5hz = 0.0
    last_2hz = 0.0
    last_1hz = 0.0

    while True:
        # Gelen komutlari hizli isle
        while True:
            msg = conn.recv_match(blocking=False)
            if msg is None:
                break
            _handle_incoming(conn, sim, msg)

        now = time.monotonic()
        dt = now - last_tick
        if dt >= 0.05:
            sim.step(dt)
            last_tick = now

        boot_ms = int(sim.time_s * 1000)

        if now - last_5hz >= 0.2:
            hdg_rad = math.radians(sim.hdg_deg)
            vn = int(sim.groundspeed_mps * math.cos(hdg_rad) * 100)
            ve = int(sim.groundspeed_mps * math.sin(hdg_rad) * 100)
            vz = int(-sim.climb_mps * 100)
            conn.mav.global_position_int_send(
                boot_ms,
                int(round(sim.lat_deg * 1e7)),
                int(round(sim.lon_deg * 1e7)),
                int(round((sim.alt_m + 972.0) * 1000)),
                int(round(sim.alt_m * 1000)),
                vn, ve, vz,
                int(round(sim.hdg_deg * 100)) % 36000,
            )
            conn.mav.attitude_send(
                boot_ms,
                math.radians(sim.roll_deg),
                math.radians(sim.pitch_deg),
                math.radians(sim.hdg_deg),
                0.0, 0.0, 0.0,
            )
            conn.mav.vfr_hud_send(
                sim.airspeed_mps,
                sim.groundspeed_mps,
                int(round(sim.hdg_deg)) % 360,
                sim.throttle_pct,
                sim.alt_m,
                sim.climb_mps,
            )
            last_5hz = now

        if now - last_2hz >= 0.5:
            conn.mav.mission_current_send(sim.wp_seq)
            conn.mav.nav_controller_output_send(
                sim.roll_deg,
                sim.pitch_deg,
                int(round(sim.nav_bearing_deg)),
                int(round(sim.nav_bearing_deg)),
                int(round(sim.wp_dist_m)),
                sim.target_alt_m - sim.alt_m,
                0.0,
                0.0,
            )
            last_2hz = now

        if now - last_1hz >= 1.0:
            base_mode = mavutil.mavlink.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED
            if sim.armed:
                base_mode |= mavutil.mavlink.MAV_MODE_FLAG_SAFETY_ARMED
            conn.mav.heartbeat_send(
                mavutil.mavlink.MAV_TYPE_FIXED_WING,
                mavutil.mavlink.MAV_AUTOPILOT_ARDUPILOTMEGA,
                base_mode,
                PLANE_MODES.get(sim.mode_name, 10),
                mavutil.mavlink.MAV_STATE_ACTIVE,
            )
            conn.mav.sys_status_send(
                0, 0, 0, 500,
                int(round(sim.battery_v * 1000)),
                int(round(sim.battery_a * 100)),
                sim.battery_pct,
                0, 0, 0, 0, 0, 0,
            )
            conn.mav.gps_raw_int_send(
                boot_ms * 1000,
                sim.gps_fix,
                int(round(sim.lat_deg * 1e7)),
                int(round(sim.lon_deg * 1e7)),
                int(round((sim.alt_m + 972.0) * 1000)),
                int(round(sim.gps_hdop * 100)),
                110,
                int(round(sim.groundspeed_mps * 100)),
                int(round(sim.hdg_deg * 100)) % 36000,
                sim.gps_sats,
            )
            conn.mav.radio_status_send(
                sim.rssi, sim.remrssi, 100, 42, 40, 0, 0,
            )
            conn.mav.wind_send(
                sim.wind_from_deg,
                sim.wind_speed_mps,
                0.0,
            )
            last_1hz = now

        while sim.pending_texts:
            sev, text = sim.pending_texts.pop(0)
            conn.mav.statustext_send(sev, text.encode("utf-8")[:50])

        time.sleep(0.02)


def main() -> None:
    parser = argparse.ArgumentParser(description="SEMAHAN ArduPlane MAVLink v2 Simulator")
    parser.add_argument("--out", default="udpout:127.0.0.1:14550", help="MAVLink hedef adresi")
    parser.add_argument("--export-replay", type=Path, default=None, help="Statik replay JSON yolu")
    parser.add_argument("--duration", type=float, default=120.0, help="Replay suresi (saniye)")
    args = parser.parse_args()

    if args.export_replay is not None:
        export_replay(args.export_replay, duration_s=args.duration)
        return
    run_simulator(args.out)


if __name__ == "__main__":
    main()
