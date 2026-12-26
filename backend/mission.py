"""MAVLink görev yükleme, araçtan okuma ve temizleme (ArduPilot & PX4 uyumlu).

Sadece MAVLink bağlantısının sahibi olan reader thread içinden çağrılmalıdır.
"""

import os
import time

os.environ.setdefault("MAVLINK20", "1")

from pymavlink import mavutil

_REQUEST_TYPES = ["MISSION_REQUEST", "MISSION_REQUEST_INT", "MISSION_ACK"]
_ITEM_TYPES = ["MISSION_ITEM_INT", "MISSION_ITEM"]

WP_TYPE_TO_CMD: dict[str, int] = {
    "WAYPOINT": mavutil.mavlink.MAV_CMD_NAV_WAYPOINT,
    "TAKEOFF": mavutil.mavlink.MAV_CMD_NAV_TAKEOFF,
    "LOITER_UNLIM": mavutil.mavlink.MAV_CMD_NAV_LOITER_UNLIM,
    "LOITER_TURNS": mavutil.mavlink.MAV_CMD_NAV_LOITER_TURNS,
    "LAND": mavutil.mavlink.MAV_CMD_NAV_LAND,
    "RTL": mavutil.mavlink.MAV_CMD_NAV_RETURN_TO_LAUNCH,
    "DO_SET_SERVO": mavutil.mavlink.MAV_CMD_DO_SET_SERVO,
}

CMD_TO_WP_TYPE: dict[int, str] = {v: k for k, v in WP_TYPE_TO_CMD.items()}


def _build_params(wp: dict) -> tuple[int, int, float, float, float, float, int, int, float]:
    """Waypoint sözlüğünü MAVLink MISSION_ITEM_INT alanlarına dönüştürür."""
    wp_type = str(wp.get("type", "WAYPOINT")).upper()
    command = WP_TYPE_TO_CMD.get(wp_type, mavutil.mavlink.MAV_CMD_NAV_WAYPOINT)

    lat_deg = float(wp.get("lat_deg", 0.0))
    lon_deg = float(wp.get("lon_deg", 0.0))
    alt_m = float(wp.get("alt_m", 0.0))

    param1 = float(wp.get("param1", 0.0) or 0.0)
    param2 = float(wp.get("param2", 0.0) or 0.0)
    param3 = float(wp.get("param3", 0.0) or 0.0)
    param4 = float(wp.get("param4", 0.0) or 0.0)

    if wp_type == "WAYPOINT":
        if "hold_s" in wp and wp["hold_s"] is not None:
            param1 = float(wp["hold_s"])
        if "radius_m" in wp and wp["radius_m"] is not None:
            param2 = float(wp["radius_m"])
    elif wp_type == "TAKEOFF":
        if param1 == 0.0:
            param1 = float(wp.get("pitch_deg", 15.0) or 15.0)
    elif wp_type == "LOITER_UNLIM":
        if "radius_m" in wp and wp["radius_m"] is not None:
            param3 = float(wp["radius_m"])
        elif param3 == 0.0:
            param3 = 50.0
    elif wp_type == "LOITER_TURNS":
        if "turns" in wp and wp["turns"] is not None:
            param1 = float(wp["turns"])
        elif param1 == 0.0:
            param1 = 2.0
        if "radius_m" in wp and wp["radius_m"] is not None:
            param3 = float(wp["radius_m"])
        elif param3 == 0.0:
            param3 = 50.0
    elif wp_type == "DO_SET_SERVO":
        frame = mavutil.mavlink.MAV_FRAME_MISSION
        param1 = float(wp.get("servo_channel", param1 or 9))
        param2 = float(wp.get("pwm", param2 or 1900))
        return command, frame, param1, param2, 0.0, 0.0, 0, 0, 0.0

    frame = mavutil.mavlink.MAV_FRAME_GLOBAL_RELATIVE_ALT_INT
    lat_e7 = int(round(lat_deg * 1e7))
    lon_e7 = int(round(lon_deg * 1e7))
    return command, frame, param1, param2, param3, param4, lat_e7, lon_e7, alt_m


