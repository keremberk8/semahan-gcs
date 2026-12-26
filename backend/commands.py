"""MAVLink uçuş kontrol komutları (ARM/DISARM, Mod, RTL, Servo, Guided Git).

Tüm komutlar MAVLink bağlantısının sahibi olan reader thread içinde çalışır.
"""

from pymavlink import mavutil

_RESULT_LABELS: dict[int, str] = {
    mavutil.mavlink.MAV_RESULT_ACCEPTED: "Kabul edildi",
    mavutil.mavlink.MAV_RESULT_TEMPORARILY_REJECTED: "Geçici olarak reddedildi",
    mavutil.mavlink.MAV_RESULT_DENIED: "Reddedildi",
    mavutil.mavlink.MAV_RESULT_UNSUPPORTED: "Desteklenmiyor",
    mavutil.mavlink.MAV_RESULT_FAILED: "Başarısız",
    mavutil.mavlink.MAV_RESULT_IN_PROGRESS: "İşleniyor",
}


def _wait_command_ack(conn, expected_cmd: int | None = None, timeout_s: float = 4.0) -> dict:
    """İlgili COMMAND_ACK mesajını bekler ve sonucu döndürür."""
    while True:
        ack = conn.recv_match(type="COMMAND_ACK", blocking=True, timeout=timeout_s)
        if ack is None:
            raise RuntimeError("Araçtan komut onayı (COMMAND_ACK) alınamadı.")
        # Geciken başka bir onay (ör. mod değişikliği) bu komutun sonucu sayılmamalı
        if expected_cmd is not None and ack.command != expected_cmd:
            continue
        result = int(ack.result)
        label = _RESULT_LABELS.get(result, f"MAV_RESULT_{result}")
        if result in (
            mavutil.mavlink.MAV_RESULT_ACCEPTED,
            mavutil.mavlink.MAV_RESULT_IN_PROGRESS,
        ):
            return {"ok": True, "result": result, "message": label}
        raise RuntimeError(f"Komut {label} (kod {result})")


def set_arm(conn, arm: bool, force: bool = False, timeout_s: float = 4.0) -> dict:
    """Aracı ARM veya DISARM eder."""
    conn.mav.command_long_send(
        conn.target_system,
        conn.target_component,
        mavutil.mavlink.MAV_CMD_COMPONENT_ARM_DISARM,
        0,
        1.0 if arm else 0.0,
        21196.0 if force else 0.0,
        0.0, 0.0, 0.0, 0.0, 0.0,
    )
    res = _wait_command_ack(conn, mavutil.mavlink.MAV_CMD_COMPONENT_ARM_DISARM, timeout_s)
    res["armed"] = arm
    res["message"] = "Araç ARM edildi." if arm else "Araç DISARM edildi."
    return res


def set_mode(conn, mode_name: str, timeout_s: float = 4.0) -> dict:
    """Uçuş modunu mod adı üzerinden değiştirir."""
    target = mode_name.strip().upper()
    mapping = conn.mode_mapping() or {}
    if not mapping:
        raise RuntimeError("Otopilot mod haritası henüz alınamadı.")
    # Büyük/küçük harf duyarsız eşleştirme
    normalized = {k.upper(): v for k, v in mapping.items()}
    if target not in normalized:
        supported = ", ".join(sorted(normalized.keys()))
        raise RuntimeError(f"'{target}' modu desteklenmiyor. Geçerli modlar: {supported}")

    mode_id = normalized[target]
    if isinstance(mode_id, tuple):
        # PX4 mod haritası (base_mode, main_mode, sub_mode) üçlüsü döndürür
        conn.set_mode_px4(*mode_id)
    else:
        conn.set_mode(mode_id)
    res = _wait_command_ack(conn, mavutil.mavlink.MAV_CMD_DO_SET_MODE, timeout_s)
    res["mode"] = target
    res["message"] = f"Uçuş modu {target} olarak değiştirildi."
    return res


def trigger_rtl(conn, timeout_s: float = 4.0) -> dict:
    """Acil eve dönüş (RTL) başlatır."""
    mapping = conn.mode_mapping() or {}
    normalized = {k.upper(): v for k, v in mapping.items()}
    if "RTL" in normalized:
        return set_mode(conn, "RTL", timeout_s=timeout_s)
    if "AUTO.RTL" in normalized:
        return set_mode(conn, "AUTO.RTL", timeout_s=timeout_s)

    conn.mav.command_long_send(
        conn.target_system,
        conn.target_component,
        mavutil.mavlink.MAV_CMD_NAV_RETURN_TO_LAUNCH,
        0,
        0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    )
    res = _wait_command_ack(conn, mavutil.mavlink.MAV_CMD_NAV_RETURN_TO_LAUNCH, timeout_s)
    res["mode"] = "RTL"
    res["message"] = "Acil RTL komutu gönderildi."
    return res


def set_servo(conn, channel: int, pwm: int, timeout_s: float = 4.0) -> dict:
    """Faydalı yük / servo kanalına PWM komutu gönderir."""
    if not (1 <= channel <= 16):
        raise RuntimeError("Servo kanalı 1 ile 16 arasında olmalıdır.")
    if not (500 <= pwm <= 2500):
        raise RuntimeError("PWM değeri 500 ile 2500 µs arasında olmalıdır.")

    conn.mav.command_long_send(
        conn.target_system,
        conn.target_component,
        mavutil.mavlink.MAV_CMD_DO_SET_SERVO,
        0,
        float(channel),
        float(pwm),
        0.0, 0.0, 0.0, 0.0, 0.0,
    )
    res = _wait_command_ack(conn, mavutil.mavlink.MAV_CMD_DO_SET_SERVO, timeout_s)
    res["channel"] = channel
    res["pwm"] = pwm
    res["message"] = f"CH{channel} → {pwm} µs komutu gönderildi."
    return res


def guided_goto(
    conn,
    lat_deg: float,
    lon_deg: float,
    alt_m: float,
    timeout_s: float = 4.0,
) -> dict:
    """GUIDED modda hedef koordinata yönlendirir."""
    if not (-90.0 <= lat_deg <= 90.0 and -180.0 <= lon_deg <= 180.0):
        raise RuntimeError("Geçersiz enlem/boylam koordinatı.")
    if alt_m < 0.0:
        raise RuntimeError("Hedef irtifa negatif olamaz.")

    conn.mav.mission_item_int_send(
        conn.target_system,
        conn.target_component,
        0,
        mavutil.mavlink.MAV_FRAME_GLOBAL_RELATIVE_ALT_INT,
        mavutil.mavlink.MAV_CMD_NAV_WAYPOINT,
        2,  # current=2: ArduPilot GUIDED goto
        1,
        0.0, 0.0, 0.0, 0.0,
        int(round(lat_deg * 1e7)),
        int(round(lon_deg * 1e7)),
        float(alt_m),
    )
    return {
        "ok": True,
        "lat_deg": lat_deg,
        "lon_deg": lon_deg,
        "alt_m": alt_m,
        "message": f"GUIDED hedef gönderildi: {lat_deg:.5f}, {lon_deg:.5f} ({alt_m:.0f} m).",
    }
