import math
import socket
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from pymavlink import mavutil

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import app as app_module
import commands
import mission
import sim_vehicle_mock
import telemetry


def _free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_telemetry_normalize_all_messages():
    hb = SimpleNamespace(
        get_type=lambda: "HEARTBEAT",
        base_mode=mavutil.mavlink.MAV_MODE_FLAG_SAFETY_ARMED | mavutil.mavlink.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED,
        autopilot=mavutil.mavlink.MAV_AUTOPILOT_ARDUPILOTMEGA,
        type=mavutil.mavlink.MAV_TYPE_FIXED_WING,
        custom_mode=10,
    )
    out = telemetry.normalize(hb)
    assert out["armed"] is True
    assert out["autopilot"] == "ArduPilot"
    assert out["vehicle_type"] == "Sabit Kanat"
    assert out["flight_mode"] == "AUTO"

    gpi = SimpleNamespace(
        get_type=lambda: "GLOBAL_POSITION_INT",
        time_boot_ms=12500,
        relative_alt=95000,
        alt=1067000,
        lat=397825000,
        lon=328012000,
        vz=-150,
        hdg=65535,
    )
    out = telemetry.normalize(gpi)
    assert out["schema"] == 2
    assert out["time_s"] == 12.5
    assert out["alt_m"] == 95.0
    assert out["climb_mps"] == 1.5
    assert "hdg_deg" not in out

    att = SimpleNamespace(
        get_type=lambda: "ATTITUDE",
        roll=math.radians(15.0),
        pitch=math.radians(-4.0),
        yaw=math.radians(-90.0),
    )
    out = telemetry.normalize(att)
    assert out["roll_deg"] == pytest.approx(15.0, abs=0.05)
    assert out["pitch_deg"] == pytest.approx(-4.0, abs=0.05)
    assert out["yaw_deg"] == pytest.approx(270.0, abs=0.05)

    sys_s = SimpleNamespace(
        get_type=lambda: "SYS_STATUS",
        voltage_battery=65535,
        current_battery=-1,
        battery_remaining=-1,
    )
    assert telemetry.normalize(sys_s) == {}

    sys_valid = SimpleNamespace(
        get_type=lambda: "SYS_STATUS",
        voltage_battery=24500,
        current_battery=1230,
        battery_remaining=88,
    )
    assert telemetry.normalize(sys_valid) == {
        "battery_v": 24.5,
        "battery_a": 12.3,
        "battery_pct": 88,
    }

    gps = SimpleNamespace(
        get_type=lambda: "GPS_RAW_INT",
        fix_type=3,
        satellites_visible=14,
        eph=72,
    )
    assert telemetry.normalize(gps)["gps_fix_label"] == "3D FIX"
    assert telemetry.normalize(gps)["gps_hdop"] == 0.72

    radio = SimpleNamespace(get_type=lambda: "RADIO_STATUS", rssi=127, remrssi=120)
    assert telemetry.normalize(radio)["link_quality_pct"] == 50

    wind = SimpleNamespace(get_type=lambda: "WIND", speed=4.5, direction=-90.0)
    assert telemetry.normalize(wind) == {"wind_speed_mps": 4.5, "wind_dir_deg": 270.0}

    st = SimpleNamespace(get_type=lambda: "STATUSTEXT", severity=4, text=b"Low battery\x00\x00")
    st_out = telemetry.normalize_statustext(st, 7, 15.2)
    assert st_out == {
        "id": 7,
        "time_s": 15.2,
        "severity": 4,
        "severity_label": "WARNING",
        "text": "Low battery",
    }