def _parse_mission_item(msg) -> dict:
    """MISSION_ITEM_INT veya MISSION_ITEM mesajını normalize waypoint'e çevirir."""
    cmd = int(msg.command)
    wp_type = CMD_TO_WP_TYPE.get(cmd)
    if wp_type is None:
        # WAYPOINT varsaymak tehlikeli: koordinatsız komutlar 0,0 noktası olarak araca geri yüklenebilir
        raise RuntimeError(f"Araçtaki görev desteklenmeyen bir komut içeriyor (sıra {int(msg.seq)}, MAV_CMD {cmd}).")
    is_int = msg.get_type() == "MISSION_ITEM_INT"
    scale = 1e7 if is_int else 1.0

    lat_deg = round(float(msg.x) / scale, 7)
    lon_deg = round(float(msg.y) / scale, 7)
    alt_m = round(float(msg.z), 2)

    item: dict = {
        "type": wp_type,
        "lat_deg": lat_deg,
        "lon_deg": lon_deg,
        "alt_m": alt_m,
        "param1": round(float(msg.param1), 2),
        "param2": round(float(msg.param2), 2),
        "param3": round(float(msg.param3), 2),
        "param4": round(float(msg.param4), 2),
    }

    if wp_type == "WAYPOINT":
        item["hold_s"] = round(float(msg.param1), 2)
        item["radius_m"] = round(float(msg.param2), 2)
    elif wp_type == "TAKEOFF":
        item["pitch_deg"] = round(float(msg.param1), 2)
    elif wp_type == "LOITER_UNLIM":
        item["radius_m"] = round(float(msg.param3), 2)
    elif wp_type == "LOITER_TURNS":
        item["turns"] = round(float(msg.param1), 2)
        item["radius_m"] = round(float(msg.param3), 2)
    elif wp_type == "DO_SET_SERVO":
        item["servo_channel"] = int(round(float(msg.param1)))
        item["pwm"] = int(round(float(msg.param2)))

    return item


def _ack_name(ack_type: int) -> str:
    entry = mavutil.mavlink.enums.get("MAV_MISSION_RESULT", {}).get(ack_type)
    return entry.name if entry else f"MAV_MISSION_RESULT_{ack_type}"


def upload(
    conn,
    waypoints: list[dict],
    autopilot: str = "ArduPilot",
    timeout_s: float = 5.0,
) -> int:
    """Görev listesini otopilota yükler. Yüklenen görev öğesi sayısını döndürür."""
    use_dummy_home = autopilot != "PX4"
    items = ([{"type": "WAYPOINT", "lat_deg": 0.0, "lon_deg": 0.0, "alt_m": 0.0}] if use_dummy_home else []) + list(waypoints)
    count = len(items)

    conn.mav.mission_count_send(
        conn.target_system,
        conn.target_component,
        count,
        mavutil.mavlink.MAV_MISSION_TYPE_MISSION,
    )

    while True:
        msg = conn.recv_match(type=_REQUEST_TYPES, blocking=True, timeout=timeout_s)
        if msg is None:
            raise RuntimeError("Görev yükleme zaman aşımına uğradı.")
        if msg.get_type() == "MISSION_ACK":
            if msg.type == mavutil.mavlink.MAV_MISSION_ACCEPTED:
                return len(waypoints)
            raise RuntimeError(f"Görev reddedildi: {_ack_name(msg.type)}")

        seq = int(msg.seq)
        if seq < 0 or seq >= count:
            raise RuntimeError(f"Geçersiz görev sırası istendi: seq={seq}")

        if use_dummy_home and seq == 0:
            command = mavutil.mavlink.MAV_CMD_NAV_WAYPOINT
            frame = mavutil.mavlink.MAV_FRAME_GLOBAL_RELATIVE_ALT_INT
            param1 = param2 = param3 = param4 = 0.0
            lat_e7 = lon_e7 = 0
            alt_m = 0.0
        else:
            command, frame, param1, param2, param3, param4, lat_e7, lon_e7, alt_m = _build_params(items[seq])

        conn.mav.mission_item_int_send(
            conn.target_system,
            conn.target_component,
            seq,
            frame,
            command,
            1 if (not use_dummy_home and seq == 0) else 0,
            1,  # autocontinue
            param1,
            param2,
            param3,
            param4,
            lat_e7,
            lon_e7,
            alt_m,
            mavutil.mavlink.MAV_MISSION_TYPE_MISSION,
        )


