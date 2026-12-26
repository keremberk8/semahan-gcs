import asyncio
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import math
import os
import socket
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

os.environ.setdefault("MAVLINK20", "1")

import pytest
from fastapi.testclient import TestClient
from pymavlink import mavutil

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import app as app_module
import commands
import mission
import params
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
        target_conn = f"udpin:127.0.0.1:{port}"
        app_module.bridge.request_connect(target_conn, 57600)

        # Yeni bağlantıya geçişi ve heartbeat'i bekle
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            st = app_module.bridge.get_connection_status()
            if st["connection_str"] == target_conn and st["link_ok"]:
                break
            time.sleep(0.05)
        st = app_module.bridge.get_connection_status()
        assert st["connection_str"] == target_conn and st["link_ok"] is True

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


def test_team_pin_protection(monkeypatch, tmp_path):
    monkeypatch.setattr(app_module, "RECORDINGS_DIR", tmp_path)
    rec = tmp_path / "flight-pin-test.jsonl"
    rec.write_text('{"time_s": 1.0, "alt_m": 50.0}\n', encoding="utf-8")

    old_pin = app_module._get_team_pin()
    client = TestClient(app_module.app)
    try:
        app_module._set_team_pin("")
        assert client.get("/security/status").json() == {"pin_enabled": False}

        # Enable PIN
        r = client.post("/security/pin", json={"current_pin": "", "new_pin": "2026"})
        assert r.status_code == 200
        assert r.json() == {"ok": True, "pin_enabled": True}
        assert client.get("/security/status").json() == {"pin_enabled": True}

        # Wrong current_pin cannot change/disable PIN
        r_bad_change = client.post("/security/pin", json={"current_pin": "9999", "new_pin": ""})
        assert r_bad_change.status_code == 401

        # Protected endpoints reject missing or wrong X-Team-Pin
        protected_calls = [
            ("POST", "/connection/disconnect", None),
            ("DELETE", "/mission", None),
            ("POST", "/fence", {"polygon": [], "exclusions": []}),
            ("POST", "/params", {"name": "RTL_ALTITUDE", "value": 90.0}),
            ("POST", "/command/rtl", None),
            ("POST", "/competition/config", {"server_url": "http://example.invalid", "team_number": 5, "enabled": False}),
            ("POST", "/competition/demo-rivals", {"enabled": True}),
            ("POST", "/competition/lock-event", {"target_team_id": 12, "duration_s": 4.2, "autonomous": True}),
            ("POST", "/competition/qr-event", {"text": "SEMAHAN-QR"}),
            ("DELETE", "/recordings/flight-pin-test.jsonl", None),
        ]
        for method, path, body in protected_calls:
            resp_missing = client.request(method, path, json=body)
            assert resp_missing.status_code == 401, f"{method} {path} expected 401 without PIN"
            resp_wrong = client.request(method, path, json=body, headers={"X-Team-Pin": "0000"})
            assert resp_wrong.status_code == 401, f"{method} {path} expected 401 with wrong PIN"

        # Correct PIN succeeds
        ok_headers = {"X-Team-Pin": "2026"}
        assert client.post("/competition/demo-rivals", json={"enabled": True}, headers=ok_headers).status_code == 200
        assert client.post("/competition/demo-rivals", json={"enabled": False}, headers=ok_headers).status_code == 200
        assert client.delete("/recordings/flight-pin-test.jsonl", headers=ok_headers).status_code == 200

        # Disable PIN with matching current_pin
        r_disable = client.post("/security/pin", json={"current_pin": "2026", "new_pin": ""})
        assert r_disable.status_code == 200
        assert r_disable.json() == {"ok": True, "pin_enabled": False}
        assert client.post("/competition/demo-rivals", json={"enabled": False}).status_code == 200
    finally:
        app_module._set_team_pin(old_pin)
        app_module.competition.set_demo_rivals(False)