def test_mission_upload_download_clear_unit():
    class FakeMav:
        def __init__(self, conn):
            self.conn = conn

        def mission_count_send(self, sys_id, comp_id, count, mtype=0):
            self.conn.expected = count
            self.conn.queue.append(SimpleNamespace(get_type=lambda: "MISSION_REQUEST_INT", seq=0))

        def mission_item_int_send(self, sys_id, comp_id, seq, frame, cmd, cur, auto, p1, p2, p3, p4, x, y, z, mtype=0):
            self.conn.stored[seq] = SimpleNamespace(
                get_type=lambda: "MISSION_ITEM_INT",
                seq=seq, frame=frame, command=cmd, param1=p1, param2=p2, param3=p3, param4=p4, x=x, y=y, z=z,
            )
            if seq + 1 < self.conn.expected:
                self.conn.queue.append(SimpleNamespace(get_type=lambda: "MISSION_REQUEST_INT", seq=seq + 1))
            else:
                self.conn.queue.append(SimpleNamespace(get_type=lambda: "MISSION_ACK", type=mavutil.mavlink.MAV_MISSION_ACCEPTED))

        def mission_request_list_send(self, sys_id, comp_id, mtype=0):
            self.conn.queue.append(SimpleNamespace(get_type=lambda: "MISSION_COUNT", count=len(self.conn.stored)))

        def mission_request_int_send(self, sys_id, comp_id, seq, mtype=0):
            self.conn.queue.append(self.conn.stored[seq])

        def mission_ack_send(self, sys_id, comp_id, ack_type, mtype=0):
            self.conn.acks.append(ack_type)

        def mission_clear_all_send(self, sys_id, comp_id, mtype=0):
            self.conn.stored.clear()
            self.conn.queue.append(SimpleNamespace(get_type=lambda: "MISSION_ACK", type=mavutil.mavlink.MAV_MISSION_ACCEPTED))

    class FakeConn:
        def __init__(self):
            self.target_system = 1
            self.target_component = 1
            self.stored = {}
            self.queue = []
            self.expected = 0
            self.acks = []
            self.mav = FakeMav(self)

        def recv_match(self, type=None, blocking=True, timeout=5):
            if not self.queue:
                return None
            return self.queue.pop(0)

    conn = FakeConn()
    wps = [
        {"type": "TAKEOFF", "lat_deg": 39.78, "lon_deg": 32.80, "alt_m": 60.0, "pitch_deg": 18.0},
        {"type": "WAYPOINT", "lat_deg": 39.79, "lon_deg": 32.81, "alt_m": 95.0},
        {"type": "DO_SET_SERVO", "servo_channel": 9, "pwm": 1900},
    ]
    assert mission.upload(conn, wps, autopilot="ArduPilot") == 3
    assert len(conn.stored) == 4  # dummy home + 3

    downloaded = mission.download(conn, autopilot="ArduPilot")
    assert len(downloaded) == 3
    assert downloaded[0]["type"] == "TAKEOFF"
    assert downloaded[0]["pitch_deg"] == 18.0
    assert downloaded[1]["lat_deg"] == pytest.approx(39.79, abs=1e-5)
    assert downloaded[2]["type"] == "DO_SET_SERVO"
    assert downloaded[2]["servo_channel"] == 9
    assert downloaded[2]["pwm"] == 1900

    mission.clear(conn)
    assert len(conn.stored) == 0