def download(
    conn,
    autopilot: str = "ArduPilot",
    timeout_s: float = 5.0,
) -> list[dict]:
    """Otopilottaki kayıtlı görevi okuyup normalize liste olarak döndürür."""
    conn.mav.mission_request_list_send(
        conn.target_system,
        conn.target_component,
        mavutil.mavlink.MAV_MISSION_TYPE_MISSION,
    )

    count_msg = conn.recv_match(type="MISSION_COUNT", blocking=True, timeout=timeout_s)
    if count_msg is None:
        raise RuntimeError("Araçtan görev sayısı alınamadı (zaman aşımı).")

    total = int(count_msg.count)
    messages: list = []

    for seq in range(total):
        conn.mav.mission_request_int_send(
            conn.target_system,
            conn.target_component,
            seq,
            mavutil.mavlink.MAV_MISSION_TYPE_MISSION,
        )
        msg = conn.recv_match(type=_ITEM_TYPES, blocking=True, timeout=timeout_s)
        if msg is None:
            # Eski ArduPilot sürümleri için MISSION_REQUEST ile bir kez daha dene
            conn.mav.mission_request_send(
                conn.target_system,
                conn.target_component,
                seq,
            )
            msg = conn.recv_match(type=_ITEM_TYPES, blocking=True, timeout=timeout_s)
        if msg is None:
            raise RuntimeError(f"Görev öğesi okunamadı (seq={seq}).")
        messages.append(msg)

    conn.mav.mission_ack_send(
        conn.target_system,
        conn.target_component,
        mavutil.mavlink.MAV_MISSION_ACCEPTED,
        mavutil.mavlink.MAV_MISSION_TYPE_MISSION,
    )

    # ArduPilot'ta seq 0 ev konumudur
    if autopilot != "PX4":
        messages = messages[1:]
    return [_parse_mission_item(m) for m in messages]


def clear(conn, timeout_s: float = 5.0) -> None:
    """Otopilottaki tüm görev öğelerini temizler."""
    conn.mav.mission_clear_all_send(
        conn.target_system,
        conn.target_component,
        mavutil.mavlink.MAV_MISSION_TYPE_MISSION,
    )
    msg = conn.recv_match(type="MISSION_ACK", blocking=True, timeout=timeout_s)
    if msg is None:
        raise RuntimeError("Görev silme onayı alınamadı (zaman aşımı).")
    if msg.type != mavutil.mavlink.MAV_MISSION_ACCEPTED:
        raise RuntimeError(f"Görev silme reddedildi: {_ack_name(msg.type)}")


def upload_fence(
    conn,
    polygon: list[dict],
    exclusions: list[dict],
    timeout_s: float = 5.0,
) -> int:
    """Poligon dahil etme ve dairesel hariç tutma bölgelerini MAV_MISSION_TYPE_FENCE olarak yükler."""
    fence_type = mavutil.mavlink.MAV_MISSION_TYPE_FENCE
    frame = mavutil.mavlink.MAV_FRAME_GLOBAL_INT
    items: list[tuple[int, float, int, int]] = []

    if len(polygon) >= 3:
        vertex_count = float(len(polygon))
        cmd_poly = mavutil.mavlink.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION
        for vertex in polygon:
            lat_e7 = int(round(float(vertex["lat_deg"]) * 1e7))
            lon_e7 = int(round(float(vertex["lon_deg"]) * 1e7))
            items.append((cmd_poly, vertex_count, lat_e7, lon_e7))

    cmd_excl = mavutil.mavlink.MAV_CMD_NAV_FENCE_CIRCLE_EXCLUSION
    for excl in exclusions:
        lat_e7 = int(round(float(excl["lat_deg"]) * 1e7))
        lon_e7 = int(round(float(excl["lon_deg"]) * 1e7))
        radius_m = float(excl["radius_m"])
        items.append((cmd_excl, radius_m, lat_e7, lon_e7))

    count = len(items)
    conn.mav.mission_count_send(
        conn.target_system,
        conn.target_component,
        count,
        fence_type,
    )

    deadline = time.monotonic() + timeout_s
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RuntimeError("Geofence yükleme zaman aşımına uğradı.")
        msg = conn.recv_match(type=_REQUEST_TYPES, blocking=True, timeout=remaining)
        if msg is None:
            raise RuntimeError("Geofence yükleme zaman aşımına uğradı.")

        msg_mtype = getattr(msg, "mission_type", fence_type)
        if int(msg_mtype) != fence_type:
            continue

        if msg.get_type() == "MISSION_ACK":
            if msg.type == mavutil.mavlink.MAV_MISSION_ACCEPTED:
                return count
            raise RuntimeError(f"Geofence reddedildi: {_ack_name(msg.type)}")

        seq = int(msg.seq)
        if seq < 0 or seq >= count:
            raise RuntimeError(f"Geçersiz geofence sırası istendi: seq={seq}")

        command, param1, lat_e7, lon_e7 = items[seq]
        conn.mav.mission_item_int_send(
            conn.target_system,
            conn.target_component,
            seq,
            frame,
            command,
            0,
            1,
            param1,
            0.0,
            0.0,
            0.0,
            lat_e7,
            lon_e7,
            0.0,
            fence_type,
        )
        deadline = time.monotonic() + timeout_s