def test_recordings_api_and_traversal_rejection(monkeypatch, tmp_path):
    rec_dir = tmp_path / "recordings"
    rec_dir.mkdir()
    secret = tmp_path / "secret.jsonl"
    secret.write_text('{"secret": true}\n', encoding="utf-8")

    older = rec_dir / "20261225-100000-1.jsonl"
    older.write_text('{"time_s": 1.0, "alt_m": 40.0}\n\n', encoding="utf-8")
    os.utime(older, (1700000000, 1700000000))

    newer = rec_dir / "20261226-100000-2.jsonl"
    newer.write_text(
        json.dumps({"time_s": 1.0, "alt_m": 90.0}) + "\n"
        + json.dumps({"time_s": 1.2, "alt_m": 92.5}) + "\n",
        encoding="utf-8",
    )
    os.utime(newer, (1700005000, 1700005000))

    # Non-jsonl file should be ignored in listing
    (rec_dir / "notes.txt").write_text("ignore me\n", encoding="utf-8")

    monkeypatch.setattr(app_module, "RECORDINGS_DIR", rec_dir)
    old_pin = app_module._get_team_pin()
    app_module._set_team_pin("")
    client = TestClient(app_module.app)
    try:
        listing = client.get("/recordings")
        assert listing.status_code == 200
        items = listing.json()["recordings"]
        assert [i["name"] for i in items] == [newer.name, older.name]
        assert items[0]["frame_count"] == 2
        assert items[0]["size_bytes"] == newer.stat().st_size
        assert "modified_iso" in items[0]
        assert items[1]["frame_count"] == 1

        detail = client.get(f"/recordings/{newer.name}")
        assert detail.status_code == 200
        assert detail.json()["name"] == newer.name
        assert len(detail.json()["frames"]) == 2
        assert detail.json()["frames"][1]["alt_m"] == 92.5

        assert client.get("/recordings/does-not-exist.jsonl").status_code == 404

        for bad_name in ("..%2Fsecret.jsonl", "../secret.jsonl", "bad.txt", "sub%2Ffile.jsonl"):
            assert client.get(f"/recordings/{bad_name}").status_code in (400, 404)
            assert client.delete(f"/recordings/{bad_name}").status_code in (400, 404)
        assert secret.exists()

        deleted = client.delete(f"/recordings/{older.name}")
        assert deleted.status_code == 200
        assert not older.exists()
        assert [i["name"] for i in client.get("/recordings").json()["recordings"]] == [newer.name]
    finally:
        app_module._set_team_pin(old_pin)