def test_end_to_end_simulator_and_api():
    port = _free_udp_port()
    stop_flag = threading.Event()

    def _run_sim():
        conn = mavutil.mavlink_connection(f"udpout:127.0.0.1:{port}", source_system=1, source_component=1, dialect="ardupilotmega")
        sim = sim_vehicle_mock.SimVehicle()
        last = 0.0
        while not stop_flag.is_set():
            while True:
                msg = conn.recv_match(blocking=False)
                if msg is None:
                    break
                sim_vehicle_mock._handle_incoming(conn, sim, msg)
            now = time.monotonic()
            if now - last >= 0.15:
                sim.step(0.15)
                boot_ms = int(sim.time_s * 1000)
                base_mode = mavutil.mavlink.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED | (
                    mavutil.mavlink.MAV_MODE_FLAG_SAFETY_ARMED if sim.armed else 0
                )
                conn.mav.heartbeat_send(
                    mavutil.mavlink.MAV_TYPE_FIXED_WING,
                    mavutil.mavlink.MAV_AUTOPILOT_ARDUPILOTMEGA,
                    base_mode,
                    sim_vehicle_mock.PLANE_MODES[sim.mode_name],
                    mavutil.mavlink.MAV_STATE_ACTIVE,
                )
                conn.mav.global_position_int_send(
                    boot_ms, int(sim.lat_deg * 1e7), int(sim.lon_deg * 1e7),
                    int((sim.alt_m + 972) * 1000), int(sim.alt_m * 1000), 0, 0, 0, 6000,
                )
                conn.mav.attitude_send(boot_ms, 0.1, -0.05, 1.0, 0, 0, 0)
                conn.mav.gps_raw_int_send(boot_ms * 1000, 3, int(sim.lat_deg * 1e7), int(sim.lon_deg * 1e7), 1000000, 72, 110, 2000, 6000, 14)
                while sim.pending_texts:
                    sev, txt = sim.pending_texts.pop(0)
                    conn.mav.statustext_send(sev, txt.encode("utf-8")[:50])
                last = now
            time.sleep(0.01)
        conn.close()

    t = threading.Thread(target=_run_sim, daemon=True)
    t.start()

    old_conn = app_module.bridge._connection_str
    try:
        app_module.bridge.start()
        app_module.bridge.request_connect(f"udpin:127.0.0.1:{port}", 57600)

        # Heartbeat bekle
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            if app_module.bridge.get_connection_status()["link_ok"]:
                break
            time.sleep(0.1)
        assert app_module.bridge.get_connection_status()["link_ok"] is True

        client = TestClient(app_module.app)
        assert client.get("/health").json()["ok"] is True

        # WebSocket snapshot kontrolü
        with client.websocket_connect("/ws") as ws:
            frame = ws.receive_json()
            assert frame["link_ok"] is True
            assert frame["gps_fix_label"] == "3D FIX"
            assert frame["autopilot"] == "ArduPilot"

        # Mission upload -> download roundtrip
        payload = {
            "waypoints": [
                {"type": "WAYPOINT", "lat_deg": 39.785, "lon_deg": 32.805, "alt_m": 100.0},
                {"type": "DO_SET_SERVO", "servo_channel": 9, "pwm": 1900},
            ]
        }
        assert client.post("/mission", json=payload).json()["count"] == 2
        dl = client.get("/mission").json()
        assert len(dl["waypoints"]) == 2
        assert dl["waypoints"][1]["type"] == "DO_SET_SERVO"

        # Mode / Servo / Disarm / Arm
        assert client.post("/command/mode", json={"mode": "LOITER"}).json()["mode"] == "LOITER"
        assert client.post("/command/servo", json={"channel": 9, "pwm": 1900}).json()["ok"] is True
        assert client.post("/command/arm", json={"arm": False}).json()["armed"] is False
        assert client.post("/command/arm", json={"arm": True}).json()["armed"] is True

        # STATUSTEXT geldi mi (asenkron UDP yayını için kısa bekleme)
        deadline = time.monotonic() + 1.5
        msgs = []
        while time.monotonic() < deadline:
            msgs = client.get("/status-messages").json()["messages"]
            if any("SEMAHAN" in m["text"] for m in msgs):
                break
            time.sleep(0.05)
        assert any("SEMAHAN" in m["text"] for m in msgs)
    finally:
        stop_flag.set()
        app_module.bridge.request_connect(old_conn, 57600)
        t.join(timeout=2.0)


def test_cors_allows_lan_and_capacitor_origins():
    client = TestClient(app_module.app)
    for origin in (
        "http://192.168.1.42:3000",
        "capacitor://localhost",
        "http://127.0.0.1:43210",
    ):
        resp = client.get("/health", headers={"Origin": origin})
        assert resp.status_code == 200
        assert resp.headers.get("access-control-allow-origin") == origin

        preflight = client.options(
            "/health",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
            },
        )
        assert preflight.status_code == 200
        assert preflight.headers.get("access-control-allow-origin") == origin

    blocked = client.get("/health", headers={"Origin": "https://untrusted.example.com"})
    assert blocked.status_code == 200
    assert "access-control-allow-origin" not in blocked.headers

