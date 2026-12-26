"""MAVLink parametre okuma ve yazma (ArduPilot & PX4 uyumlu).

Sadece MAVLink bağlantısının sahibi olan reader thread içinden çağrılmalıdır.
"""

from __future__ import annotations

import os
import time

os.environ.setdefault("MAVLINK20", "1")

from pymavlink import mavutil


def _decode_param_id(raw_id) -> str:
    if isinstance(raw_id, (bytes, bytearray)):
        text = raw_id.decode("utf-8", errors="ignore")
    else:
        text = str(raw_id)
    return text.rstrip("\x00")


def fetch_all(conn, timeout_s: float = 6.0) -> list[dict]:
    """Araçtaki tüm parametreleri okur ve ada göre sıralı liste döndürür."""
    conn.mav.param_request_list_send(conn.target_system, conn.target_component)

    collected: dict[str, dict] = {}
    expected_count: int | None = None
    deadline = time.monotonic() + timeout_s

    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        msg = conn.recv_match(type="PARAM_VALUE", blocking=True, timeout=remaining)
        if msg is None:
            break

        name = _decode_param_id(msg.param_id)
        if name:
            collected[name] = {
                "name": name,
                "value": float(msg.param_value),
                "param_type": int(msg.param_type),
            }

        param_count = int(getattr(msg, "param_count", 0))
        if param_count > 0:
            expected_count = param_count
        elif param_count == 0 and expected_count is None:
            expected_count = 0

        if expected_count is not None and len(collected) >= expected_count:
            break

    return sorted(collected.values(), key=lambda item: item["name"])


def set_param(
    conn,
    name: str,
    value: float,
    param_type: int | None = None,
    timeout_s: float = 4.0,
) -> dict:
    """Belirtilen parametreyi günceller ve araçtan dönen onaylı değeri döndürür."""
    clean_name = name.strip()
    try:
        name_bytes = clean_name.encode("ascii")
    except UnicodeEncodeError as exc:
        raise RuntimeError("Parametre adı yalnızca ASCII karakterler içerebilir.") from exc

    if not name_bytes or len(name_bytes) > 16:
        raise RuntimeError("Parametre adı 1 ile 16 bayt arasında olmalıdır.")

    resolved_type = (
        int(param_type)
        if param_type is not None
        else int(mavutil.mavlink.MAV_PARAM_TYPE_REAL32)
    )

    conn.mav.param_set_send(
        conn.target_system,
        conn.target_component,
        name_bytes,
        float(value),
        resolved_type,
    )

    deadline = time.monotonic() + timeout_s
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        msg = conn.recv_match(type="PARAM_VALUE", blocking=True, timeout=remaining)
        if msg is None:
            break
        echoed_name = _decode_param_id(msg.param_id)
        if echoed_name == clean_name:
            return {
                "name": echoed_name,
                "value": float(msg.param_value),
                "param_type": int(msg.param_type),
            }

    raise RuntimeError(f"Parametre güncelleme zaman aşımına uğradı: {clean_name}")
