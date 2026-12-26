"""SEMAHAN Yer Kontrol İstasyonu — FastAPI + pymavlink Backend."""

from __future__ import annotations

import asyncio
import collections
import hmac
import json
import os
import queue
import re
import sys
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Literal

os.environ.setdefault("MAVLINK20", "1")
for _stream in (sys.stdout, sys.stderr):
    if _stream is not None and hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

from fastapi import Depends, FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from pymavlink import mavutil

try:
    from serial.tools import list_ports
except ImportError:
    list_ports = None

import commands
import mission
import params
import telemetry
from competition import CompetitionManager

DEFAULT_CONN = os.environ.get("MAVLINK_CONN", "udpin:0.0.0.0:14550")
DEFAULT_BAUD = int(os.environ.get("MAVLINK_BAUD", "57600"))
HEARTBEAT_TIMEOUT_S = 3.0
RECORD_INTERVAL_S = 0.2
COMPETITION_SEND_INTERVAL_S = 1.0
_RECORDING_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+\.jsonl$")


def _resolve_recordings_dir() -> Path:
    env_dir = os.environ.get("SEMAHAN_RECORDINGS_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    if getattr(sys, "frozen", False):
        return Path.home() / ".semahan-gcs" / "recordings"
    return Path(__file__).parent / "recordings"


RECORDINGS_DIR = _resolve_recordings_dir()

_pin_lock = threading.Lock()
_team_pin: str = os.environ.get("TEAM_PIN", "").strip()


def _get_team_pin() -> str:
    with _pin_lock:
        return _team_pin


def _set_team_pin(new_pin: str) -> None:
    global _team_pin
    with _pin_lock:
        _team_pin = new_pin.strip()


def require_pin(x_team_pin: str | None = Header(default=None)) -> None:
    current = _get_team_pin()
    if not current:
        return
    provided = x_team_pin or ""
    if not provided or not hmac.compare_digest(provided.encode("utf-8"), current.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Geçersiz veya eksik Takım PIN'i.")


def _resolve_recording_path(name: str) -> Path:
    if not _RECORDING_NAME_RE.fullmatch(name):
        raise HTTPException(status_code=400, detail="Geçersiz kayıt dosya adı.")
    base_dir = RECORDINGS_DIR.resolve()
    target = (base_dir / name).resolve()
    if not target.is_relative_to(base_dir) or target.parent != base_dir:
        raise HTTPException(status_code=400, detail="Geçersiz kayıt dosya yolu.")
    return target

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


class PinUpdateRequest(BaseModel):
    current_pin: str = ""
    new_pin: str = ""


class FenceVertex(BaseModel):
    lat_deg: float = Field(ge=-90.0, le=90.0)
    lon_deg: float = Field(ge=-180.0, le=180.0)


class FenceExclusion(BaseModel):
    lat_deg: float = Field(ge=-90.0, le=90.0)
    lon_deg: float = Field(ge=-180.0, le=180.0)
    radius_m: float = Field(gt=0.0, le=50000.0)


class FenceRequest(BaseModel):
    polygon: list[FenceVertex] = Field(default_factory=list)
    exclusions: list[FenceExclusion] = Field(default_factory=list)


class ParamSetRequest(BaseModel):
    name: str = Field(min_length=1, max_length=16)
    value: float
    param_type: int | None = None


class CompetitionConfigRequest(BaseModel):
    server_url: str = ""
    team_number: int = Field(default=1, ge=1, le=9999)
    enabled: bool = False


class DemoRivalsRequest(BaseModel):
    enabled: bool


class LockEventRequest(BaseModel):
    target_team_id: int = Field(ge=0, le=99999)
    duration_s: float = Field(ge=0.0, le=3600.0)
    autonomous: bool = True


class QrEventRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)


class BridgeJob:
    def __init__(self, fn: Callable[[Any, dict], Any]):
        self.fn = fn
        self.done = threading.Event()
        self.result: Any = None
        self.error: str | None = None
        self.cancelled = False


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
            # Kullanıcıya hata döndükten sonra kuyruktaki komut (ör. ARM) gecikmeli çalışmasın
            job.cancelled = True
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
        base["rivals"] = competition.get_rivals()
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
                if job.cancelled:
                    job.error = "Komut zaman aşımı nedeniyle iptal edildi."
                elif self._last_heartbeat_mono is None:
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
                # GCS veya gimbal/companion gibi otopilot olmayan heartbeat'leri atla
                if (
                    msg.type == mavutil.mavlink.MAV_TYPE_GCS
                    or msg.autopilot == mavutil.mavlink.MAV_AUTOPILOT_INVALID
                ):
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
competition = CompetitionManager()


async def recorder() -> None:
    """Sadece canlı araç verisi akarken her farklı kareyi JSONL olarak kaydeder."""
    RECORDINGS_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    path = RECORDINGS_DIR / f"{stamp}-{os.getpid()}.jsonl"
    print(f"[recorder] hazir: {path}")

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
                    print("[recorder] telemetri akisi basladi, kayit aliniyor")
                record = {
                    k: v
                    for k, v in snap.items()
                    if k not in ("recent_messages", "socket_open", "last_error", "rivals")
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


async def send_competition_telemetry_once() -> bool:
    """Canlı ve konumu belli bir araç varsa yarışma sunucusuna tek paket yollar."""
    snap = bridge.get_snapshot()
    # Bağlantı koptuysa veya GPS yoksa eski / 0,0 konumu gerçekmiş gibi gönderme
    if not snap.get("link_ok") or not (snap.get("lat_deg") or snap.get("lon_deg")):
        return False
    return await asyncio.to_thread(competition.send_telemetry, snap)


async def competition_sender() -> None:
    while True:
        await send_competition_telemetry_once()
        await asyncio.sleep(COMPETITION_SEND_INTERVAL_S)


@asynccontextmanager
async def lifespan(app: FastAPI):
    bridge.start()
    task = asyncio.create_task(recorder())
    sender = asyncio.create_task(competition_sender())
    yield
    task.cancel()
    sender.cancel()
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


app = FastAPI(title="SEMAHAN GCS API", version="2.0.0", lifespan=lifespan)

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
    return {"ok": True, "service": "semahan-gcs-backend", "version": "2.0.0"}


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


@app.get("/security/status")
async def security_status() -> dict:
    return {"pin_enabled": bool(_get_team_pin())}


@app.post("/security/pin")
async def update_security_pin(req: PinUpdateRequest) -> dict:
    current = _get_team_pin()
    if current:
        if not req.current_pin or not hmac.compare_digest(
            req.current_pin.encode("utf-8"), current.encode("utf-8")
        ):
            raise HTTPException(status_code=401, detail="Geçersiz veya eksik Takım PIN'i.")
    _set_team_pin(req.new_pin)
    return {"ok": True, "pin_enabled": bool(_get_team_pin())}


@app.post("/connection/connect", dependencies=[Depends(require_pin)])
async def connect(req: ConnectionRequest) -> dict:
    bridge.request_connect(req.connection_str, req.baud)
    await asyncio.sleep(0.15)
    return {"ok": True, **bridge.get_connection_status()}


@app.post("/connection/disconnect", dependencies=[Depends(require_pin)])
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


@app.post("/mission", dependencies=[Depends(require_pin)])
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


@app.delete("/mission", dependencies=[Depends(require_pin)])
async def clear_mission() -> dict:
    await _run_job(lambda conn, meta: mission.clear(conn), timeout_s=10.0)
    return {"ok": True, "message": "Araçtaki görev temizlendi."}


@app.post("/fence", dependencies=[Depends(require_pin)])
async def upload_fence(req: FenceRequest) -> dict:
    polygon = [v.model_dump() for v in req.polygon]
    exclusions = [e.model_dump() for e in req.exclusions]
    count = await _run_job(
        lambda conn, meta: mission.upload_fence(conn, polygon, exclusions),
        timeout_s=15.0,
    )
    return {"ok": True, "count": count}


@app.get("/params")
async def list_params() -> dict:
    items = await _run_job(lambda conn, meta: params.fetch_all(conn), timeout_s=15.0)
    return {"ok": True, "params": items}


@app.post("/params", dependencies=[Depends(require_pin)])
async def update_param(req: ParamSetRequest) -> dict:
    updated = await _run_job(
        lambda conn, meta: params.set_param(conn, req.name, req.value, req.param_type),
        timeout_s=10.0,
    )
    return {"ok": True, "param": updated}


@app.get("/recordings")
async def list_recordings() -> dict:
    if not RECORDINGS_DIR.exists():
        return {"recordings": []}
    entries: list[tuple[float, dict]] = []
    for path in RECORDINGS_DIR.iterdir():
        if not path.is_file() or not _RECORDING_NAME_RE.fullmatch(path.name):
            continue
        stat = path.stat()
        frame_count = 0
        try:
            with path.open("r", encoding="utf-8") as handle:
                for line in handle:
                    if line.strip():
                        frame_count += 1
        except OSError:
            continue
        entries.append((
            stat.st_mtime,
            {
                "name": path.name,
                "size_bytes": stat.st_size,
                "modified_iso": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
                "frame_count": frame_count,
            },
        ))
    entries.sort(key=lambda item: item[0], reverse=True)
    return {"recordings": [item[1] for item in entries]}


@app.get("/recordings/{name}")
async def get_recording(name: str) -> dict:
    path = _resolve_recording_path(name)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Kayıt dosyası bulunamadı.")
    frames: list[dict] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped:
                continue
            try:
                frames.append(json.loads(stripped))
            except json.JSONDecodeError:
                continue
    return {"name": name, "frames": frames}


@app.delete("/recordings/{name}", dependencies=[Depends(require_pin)])
async def delete_recording(name: str) -> dict:
    path = _resolve_recording_path(name)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Kayıt dosyası bulunamadı.")
    path.unlink()
    return {"ok": True, "deleted": name}


@app.get("/competition/status")
async def competition_status() -> dict:
    return competition.get_status()


@app.post("/competition/config", dependencies=[Depends(require_pin)])
async def competition_config(req: CompetitionConfigRequest) -> dict:
    return {
        "ok": True,
        **competition.configure(
            server_url=req.server_url,
            team_number=req.team_number,
            enabled=req.enabled,
        ),
    }


@app.post("/competition/demo-rivals", dependencies=[Depends(require_pin)])
async def competition_demo_rivals(req: DemoRivalsRequest) -> dict:
    return {"ok": True, **competition.set_demo_rivals(req.enabled)}


@app.post("/competition/lock-event", dependencies=[Depends(require_pin)])
async def competition_lock_event(req: LockEventRequest) -> dict:
    event = competition.add_lock_event(req.target_team_id, req.duration_s, req.autonomous)
    return {"ok": True, "event": event}


@app.post("/competition/qr-event", dependencies=[Depends(require_pin)])
async def competition_qr_event(req: QrEventRequest) -> dict:
    event = competition.add_qr_event(req.text)
    return {"ok": True, "event": event}


@app.post("/command/arm", dependencies=[Depends(require_pin)])
async def command_arm(req: ArmRequest) -> dict:
    return await _run_job(
        lambda conn, meta: commands.set_arm(conn, req.arm, force=req.force)
    )


@app.post("/command/mode", dependencies=[Depends(require_pin)])
async def command_mode(req: ModeRequest) -> dict:
    return await _run_job(lambda conn, meta: commands.set_mode(conn, req.mode))


@app.post("/command/rtl", dependencies=[Depends(require_pin)])
async def command_rtl() -> dict:
    return await _run_job(lambda conn, meta: commands.trigger_rtl(conn))


@app.post("/command/servo", dependencies=[Depends(require_pin)])
async def command_servo(req: ServoRequest) -> dict:
    return await _run_job(
        lambda conn, meta: commands.set_servo(conn, req.channel, req.pwm)
    )


@app.post("/command/guided-goto", dependencies=[Depends(require_pin)])
async def command_guided_goto(req: GuidedGotoRequest) -> dict:
    return await _run_job(
        lambda conn, meta: commands.guided_goto(conn, req.lat_deg, req.lon_deg, req.alt_m)
    )
