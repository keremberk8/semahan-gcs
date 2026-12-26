"""SEMAHAN Yer Kontrol İstasyonu — FastAPI + pymavlink Backend."""

from __future__ import annotations

import asyncio
import collections
import json
import os
import queue
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Literal

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from pymavlink import mavutil

try:
    from serial.tools import list_ports
except ImportError:
    list_ports = None

import commands
import mission
import telemetry

DEFAULT_CONN = os.environ.get("MAVLINK_CONN", "udpin:0.0.0.0:14550")
DEFAULT_BAUD = int(os.environ.get("MAVLINK_BAUD", "57600"))
HEARTBEAT_TIMEOUT_S = 3.0
RECORDINGS_DIR = Path(__file__).parent / "recordings"
RECORD_INTERVAL_S = 0.2

TELEMETRY_TYPES = [
    "HEARTBEAT",
    "GLOBAL_POSITION_INT",
    "ATTITUDE",
    "VFR_HUD",
    "SYS_STATUS",
    "GPS_RAW_INT",
    "RADIO_STATUS",
    "MISSION_CURRENT",
    "NAV_CONTROLLER_OUTPUT",
    "WIND",
    "STATUSTEXT",
]

WaypointType = Literal[
    "WAYPOINT",
    "TAKEOFF",
    "LOITER_UNLIM",
    "LOITER_TURNS",
    "LAND",
    "RTL",
    "DO_SET_SERVO",
]


class Waypoint(BaseModel):
    type: WaypointType = "WAYPOINT"
    lat_deg: float = 0.0
    lon_deg: float = 0.0
    alt_m: float = 0.0
    hold_s: float | None = None
    radius_m: float | None = None
    pitch_deg: float | None = None
    turns: float | None = None
    servo_channel: int | None = None
    pwm: int | None = None
    param1: float | None = None
    param2: float | None = None
    param3: float | None = None
    param4: float | None = None


class MissionRequest(BaseModel):
    waypoints: list[Waypoint] = Field(min_length=1)


class ConnectionRequest(BaseModel):
    connection_str: str = Field(min_length=3)
    baud: int = Field(default=57600, ge=1200, le=4000000)


class ArmRequest(BaseModel):
    arm: bool
    force: bool = False


class ModeRequest(BaseModel):
    mode: str = Field(min_length=1, max_length=32)


class ServoRequest(BaseModel):
    channel: int = Field(ge=1, le=16)
    pwm: int = Field(ge=500, le=2500)


class GuidedGotoRequest(BaseModel):
    lat_deg: float = Field(ge=-90.0, le=90.0)
    lon_deg: float = Field(ge=-180.0, le=180.0)
    alt_m: float = Field(ge=0.0, le=5000.0)


class BridgeJob:
    def __init__(self, fn: Callable[[Any, dict], Any]):
        self.fn = fn
        self.done = threading.Event()
        self.result: Any = None
        self.error: str | None = None