def test_params_and_fence_roundtrip_with_mock_simulator():
    port = _free_udp_port()
    stop_flag = threading.Event()
    sim = sim_vehicle_mock.SimVehicle()

    def _run_sim():
        conn = mavutil.mavlink_connection(
            f"udpout:127.0.0.1:{port}",
            source_system=1,
            source_component=1,
            dialect="ardupilotmega",
        )
        last = 0.0
        while not stop_flag.is_set():
            while True:
                msg = conn.recv_match(blocking=False)
                if msg is None:
                    break
                sim_vehicle_mock._handle_incoming(conn, sim, msg)
            now = time.monotonic()
            if now - last >= 0.12:
                sim.step(0.12)
                base_mode = mavutil.mavlink.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED | mavutil.mavlink.MAV_MODE_FLAG_SAFETY_ARMED
                conn.mav.heartbeat_send(
                    mavutil.mavlink.MAV_TYPE_FIXED_WING,
                    mavutil.mavlink.MAV_AUTOPILOT_ARDUPILOTMEGA,
                    base_mode,
                    sim_vehicle_mock.PLANE_MODES[sim.mode_name],
                    mavutil.mavlink.MAV_STATE_ACTIVE,
                )
                while sim.pending_texts:
                    sev, txt = sim.pending_texts.pop(0)
                    conn.mav.statustext_send(sev, txt.encode("utf-8")[:50])
                last = now
            time.sleep(0.01)
        conn.close()

    t = threading.Thread(target=_run_sim, daemon=True)
    t.start()

    old_conn = app_module.bridge._connection_str
    old_pin = app_module._get_team_pin()
    app_module._set_team_pin("")
    try:
        app_module.bridge.start()
        target_conn = f"udpin:127.0.0.1:{port}"
        app_module.bridge.request_connect(target_conn, 57600)

        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            st = app_module.bridge.get_connection_status()
            if st["connection_str"] == target_conn and st["link_ok"]:
                break
            time.sleep(0.05)
        st = app_module.bridge.get_connection_status()
        assert st["connection_str"] == target_conn and st["link_ok"] is True

        client = TestClient(app_module.app)

        # GET /params returns all 14 sorted ArduPlane params
        res_params = client.get("/params")
        assert res_params.status_code == 200
        param_list = res_params.json()["params"]
        assert len(param_list) == 14
        assert [p["name"] for p in param_list] == sorted(p["name"] for p in param_list)
        param_map = {p["name"]: p["value"] for p in param_list}
        assert param_map["RTL_ALTITUDE"] == pytest.approx(80.0, abs=0.01)
        assert param_map["BATT_LOW_VOLT"] == pytest.approx(21.6, abs=0.01)

        # POST /params updates RTL_ALTITUDE and persists on mock simulator
        res_set = client.post("/params", json={"name": "RTL_ALTITUDE", "value": 115.0})
        assert res_set.status_code == 200
        assert res_set.json()["param"]["name"] == "RTL_ALTITUDE"
        assert res_set.json()["param"]["value"] == pytest.approx(115.0, abs=0.01)
        assert sim.params["RTL_ALTITUDE"] == pytest.approx(115.0, abs=0.01)

        res_params_after = client.get("/params")
        after_map = {p["name"]: p["value"] for p in res_params_after.json()["params"]}
        assert after_map["RTL_ALTITUDE"] == pytest.approx(115.0, abs=0.01)

        # POST /fence uploads polygon (4 vertices) + 1 exclusion circle
        fence_payload = {
            "polygon": [
                {"lat_deg": 39.780, "lon_deg": 32.798},
                {"lat_deg": 39.786, "lon_deg": 32.798},
                {"lat_deg": 39.786, "lon_deg": 32.806},
                {"lat_deg": 39.780, "lon_deg": 32.806},
            ],
            "exclusions": [
                {"lat_deg": 39.783, "lon_deg": 32.802, "radius_m": 120.0},
            ],
        }
        res_fence = client.post("/fence", json=fence_payload)
        assert res_fence.status_code == 200
        assert res_fence.json() == {"ok": True, "count": 5}
        assert len(sim.fence) == 5
        assert [it["command"] for it in sim.fence[:4]] == [
            mavutil.mavlink.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION
        ] * 4
        assert sim.fence[0]["param1"] == pytest.approx(4.0)
        assert sim.fence[4]["command"] == mavutil.mavlink.MAV_CMD_NAV_FENCE_CIRCLE_EXCLUSION
        assert sim.fence[4]["param1"] == pytest.approx(120.0)

        # Wait for STATUSTEXT "SEMAHAN: Geofence yuklendi"
        deadline = time.monotonic() + 1.5
        msgs = []
        while time.monotonic() < deadline:
            msgs = client.get("/status-messages").json()["messages"]
            if any("Geofence yuklendi" in m["text"] for m in msgs):
                break
            time.sleep(0.05)
        assert any("Geofence yuklendi" in m["text"] for m in msgs)
    finally:
        stop_flag.set()
        app_module._set_team_pin(old_pin)
        app_module.bridge.request_connect(old_conn, 57600)
        t.join(timeout=2.0)


def test_params_and_fence_unit_edge_cases():
    class EmptyConn:
        target_system = 1
        target_component = 1

        class _Mav:
            def param_set_send(self, *args):
                pass

            def mission_count_send(self, *args):
                pass

        mav = _Mav()

        def recv_match(self, type=None, blocking=True, timeout=1.0):
            return None

    conn = EmptyConn()
    with pytest.raises(RuntimeError, match="zaman aşımı"):
        params.set_param(conn, "RTL_ALTITUDE", 95.0, timeout_s=0.1)

    with pytest.raises(RuntimeError, match="ASCII"):
        params.set_param(conn, "İRTİFA", 95.0, timeout_s=0.1)

    with pytest.raises(RuntimeError, match="zaman aşımı"):
        mission.upload_fence(conn, [{"lat_deg": 39.78, "lon_deg": 32.80}], [], timeout_s=0.1)