class MavlinkBridge:
    """Tek reader thread üzerinde çalışan dinamik MAVLink köprüsü."""

    def __init__(self, connection_str: str = DEFAULT_CONN, baud: int = DEFAULT_BAUD):
        self._lock = threading.Lock()
        self._connection_str = connection_str
        self._baud = baud
        self._stop_event = threading.Event()
        self._control_queue: queue.Queue[tuple[str, str, int]] = queue.Queue()
        self._job_queue: queue.Queue[BridgeJob] = queue.Queue()
        self._thread: threading.Thread | None = None

        self._latest: dict | None = None
        self._last_heartbeat_mono: float | None = None
        self._stream_requested = False
        self._socket_open = False
        self._last_error: str | None = None
        self._status_messages: collections.deque[dict] = collections.deque(maxlen=50)
        self._next_msg_id = 1

        self._system_id: int | None = None
        self._component_id: int | None = None
        self._autopilot: str = "Unknown"
        self._vehicle_type: str = "Diğer"
        self._available_modes: list[str] = []

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run, name="mavlink-reader", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=2.0)

    def request_connect(self, connection_str: str, baud: int = 57600) -> None:
        self._control_queue.put(("connect", connection_str.strip(), int(baud)))

    def request_disconnect(self) -> None:
        self._control_queue.put(("disconnect", "", 0))

    def enqueue(self, fn: Callable[[Any, dict], Any], timeout_s: float = 12.0) -> Any:
        job = BridgeJob(fn)
        self._job_queue.put(job)
        if not job.done.wait(timeout_s):
            raise TimeoutError("Komut zaman aşımına uğradı — araç bağlı mı?")
        if job.error is not None:
            raise RuntimeError(job.error)
        return job.result

    def get_status_messages(self, limit: int = 50) -> list[dict]:
        with self._lock:
            items = list(self._status_messages)
        return items[-limit:]

    def get_connection_status(self) -> dict:
        with self._lock:
            hb_age = (
                round(time.monotonic() - self._last_heartbeat_mono, 2)
                if self._last_heartbeat_mono is not None
                else None
            )
            link_ok = hb_age is not None and hb_age < HEARTBEAT_TIMEOUT_S
            return {
                "connected": self._socket_open,
                "link_ok": link_ok,
                "heartbeat_age_s": hb_age,
                "connection_str": self._connection_str,
                "baud": self._baud,
                "system_id": self._system_id,
                "component_id": self._component_id,
                "autopilot": self._autopilot,
                "vehicle_type": self._vehicle_type,
                "available_modes": list(self._available_modes),
                "last_error": self._last_error,
            }

    def get_snapshot(self) -> dict:
        with self._lock:
            base = dict(self._latest) if self._latest is not None else {
                "schema": 2,
                "time_s": 0.0,
                "alt_m": 0.0,
            }
            hb_age = (
                round(time.monotonic() - self._last_heartbeat_mono, 2)
                if self._last_heartbeat_mono is not None
                else None
            )
            link_ok = hb_age is not None and hb_age < HEARTBEAT_TIMEOUT_S
            base["link_ok"] = link_ok
            base["heartbeat_age_s"] = hb_age
            base["connection_str"] = self._connection_str
            base["socket_open"] = self._socket_open
            base["last_error"] = self._last_error
            base["recent_messages"] = list(self._status_messages)[-15:]
            return base

    def _open_connection(self, conn_str: str, baud: int):
        kwargs: dict[str, Any] = {
            "source_system": 255,
            "source_component": 190,
            "autoreconnect": True,
        }
        if conn_str.startswith(("/", "COM", "com")) or not (":" in conn_str):
            kwargs["baud"] = baud
        return mavutil.mavlink_connection(conn_str, **kwargs)

    def _drain_pending_jobs(self, reason: str) -> None:
        while True:
            try:
                job = self._job_queue.get_nowait()
            except queue.Empty:
                break
            job.error = reason
            job.done.set()

    def _reset_vehicle_state(self, clear_error: bool = False) -> None:
        with self._lock:
            self._last_heartbeat_mono = None
            self._stream_requested = False
            self._system_id = None
            self._component_id = None
            self._autopilot = "Unknown"
            self._vehicle_type = "Diğer"
            self._available_modes = []
            if clear_error:
                self._last_error = None

    def _run(self) -> None:
        conn = None
        state: dict = {}
        last_gcs_hb = 0.0
        target_conn_str = self._connection_str
        target_baud = self._baud
        should_connect = bool(target_conn_str)
        next_open_attempt = 0.0

        while not self._stop_event.is_set():
            # 1) Kontrol komutlarını (bağlan / kes) işle
            try:
                action, new_conn, new_baud = self._control_queue.get_nowait()
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:
                        pass
                    conn = None
                with self._lock:
                    self._socket_open = False
                self._drain_pending_jobs("Bağlantı yeniden yapılandırıldı.")
                self._reset_vehicle_state(clear_error=True)
                state = {}
                with self._lock:
                    self._latest = None

                if action == "disconnect":
                    should_connect = False
                else:
                    target_conn_str = new_conn
                    target_baud = new_baud
                    should_connect = True
                    next_open_attempt = 0.0
                    with self._lock:
                        self._connection_str = new_conn
                        self._baud = new_baud
            except queue.Empty:
                pass

            # 2) Soket/Seri port kapalıysa açmayı dene
            if should_connect and conn is None and time.monotonic() >= next_open_attempt:
                try:
                    conn = self._open_connection(target_conn_str, target_baud)
                    with self._lock:
                        self._socket_open = True
                        self._last_error = None
                except Exception as exc:
                    with self._lock:
                        self._socket_open = False
                        self._last_error = f"Bağlantı açılamadı: {exc}"
                    next_open_attempt = time.monotonic() + 2.0

            if conn is None:
                self._drain_pending_jobs("Araç bağlı değil.")
                time.sleep(0.1)
                continue

            # 3) Bekleyen kullanıcı komutlarını (mission / arm / mode / servo) işle
            try:
                job = self._job_queue.get_nowait()
            except queue.Empty:
                pass
            else:
                if self._last_heartbeat_mono is None:
                    job.error = "Araçtan henüz HEARTBEAT alınmadı."
                else:
                    meta = {
                        "autopilot": self._autopilot,
                        "vehicle_type": self._vehicle_type,
                    }
                    try:
                        job.result = job.fn(conn, meta)
                    except Exception as exc:
                        job.error = str(exc)
                job.done.set()

            # 4) 1 Hz GCS heartbeat gönder
            now = time.monotonic()
            if now - last_gcs_hb >= 1.0:
                try:
                    conn.mav.heartbeat_send(
                        mavutil.mavlink.MAV_TYPE_GCS,
                        mavutil.mavlink.MAV_AUTOPILOT_INVALID,
                        0,
                        0,
                        mavutil.mavlink.MAV_STATE_ACTIVE,
                    )
                except Exception:
                    pass
                last_gcs_hb = now

            # 5) MAVLink mesajlarını zaman aşımlı oku (asla sonsuz bloklanmaz)
            try:
                msg = conn.recv_match(type=TELEMETRY_TYPES, blocking=True, timeout=0.25)
            except Exception as exc:
                with self._lock:
                    self._last_error = f"Okuma hatası: {exc}"
                    self._socket_open = False
                try:
                    conn.close()
                except Exception:
                    pass
                conn = None
                self._reset_vehicle_state()
                next_open_attempt = time.monotonic() + 2.0
                continue

            if msg is None:
                continue

            kind = msg.get_type()
            if kind == "HEARTBEAT":
                # GCS veya gimbal gibi yardımcı heartbeat'leri atla
                if msg.type == mavutil.mavlink.MAV_TYPE_GCS:
                    continue
                src_sys = msg.get_srcSystem()
                src_comp = msg.get_srcComponent()
                conn.target_system = src_sys
                conn.target_component = src_comp

                updates = telemetry.normalize(msg)
                modes: list[str] = []
                try:
                    mapping = conn.mode_mapping() or {}
                    modes = sorted(mapping.keys())
                except Exception:
                    modes = []

                with self._lock:
                    self._last_heartbeat_mono = time.monotonic()
                    self._system_id = src_sys
                    self._component_id = src_comp
                    self._autopilot = updates.get("autopilot", self._autopilot)
                    self._vehicle_type = updates.get("vehicle_type", self._vehicle_type)
                    if modes:
                        self._available_modes = modes

                if not self._stream_requested:
                    try:
                        conn.mav.request_data_stream_send(
                            src_sys,
                            src_comp,
                            mavutil.mavlink.MAV_DATA_STREAM_ALL,
                            5,
                            1,
                        )
                        self._stream_requested = True
                    except Exception:
                        pass

                state = {**state, **updates}
                with self._lock:
                    self._latest = state
                continue

            if kind == "STATUSTEXT":
                ts = float(state.get("time_s", 0.0))
                with self._lock:
                    entry = telemetry.normalize_statustext(msg, self._next_msg_id, ts)
                    self._next_msg_id += 1
                    if entry["text"]:
                        self._status_messages.append(entry)
                continue

            updates = telemetry.normalize(msg)
            if updates:
                state = {**state, **updates}
                with self._lock:
                    self._latest = state

        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
        with self._lock:
            self._socket_open = False


bridge = MavlinkBridge(DEFAULT_CONN, DEFAULT_BAUD)


async def recorder() -> None:
    """Sadece canlı araç verisi akarken her farklı kareyi JSONL olarak kaydeder."""
    RECORDINGS_DIR.mkdir(exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    path = RECORDINGS_DIR / f"{stamp}-{os.getpid()}.jsonl"
    print(f"[recorder] hazır: {path}")

    previous_time_s: float | None = None
    frames = 0
    handle = None
    try:
        while True:
            snap = bridge.get_snapshot()
            time_s = snap.get("time_s")
            if snap.get("link_ok") and isinstance(time_s, (int, float)) and time_s != previous_time_s:
                if handle is None:
                    handle = path.open("w", encoding="utf-8")
                    print("[recorder] telemetri akışı başladı, kayıt alınıyor")
                record = {
                    k: v
                    for k, v in snap.items()
                    if k not in ("recent_messages", "socket_open", "last_error")
                }
                handle.write(json.dumps(record, ensure_ascii=False) + "\n")
                handle.flush()
                previous_time_s = time_s
                frames += 1
                if frames % 250 == 0:
                    print(f"[recorder] {frames} kare kaydedildi")
            await asyncio.sleep(RECORD_INTERVAL_S)
    finally:
        if handle is not None:
            handle.close()


@asynccontextmanager
async def lifespan(app: FastAPI):
    bridge.start()
    task = asyncio.create_task(recorder())
    yield
    task.cancel()
    bridge.stop()


def _parse_cors_origins() -> list[str]:
    env_val = os.environ.get("CORS_ORIGINS", "").strip()
    if env_val:
        return [origin.strip() for origin in env_val.split(",") if origin.strip()]
    return [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:3001",
        "http://127.0.0.1:3001",
    ]


app = FastAPI(title="SEMAHAN YKS API", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_parse_cors_origins(),
    allow_origin_regex=r"^(https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?|capacitor://localhost)$",
    allow_methods=["*"],
    allow_headers=["*"],
)


async def _run_job(fn: Callable[[Any, dict], Any], timeout_s: float = 12.0) -> Any:
    try:
        return await asyncio.to_thread(bridge.enqueue, fn, timeout_s)
    except TimeoutError as exc:
        raise HTTPException(504, str(exc))
    except RuntimeError as exc:
        raise HTTPException(502, str(exc))


@app.get("/health")
async def health() -> dict:
    return {"ok": True, "service": "semahan-yks-backend", "version": "2.0.0"}


@app.get("/connection/ports")
async def get_serial_ports() -> dict:
    if list_ports is None:
        return {"ports": []}
    ports = [
        {
            "device": p.device,
            "description": p.description or p.device,
            "hwid": p.hwid or "",
        }
        for p in list_ports.comports()
    ]
    return {"ports": ports}


@app.get("/connection/status")
async def connection_status() -> dict:
    return bridge.get_connection_status()


@app.post("/connection/connect")
async def connect(req: ConnectionRequest) -> dict:
    bridge.request_connect(req.connection_str, req.baud)
    await asyncio.sleep(0.15)
    return {"ok": True, **bridge.get_connection_status()}


@app.post("/connection/disconnect")
async def disconnect() -> dict:
    bridge.request_disconnect()
    await asyncio.sleep(0.1)
    return {"ok": True, **bridge.get_connection_status()}


@app.get("/status-messages")
async def status_messages(limit: int = 50) -> dict:
    bounded = max(1, min(200, limit))
    return {"messages": bridge.get_status_messages(bounded)}


@app.websocket("/ws")
async def telemetry_stream(ws: WebSocket) -> None:
    await ws.accept()
    try:
        while True:
            await ws.send_json(bridge.get_snapshot())
            await asyncio.sleep(0.2)
    except WebSocketDisconnect:
        pass


@app.post("/mission")
async def upload_mission(req: MissionRequest) -> dict:
    waypoints = [wp.model_dump(exclude_none=True) for wp in req.waypoints]
    count = await _run_job(
        lambda conn, meta: mission.upload(conn, waypoints, autopilot=meta["autopilot"]),
        timeout_s=15.0,
    )
    return {"ok": True, "count": count}


@app.get("/mission")
async def download_mission() -> dict:
    items = await _run_job(
        lambda conn, meta: mission.download(conn, autopilot=meta["autopilot"]),
        timeout_s=15.0,
    )
    return {"ok": True, "waypoints": items}


@app.delete("/mission")
async def clear_mission() -> dict:
    await _run_job(lambda conn, meta: mission.clear(conn), timeout_s=10.0)
    return {"ok": True, "message": "Araçtaki görev temizlendi."}


@app.post("/command/arm")
async def command_arm(req: ArmRequest) -> dict:
    return await _run_job(
        lambda conn, meta: commands.set_arm(conn, req.arm, force=req.force)
    )


@app.post("/command/mode")
async def command_mode(req: ModeRequest) -> dict:
    return await _run_job(lambda conn, meta: commands.set_mode(conn, req.mode))


@app.post("/command/rtl")
async def command_rtl() -> dict:
    return await _run_job(lambda conn, meta: commands.trigger_rtl(conn))


@app.post("/command/servo")
async def command_servo(req: ServoRequest) -> dict:
    return await _run_job(
        lambda conn, meta: commands.set_servo(conn, req.channel, req.pwm)
    )


@app.post("/command/guided-goto")
async def command_guided_goto(req: GuidedGotoRequest) -> dict:
    return await _run_job(
        lambda conn, meta: commands.guided_goto(conn, req.lat_deg, req.lon_deg, req.alt_m)
    )