def test_competition_demo_rivals_and_events():
    old_pin = app_module._get_team_pin()
    app_module._set_team_pin("")
    app_module.competition.set_demo_rivals(False)
    app_module.competition.configure(server_url="", team_number=1, enabled=False)
    client = TestClient(app_module.app)
    try:
        # Initially off
        st = client.get("/competition/status").json()
        assert st["demo_rivals_enabled"] is False
        assert st["rival_count"] == 0

        # Configure
        cfg = client.post(
            "/competition/config",
            json={"server_url": "http://127.0.0.1:9", "team_number": 7, "enabled": True},
        )
        assert cfg.status_code == 200
        assert cfg.json()["team_number"] == 7
        assert cfg.json()["enabled"] is True

        # Network error captured cleanly by the sender
        sent_ok = app_module.competition.send_telemetry({"lat_deg": 39.7825, "lon_deg": 32.8012, "alt_m": 95.0})
        assert sent_ok is False
        assert app_module.competition.get_status()["last_error"] is not None

        # Enable demo rivals -> /ws includes 3 moving Ankara Gölbaşı rivals
        dr = client.post("/competition/demo-rivals", json={"enabled": True})
        assert dr.status_code == 200
        assert dr.json()["rival_count"] == 3

        with client.websocket_connect("/ws") as ws:
            frame = ws.receive_json()
            assert "rivals" in frame
            rivals = frame["rivals"]
            assert len(rivals) == 3
            assert {r["team_id"] for r in rivals} == {12, 27, 44}
            for r in rivals:
                assert 39.7 < r["lat_deg"] < 39.85
                assert 32.7 < r["lon_deg"] < 32.9
                for key in ("alt_m", "hdg_deg", "speed_mps", "time_diff_ms"):
                    assert key in r

        # Lock event & QR event
        lk = client.post(
            "/competition/lock-event",
            json={"target_team_id": 27, "duration_s": 4.35, "autonomous": True},
        )
        assert lk.status_code == 200
        assert lk.json()["event"]["target_team_id"] == 27
        assert lk.json()["event"]["duration_s"] == pytest.approx(4.35)

        qr = client.post("/competition/qr-event", json={"text": "TEKNOFEST-2026-HEDEF"})
        assert qr.status_code == 200
        assert qr.json()["event"]["text"] == "TEKNOFEST-2026-HEDEF"

        final_st = client.get("/competition/status").json()
        assert any(e["target_team_id"] == 27 for e in final_st["lock_events"])
        assert any(e["text"] == "TEKNOFEST-2026-HEDEF" for e in final_st["qr_events"])

        # Turn off demo rivals
        client.post("/competition/demo-rivals", json={"enabled": False})
        with client.websocket_connect("/ws") as ws:
            frame = ws.receive_json()
            assert frame["rivals"] == []
    finally:
        app_module._set_team_pin(old_pin)
        app_module.competition.set_demo_rivals(False)
        app_module.competition.configure(server_url="", team_number=1, enabled=False)


class _AckConn:
    """Sıradaki COMMAND_ACK'leri döndüren ve PX4 mod çağrısını kaydeden sahte bağlantı."""

    target_system = 1
    target_component = 1

    def __init__(self, acks, modes=None):
        self.acks = list(acks)
        self.modes = modes or {}
        self.px4_calls = []
        self.mav = SimpleNamespace(command_long_send=lambda *args: None)

    def recv_match(self, **_kwargs):
        return self.acks.pop(0) if self.acks else None

    def mode_mapping(self):
        return self.modes

    def set_mode_px4(self, *args):
        self.px4_calls.append(args)


def _ack(command, result=mavutil.mavlink.MAV_RESULT_ACCEPTED):
    return SimpleNamespace(command=command, result=result)


def test_late_mode_ack_is_not_taken_as_arm_success():
    mode_ack = _ack(mavutil.mavlink.MAV_CMD_DO_SET_MODE)
    arm_denied = _ack(mavutil.mavlink.MAV_CMD_COMPONENT_ARM_DISARM, mavutil.mavlink.MAV_RESULT_DENIED)
    with pytest.raises(RuntimeError, match="Reddedildi"):
        commands.set_arm(_AckConn([mode_ack, arm_denied]), True)
    with pytest.raises(RuntimeError, match="alınamadı"):
        commands.set_servo(_AckConn([mode_ack]), 9, 1900)


def test_px4_mode_tuple_is_unpacked():
    conn = _AckConn([_ack(mavutil.mavlink.MAV_CMD_DO_SET_MODE)], dict(mavutil.px4_map))
    commands.set_mode(conn, "RTL")
    assert conn.px4_calls == [mavutil.px4_map["RTL"]]


def test_unknown_mission_command_is_rejected():
    msg = SimpleNamespace(
        get_type=lambda: "MISSION_ITEM_INT", seq=3, command=mavutil.mavlink.MAV_CMD_DO_CHANGE_SPEED,
        x=0, y=0, z=0.0, param1=0.0, param2=20.0, param3=0.0, param4=0.0,
    )
    with pytest.raises(RuntimeError, match="MAV_CMD 178"):
        mission._parse_mission_item(msg)


def test_timed_out_job_never_runs_and_companion_heartbeat_is_ignored(monkeypatch):
    def heartbeat(mav_type, autopilot, comp):
        return SimpleNamespace(
            get_type=lambda: "HEARTBEAT", type=mav_type, autopilot=autopilot, base_mode=0, custom_mode=10,
            get_srcSystem=lambda: 1, get_srcComponent=lambda: comp,
        )

    started, release = threading.Event(), threading.Event()
    inbox = [
        heartbeat(mavutil.mavlink.MAV_TYPE_FIXED_WING, mavutil.mavlink.MAV_AUTOPILOT_ARDUPILOTMEGA, 1),
        heartbeat(mavutil.mavlink.MAV_TYPE_GIMBAL, mavutil.mavlink.MAV_AUTOPILOT_INVALID, 154),
    ]

    def recv_match(**_kwargs):
        if inbox:
            return inbox.pop(0)
        time.sleep(0.01)
        return None

    conn = SimpleNamespace(
        target_system=0, target_component=0, recv_match=recv_match, close=lambda: None,
        mode_mapping=lambda: {"AUTO": 10},
        mav=SimpleNamespace(heartbeat_send=lambda *a: None, request_data_stream_send=lambda *a: None),
    )
    bridge = app_module.MavlinkBridge("fake")
    monkeypatch.setattr(bridge, "_open_connection", lambda *a, **k: conn)
    ran = []
    bridge.start()
    try:
        deadline = time.monotonic() + 3.0
        while (inbox or not bridge.get_connection_status()["link_ok"]) and time.monotonic() < deadline:
            time.sleep(0.01)

        def slow(_conn, _meta):
            started.set()
            release.wait(3.0)

        blocker = threading.Thread(target=lambda: bridge.enqueue(slow, 5.0))
        blocker.start()
        assert started.wait(2.0)
        with pytest.raises(TimeoutError):
            bridge.enqueue(lambda *_: ran.append("late"), 0.05)
        release.set()
        blocker.join(3.0)
        assert bridge.enqueue(lambda *_: "ok", 3.0) == "ok"
        assert ran == []
        assert conn.target_component == 1
    finally:
        release.set()
        bridge.stop()


def test_competition_telemetry_reaches_the_server_only_with_a_live_position(monkeypatch):
    received: list[tuple[str, dict]] = []

    class _Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            received.append((self.path, json.loads(body)))
            self.send_response(200)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), _Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    snap = {"link_ok": False, "lat_deg": 39.7825, "lon_deg": 32.8012, "alt_m": 95.0}
    monkeypatch.setattr(app_module.bridge, "get_snapshot", lambda: dict(snap))
    app_module.competition.configure(
        server_url=f"http://127.0.0.1:{server.server_port}", team_number=7, enabled=True
    )
    try:
        assert asyncio.run(app_module.send_competition_telemetry_once()) is False
        snap.update(link_ok=True, lat_deg=0.0, lon_deg=0.0)
        assert asyncio.run(app_module.send_competition_telemetry_once()) is False
        assert received == []

        snap.update(lat_deg=39.7825, lon_deg=32.8012)
        assert asyncio.run(app_module.send_competition_telemetry_once()) is True
        path, payload = received[0]
        assert path == "/api/telemetri_gonder"
        assert payload["takim_numarasi"] == 7
        assert payload["iha_enlem"] == 39.7825
    finally:
        app_module.competition.configure(server_url="", team_number=1, enabled=False)
        server.shutdown()
        server.server_close()


def test_competition_address_without_scheme_gets_http():
    from competition import CompetitionManager

    manager = CompetitionManager()
    assert manager.configure(server_url=" 10.0.0.10:8080 ")["server_url"] == "http://10.0.0.10:8080"
    assert manager.configure(server_url="https://yarisma.local")["server_url"] == "https://yarisma.local"
    assert manager.configure(server_url="")["server_url"] == ""
