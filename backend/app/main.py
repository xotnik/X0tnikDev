from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import threading
import tarfile
import time
import uuid
import zipfile
import urllib.error
import urllib.parse
import urllib.request
try:
    import psutil
except ImportError:  # Metrics remain gracefully unavailable until requirements are installed.
    psutil = None
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parents[2]
GAMEHOST_ENV = os.getenv("GAMEHOST_ENV", "local").strip().lower()
GAMEHOST_MODE = os.getenv("GAMEHOST_MODE", "production" if GAMEHOST_ENV == "production" else "local-demo")


def configured_path(env_name: str, default: Path) -> Path:
    raw = os.getenv(env_name, "").strip()
    if not raw:
        return default.resolve()
    path = Path(raw).expanduser()
    return (path if path.is_absolute() else ROOT / path).resolve()


DATA_DIR = configured_path("GAMEHOST_DATA_DIR", ROOT / "data")
DB_PATH = DATA_DIR / "gamehost.sqlite3"
TEMPLATE_DIR = configured_path("GAMEHOST_TEMPLATE_DIR", ROOT / "servers" / "minecraft")
INSTANCES_DIR = configured_path("GAMEHOST_INSTANCES_DIR", ROOT / "servers" / "instances")
BACKUPS_DIR = configured_path("GAMEHOST_BACKUPS_DIR", DATA_DIR / "backups")
allowed_origins = [item.strip() for item in os.getenv(
    "GAMEHOST_ALLOWED_ORIGINS", "http://127.0.0.1:5174,http://localhost:5174"
).split(",") if item.strip()]
allowed_origin_regex = os.getenv("GAMEHOST_ALLOWED_ORIGIN_REGEX", "").strip() or None
if not allowed_origin_regex and GAMEHOST_ENV != "production":
    allowed_origin_regex = r"^https?://(127\.0\.0\.1|localhost):(517[4-9]|52[0-5][0-9])$"

app = FastAPI(title="GameHost Billing & Game Panel", version="3.8.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=allowed_origin_regex,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept"],
    expose_headers=["Content-Disposition"],
)

DB_LOCK = threading.RLock()
PROCESS_LOCK = threading.RLock()
PROCESSES: dict[str, dict] = {}
LOGS: dict[str, list[str]] = {}
NETWORK_METRICS_LOCK = threading.Lock()
NETWORK_METRICS_LAST = {"time": 0.0, "bytes_sent": None, "bytes_recv": None}
DISK_USAGE_CACHE: dict[str, tuple[float, int]] = {}
PERIOD_DAYS = {"day": 1, "week": 7, "month": 30}
PERIOD_LABELS = {"day": "1 день", "week": "1 неделя", "month": "1 месяц"}
SUPPORTED_CORES = {"paper", "purpur", "vanilla", "fabric"}
SUPPORTED_VERSIONS = ["26.4", "26.3", "26.2", "26.1", "1.21.11", "1.21.10", "1.21.9", "1.21.8", "1.21.7", "1.21.6", "1.21.5", "1.21.4", "1.21.1", "1.20.6", "1.20.4", "1.20.1"]

PLAN_FEATURES = {
    "free": {
        "extra_ports": 0,
        "backups": 0,
        "databases": 0,
        "network": "По возможностям узла",
        "ddos_label": "Указана в тарифе",
        "ddos_informational": True,
        "disk_type": "NVMe",
        "memory_type": "DDR4",
        "disk_note": "4 GB NVMe",
    },
}

PLANS = [
    ("free", "Free", 4, 2.0, 4, 0, "Бесплатный сервер для знакомства с GameHost"),
    ("parrot", "Попугай", 1, 1.0, 10, 59, "Старт для небольшого сервера"),
    ("bee", "Пчела", 2, 1.0, 20, 139, "Лобби и небольшой сервер"),
    ("zombie", "Зомби", 3, 1.5, 30, 249, "Для игры с друзьями"),
    ("skeleton", "Скелет", 4, 2.0, 40, 329, "Стабильный сервер с плагинами"),
    ("spider", "Паук", 6, 2.5, 50, 459, "Комфортно для модов"),
    ("creeper", "Крипер", 8, 3.0, 80, 539, "Популярный сбалансированный тариф"),
    ("piglin", "Пиглин", 10, 3.0, 90, 679, "Для активного онлайна"),
    ("golem", "Голем", 12, 3.5, 100, 759, "Для больших миров"),
    ("warden", "Варден", 16, 5.0, 120, 869, "Для тяжёлых сборок"),
    ("blaze", "Ифрит", 20, 6.0, 150, 1129, "Высокая производительность"),
    ("ghast", "Гаст", 24, 7.0, 170, 1489, "Для крупных проектов"),
    ("breeze", "Вихрь", 32, 8.0, 200, 1999, "Максимум ресурсов в каталоге"),
]


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def db() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=20, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db() -> None:
    with DB_LOCK, db() as con:
        con.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, username TEXT NOT NULL,
            salt TEXT NOT NULL, password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0,
            balance INTEGER NOT NULL DEFAULT 0, total_topups INTEGER NOT NULL DEFAULT 0,
            birthdate TEXT, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS plans (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, ram INTEGER NOT NULL, cpu REAL NOT NULL,
            disk INTEGER NOT NULL, price INTEGER NOT NULL, description TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS servers (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), plan_id TEXT NOT NULL REFERENCES plans(id),
            name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', game TEXT NOT NULL DEFAULT 'Minecraft Java', location TEXT NOT NULL DEFAULT 'local',
            port INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'stopped', auto_renew INTEGER NOT NULL DEFAULT 0,
            core TEXT NOT NULL DEFAULT 'paper', minecraft_version TEXT NOT NULL DEFAULT '1.21.4',
            install_status TEXT NOT NULL DEFAULT 'pending', install_error TEXT NOT NULL DEFAULT '',
            expires_at TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS transactions (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
            amount INTEGER NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'completed', created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS invoices (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), number TEXT NOT NULL UNIQUE,
            description TEXT NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS payment_requests (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), amount INTEGER NOT NULL,
            method TEXT NOT NULL DEFAULT 'card', status TEXT NOT NULL DEFAULT 'pending',
            note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, reviewed_at TEXT,
            reviewed_by TEXT REFERENCES users(id)
        );
        CREATE TABLE IF NOT EXISTS tickets (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), subject TEXT NOT NULL,
            department TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'normal', status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ticket_messages (
            id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
            sender TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS backups (
            id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            filename TEXT NOT NULL, size INTEGER NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS server_schedules (
            id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            name TEXT NOT NULL, action TEXT NOT NULL, schedule_type TEXT NOT NULL,
            next_run_at TEXT NOT NULL, time_of_day TEXT, interval_minutes INTEGER,
            enabled INTEGER NOT NULL DEFAULT 1, last_run_at TEXT, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS server_databases (
            id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            name TEXT NOT NULL, filename TEXT NOT NULL, created_at TEXT NOT NULL,
            UNIQUE(server_id, name)
        );
        CREATE TABLE IF NOT EXISTS server_users (
            id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role TEXT NOT NULL DEFAULT 'operator', created_at TEXT NOT NULL,
            UNIQUE(server_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS server_ports (
            id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            port INTEGER NOT NULL UNIQUE, protocol TEXT NOT NULL DEFAULT 'tcp', created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS server_startup (
            server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
            minecraft_version TEXT NOT NULL DEFAULT '1.21.1', server_jar TEXT NOT NULL DEFAULT 'server.jar',
            memory_mb INTEGER NOT NULL DEFAULT 1024, variables_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS server_activity (
            id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            actor TEXT NOT NULL, action TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS promo_uses (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), code TEXT NOT NULL,
            created_at TEXT NOT NULL, UNIQUE(user_id, code)
        );
        CREATE TABLE IF NOT EXISTS promo_codes (
            code TEXT PRIMARY KEY,
            reward_type TEXT NOT NULL CHECK(reward_type IN ('balance','server')),
            reward_amount INTEGER NOT NULL DEFAULT 0,
            reward_plan_id TEXT REFERENCES plans(id),
            reward_days INTEGER NOT NULL DEFAULT 30,
            reward_core TEXT NOT NULL DEFAULT 'paper',
            reward_version TEXT NOT NULL DEFAULT '1.21.4',
            max_uses INTEGER NOT NULL DEFAULT 1,
            uses_count INTEGER NOT NULL DEFAULT 0,
            active INTEGER NOT NULL DEFAULT 1,
            created_by TEXT REFERENCES users(id),
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS promo_redemptions (
            id TEXT PRIMARY KEY,
            code TEXT NOT NULL REFERENCES promo_codes(code),
            user_id TEXT NOT NULL REFERENCES users(id),
            reward_type TEXT NOT NULL,
            reward_value TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            UNIQUE(code, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_servers_user ON servers(user_id);
        CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id);
        CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(user_id);
        """)
        startup_columns = {r[1] for r in con.execute("PRAGMA table_info(server_startup)").fetchall()}
        if "startup_profile" not in startup_columns:
            con.execute("ALTER TABLE server_startup ADD COLUMN startup_profile TEXT NOT NULL DEFAULT 'normal'")
        server_columns = {r[1] for r in con.execute("PRAGMA table_info(servers)").fetchall()}
        if "description" not in server_columns:
            con.execute("ALTER TABLE servers ADD COLUMN description TEXT NOT NULL DEFAULT ''")
        for column, declaration in {
            "core": "TEXT NOT NULL DEFAULT 'paper'",
            "minecraft_version": "TEXT NOT NULL DEFAULT '1.21.4'",
            "install_status": "TEXT NOT NULL DEFAULT 'pending'",
            "install_error": "TEXT NOT NULL DEFAULT ''",
        }.items():
            if column not in server_columns:
                con.execute(f"ALTER TABLE servers ADD COLUMN {column} {declaration}")
        for p in PLANS:
            con.execute("INSERT OR IGNORE INTO plans(id,name,ram,cpu,disk,price,description) VALUES(?,?,?,?,?,?,?)", p)
        admin_email = os.getenv("GAMEHOST_ADMIN_EMAIL", "admin@gamehost.local" if GAMEHOST_ENV != "production" else "").strip().lower()
        admin_password = os.getenv("GAMEHOST_ADMIN_PASSWORD", "admin1234" if GAMEHOST_ENV != "production" else "")
        if GAMEHOST_ENV == "production" and (not admin_email or len(admin_password) < 16):
            raise RuntimeError("Set GAMEHOST_ADMIN_EMAIL and GAMEHOST_ADMIN_PASSWORD (16+ characters) before production startup.")
        admin = con.execute("SELECT id FROM users WHERE email=?", (admin_email,)).fetchone() if admin_email else None
        if not admin and admin_email and admin_password:
            if GAMEHOST_ENV == "production" and len(admin_password) < 16:
                raise RuntimeError("GAMEHOST_ADMIN_PASSWORD must be at least 16 characters in production.")
            salt = secrets.token_hex(16)
            ph = hashlib.pbkdf2_hmac("sha256", admin_password.encode("utf-8"), salt.encode(), 180_000).hex()
            con.execute("INSERT INTO users(id,email,username,salt,password_hash,is_admin,balance,total_topups,created_at) VALUES(?,?,?,?,?,1,2000,2000,?)",
                        (str(uuid.uuid4()), admin_email, "Администратор", salt, ph, now_iso()))
        con.commit()


def hash_password(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode(), 180_000).hex()


def rank_info(total: int) -> dict:
    ranks = [
        (0, "Новичок", 0, 1),
        (500, "Бронза", 1, 2),
        (2000, "Серебро", 2, 3),
        (5000, "Золото", 3, 4),
        (15000, "Алмаз", 5, 5),
    ]
    current = ranks[0]
    next_rank = None
    for item in ranks:
        if total >= item[0]:
            current = item
        elif next_rank is None:
            next_rank = item
    return {
        "name": current[1], "discount_percent": current[2], "cashback_percent": current[3],
        "total_topups": total, "next_threshold": next_rank[0] if next_rank else None,
        "next_name": next_rank[1] if next_rank else None,
        "progress_percent": 100 if not next_rank else min(100, int((total-current[0])/(next_rank[0]-current[0])*100)),
    }


def user_public(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"], "email": row["email"], "username": row["username"],
        "is_admin": bool(row["is_admin"]), "balance": row["balance"],
        "created_at": row["created_at"], "birthdate": row["birthdate"],
        "rank": rank_info(row["total_topups"]),
    }


def current_user(authorization: Optional[str] = Header(default=None)) -> sqlite3.Row:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Войдите в аккаунт.")
    token = authorization[7:].strip()
    with DB_LOCK, db() as con:
        row = con.execute("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>?",
                          (token, now_iso())).fetchone()
    if not row:
        raise HTTPException(401, "Сессия истекла. Войдите снова.")
    return row


def admin_user(user: sqlite3.Row = Depends(current_user)) -> sqlite3.Row:
    if not user["is_admin"]:
        raise HTTPException(403, "Доступ только для администратора.")
    return user


def tx(con: sqlite3.Connection, user_id: str, kind: str, amount: int, description: str) -> None:
    con.execute("INSERT INTO transactions(id,user_id,kind,amount,description,status,created_at) VALUES(?,?,?,?,?,'completed',?)",
                (str(uuid.uuid4()), user_id, kind, amount, description, now_iso()))


def get_owned_server(con: sqlite3.Connection, user_id: str, server_id: str) -> sqlite3.Row:
    server = con.execute(
        "SELECT s.*,p.ram,p.cpu,p.disk,p.price,p.name AS plan_name FROM servers s "
        "JOIN plans p ON p.id=s.plan_id LEFT JOIN server_users su ON su.server_id=s.id AND su.user_id=? "
        "WHERE s.id=? AND (s.user_id=? OR su.user_id=?)",
        (user_id, server_id, user_id, user_id),
    ).fetchone()
    if not server:
        raise HTTPException(404, "Сервер не найден.")
    return server


def require_server_owner(con: sqlite3.Connection, user_id: str, server_id: str) -> sqlite3.Row:
    row = con.execute("SELECT * FROM servers WHERE id=? AND user_id=?", (server_id, user_id)).fetchone()
    if not row:
        raise HTTPException(403, "Управлять доступами и настройками может только владелец сервера.")
    return row


def record_activity(con: sqlite3.Connection, server_id: str, actor: str, action: str, details: str = "") -> None:
    con.execute("INSERT INTO server_activity(id,server_id,actor,action,details,created_at) VALUES(?,?,?,?,?,?)",
                (str(uuid.uuid4()), server_id, actor, action, details[:500], now_iso()))


def safe_instance_dir(server_id: str) -> Path:
    path = (INSTANCES_DIR / server_id).resolve()
    root = INSTANCES_DIR.resolve()
    if path != root and root not in path.parents:
        raise HTTPException(400, "Недопустимый путь.")
    return path


def append_log(server_id: str, line: str) -> None:
    with PROCESS_LOCK:
        LOGS.setdefault(server_id, []).append(line.rstrip())
        LOGS[server_id] = LOGS[server_id][-400:]


def read_process_output(server_id: str, proc: subprocess.Popen) -> None:
    try:
        assert proc.stdout is not None
        for line in iter(proc.stdout.readline, ""):
            if not line:
                break
            append_log(server_id, line)
    except Exception as exc:
        append_log(server_id, f"[log reader] {exc}")


def java_runtime_version() -> int | None:
    try:
        result = subprocess.run(["java", "-version"], capture_output=True, text=True, timeout=5)
        if result.returncode != 0:
            return None
        output = (result.stderr or "") + "\n" + (result.stdout or "")
        match = re.search(r'version "(?:1\.)?(\d+)', output)
        return int(match.group(1)) if match else None
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return None


def java_available() -> bool:
    return java_runtime_version() is not None


def required_java_for_minecraft(version: str) -> int:
    # Minecraft 26.x runs on Java 25; 1.20.5+ uses Java 21; 1.18–1.20.4 uses Java 17.
    parts = tuple(int(part) for part in version.split(".")[:3] if part.isdigit())
    if parts and parts[0] >= 26:
        return 25
    if parts and parts[0] == 1 and parts >= (1, 20, 5):
        return 21
    if parts and parts[0] == 1 and parts >= (1, 18):
        return 17
    return 8


def process_running(server_id: str) -> bool:
    item = PROCESSES.get(server_id)
    return bool(item and item["proc"].poll() is None)


def stop_process(server_id: str) -> str:
    with PROCESS_LOCK:
        item = PROCESSES.get(server_id)
        if not item or item["proc"].poll() is not None:
            return "Сервер уже остановлен."
        proc = item["proc"]
        try:
            if proc.stdin:
                proc.stdin.write("stop\n")
                proc.stdin.flush()
            proc.wait(timeout=25)
        except subprocess.TimeoutExpired:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        except OSError:
            proc.terminate()
        append_log(server_id, "[GameHost] Сервер остановлен.")
        return "Сервер остановлен."


class RegisterIn(BaseModel):
    email: str = Field(min_length=5, max_length=160)
    username: str = Field(min_length=2, max_length=32)
    password: str = Field(min_length=8, max_length=128)


class LoginIn(BaseModel):
    email: str
    password: str


class TopupIn(BaseModel):
    amount: int = Field(ge=50, le=50000)


class TopupRequestIn(BaseModel):
    amount: int = Field(ge=50, le=50000)
    note: str = Field(default="", max_length=300)


class OrderIn(BaseModel):
    plan_id: str
    period: str = "month"
    name: str = Field(min_length=2, max_length=32)
    location: str = "local"
    promo_code: Optional[str] = None
    core: str = "paper"
    minecraft_version: str = "26.4"


class PromoCreateIn(BaseModel):
    code: str = Field(min_length=3, max_length=32)
    reward_type: str
    reward_amount: int = Field(default=100, ge=1, le=100000)
    reward_plan_id: Optional[str] = None
    reward_days: int = Field(default=30, ge=1, le=365)
    reward_core: str = "paper"
    reward_version: str = "26.4"
    max_uses: int = Field(default=1, ge=1, le=10000)


class PromoRedeemIn(BaseModel):
    code: str = Field(min_length=3, max_length=32)


class StartIn(BaseModel):
    accept_eula: bool = False


class CommandIn(BaseModel):
    command: str = Field(min_length=1, max_length=160)


class TicketIn(BaseModel):
    subject: str = Field(min_length=4, max_length=100)
    department: str = "technical"
    message: str = Field(min_length=5, max_length=3000)


class MessageIn(BaseModel):
    message: str = Field(min_length=2, max_length=3000)


class ProfileIn(BaseModel):
    username: str = Field(min_length=2, max_length=32)
    birthdate: Optional[str] = None


class BalanceAdjustIn(BaseModel):
    user_id: str
    amount: int = Field(ge=-50000, le=50000)
    reason: str = Field(min_length=3, max_length=120)


init_db()


@app.get("/api/health")
def health():
    return {"ok": True, "service": "GameHost Billing & Panel", "mode": GAMEHOST_MODE}


@app.post("/api/auth/register")
def register(body: RegisterIn):
    email = body.email.strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(400, "Введите корректный email.")
    salt = secrets.token_hex(16)
    user_id = str(uuid.uuid4())
    with DB_LOCK, db() as con:
        try:
            con.execute("INSERT INTO users(id,email,username,salt,password_hash,created_at) VALUES(?,?,?,?,?,?)",
                        (user_id, email, body.username.strip(), salt, hash_password(body.password, salt), now_iso()))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Этот email уже зарегистрирован.")
        token = secrets.token_urlsafe(40)
        con.execute("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)",
                    (token, user_id, (datetime.now(timezone.utc)+timedelta(days=30)).isoformat()))
        con.commit()
        row = con.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
    return {"token": token, "user": user_public(row)}


@app.post("/api/auth/login")
def login(body: LoginIn):
    with DB_LOCK, db() as con:
        row = con.execute("SELECT * FROM users WHERE email=?", (body.email.strip().lower(),)).fetchone()
        if not row or not hmac.compare_digest(row["password_hash"], hash_password(body.password, row["salt"])):
            raise HTTPException(401, "Неверный email или пароль.")
        token = secrets.token_urlsafe(40)
        con.execute("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)",
                    (token, row["id"], (datetime.now(timezone.utc)+timedelta(days=30)).isoformat()))
        con.commit()
    return {"token": token, "user": user_public(row)}


@app.post("/api/auth/logout")
def logout(user: sqlite3.Row = Depends(current_user), authorization: Optional[str] = Header(default=None)):
    token = authorization[7:].strip() if authorization else ""
    with DB_LOCK, db() as con:
        con.execute("DELETE FROM sessions WHERE token=?", (token,))
        con.commit()
    return {"ok": True}


@app.get("/api/me")
def me(user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        row = con.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
    return user_public(row)


@app.patch("/api/profile")
def update_profile(body: ProfileIn, user: sqlite3.Row = Depends(current_user)):
    if body.birthdate:
        try:
            datetime.strptime(body.birthdate, "%Y-%m-%d")
        except ValueError:
            raise HTTPException(400, "Дата рождения должна быть в формате ГГГГ-ММ-ДД.")
    with DB_LOCK, db() as con:
        con.execute("UPDATE users SET username=?,birthdate=COALESCE(?,birthdate) WHERE id=?",
                    (body.username.strip(), body.birthdate, user["id"]))
        con.commit()
        row = con.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
    return user_public(row)


@app.get("/api/plans")
def plans():
    with DB_LOCK, db() as con:
        rows = con.execute("SELECT * FROM plans ORDER BY price").fetchall()
    result = []
    for r in rows:
        features = PLAN_FEATURES.get(r["id"], {})
        result.append({
            "id": r["id"], "name": r["name"], "ram": r["ram"], "cpu": r["cpu"],
            "disk": r["disk"], "price": r["price"], "description": r["description"],
            "memory_type": features.get("memory_type", "DDR4"),
            "disk_type": features.get("disk_type", "NVMe"),
            "extra_ports": features.get("extra_ports"),
            "backups": features.get("backups"),
            "databases": features.get("databases"),
            "network": features.get("network", "По возможностям узла"),
            "ddos_label": features.get("ddos_label", "Условия узла"),
            "ddos_informational": features.get("ddos_informational", False),
        })
    return result


@app.get("/api/dashboard")
def dashboard(user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        count = con.execute("SELECT COUNT(*) n FROM servers s WHERE (s.user_id=? OR EXISTS(SELECT 1 FROM server_users su WHERE su.server_id=s.id AND su.user_id=?)) AND s.status!='cancelled'", (user["id"],user["id"])).fetchone()["n"]
        visible_ids = [r[0] for r in con.execute("SELECT s.id FROM servers s WHERE (s.user_id=? OR EXISTS(SELECT 1 FROM server_users su WHERE su.server_id=s.id AND su.user_id=?)) AND s.status!='cancelled'", (user["id"],user["id"])).fetchall()]
        active = sum(1 for sid in visible_ids if process_running(sid))
        recent = con.execute("SELECT * FROM transactions WHERE user_id=? ORDER BY created_at DESC LIMIT 5", (user["id"],)).fetchall()
        srv = con.execute("SELECT DISTINCT s.*,p.name plan_name,p.ram,p.cpu,p.disk,p.price FROM servers s JOIN plans p ON p.id=s.plan_id LEFT JOIN server_users su ON su.server_id=s.id WHERE (s.user_id=? OR su.user_id=?) AND s.status!='cancelled' ORDER BY s.created_at DESC LIMIT 4", (user["id"],user["id"])).fetchall()
    return {
        "user": user_public(user), "servers_count": count, "active_count": active,
        "transactions": [dict(x) for x in recent],
        "servers": [server_public(x) for x in srv],
        "infrastructure": {"mode":"local", "nodes":[{"name":"LOCAL-PC","location":"Ваш компьютер","status":"online"}], "ddos":"не подключена", "sftp":"не настроен"},
    }


def server_public(row: sqlite3.Row) -> dict:
    running = process_running(row["id"])
    return {
        "id":row["id"],"name":row["name"],"game":row["game"],"plan_id":row["plan_id"],
        "plan_name":row["plan_name"],"ram":row["ram"],"cpu":row["cpu"],"disk":row["disk"],
        "price":row["price"],"location":row["location"],"port":row["port"],
        "address":f"127.0.0.1:{row['port']}","status":"running" if running else ("stopped" if row["status"] == "active" else row["status"]),
        "auto_renew":bool(row["auto_renew"]),"expires_at":row["expires_at"],"created_at":row["created_at"],
        "core": row["core"] if "core" in row.keys() else "paper",
        "minecraft_version": row["minecraft_version"] if "minecraft_version" in row.keys() else "1.21.4",
        "install_status": row["install_status"] if "install_status" in row.keys() else "pending",
        "install_error": row["install_error"] if "install_error" in row.keys() else "",
    }


@app.get("/api/servers")
def list_servers(user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        rows = con.execute("SELECT DISTINCT s.*,su.role AS shared_role,p.name plan_name,p.ram,p.cpu,p.disk,p.price FROM servers s JOIN plans p ON p.id=s.plan_id LEFT JOIN server_users su ON su.server_id=s.id AND su.user_id=? WHERE (s.user_id=? OR su.user_id=?) AND s.status!='cancelled' ORDER BY s.created_at DESC", (user["id"],user["id"],user["id"])).fetchall()
    return [{**server_public(r), "access_role": "owner" if r["user_id"] == user["id"] else (r["shared_role"] or "viewer")} for r in rows]


def calculate_quote(con: sqlite3.Connection, user: sqlite3.Row, plan: sqlite3.Row, period: str, promo_code: Optional[str]) -> dict:
    days = PERIOD_DAYS.get(period)
    if not days:
        raise HTTPException(400, "Неизвестный период аренды.")
    raw = 0 if int(plan["price"]) == 0 else max(1, round(plan["price"] * days / 30))
    rank = rank_info(user["total_topups"])
    rank_discount = round(raw * rank["discount_percent"] / 100)
    after_rank = raw - rank_discount
    promo_discount = 0
    normalized_code = (promo_code or "").strip().upper()
    if normalized_code:
        if normalized_code != "WELCOME10":
            raise HTTPException(400, "Этот промокод нельзя применить к заказу. Акционные коды вводятся в разделе «Промокод» на главной странице.")
        used = con.execute("SELECT 1 FROM promo_uses WHERE user_id=? AND code=?", (user["id"], normalized_code)).fetchone()
        if used:
            raise HTTPException(400, "Этот промокод уже использован.")
        promo_discount = round(after_rank * 10 / 100)
    total = max(0, after_rank - promo_discount)
    return {"base_price":raw,"rank_discount":rank_discount,"promo_discount":promo_discount,"total":total,
            "days":days,"period_label":PERIOD_LABELS[period],"cashback_percent":rank["cashback_percent"],
            "cashback":round(total*rank["cashback_percent"]/100)}


@app.post("/api/orders/quote")
def order_quote(body: OrderIn, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        plan = con.execute("SELECT * FROM plans WHERE id=?", (body.plan_id,)).fetchone()
        if not plan:
            raise HTTPException(404, "Тариф не найден.")
        return calculate_quote(con, user, plan, body.period, body.promo_code)


def _http_json(url: str) -> dict | list:
    contact = os.getenv("GAMEHOST_CONTACT_URL", "https://github.com/PaperMC/Paper").strip()
    req = urllib.request.Request(url, headers={"User-Agent": f"GameHost/3.2 ({contact})", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=25) as response:
            raw = response.read(8 * 1024 * 1024 + 1)
    except Exception as exc:
        raise RuntimeError(f"Не удалось получить метаданные загрузки: {exc}") from exc
    if len(raw) > 8 * 1024 * 1024:
        raise RuntimeError("Слишком большой ответ каталога версий.")
    import json as _json
    return _json.loads(raw.decode("utf-8"))


def _server_jar_url(core: str, version: str) -> str:
    if core not in SUPPORTED_CORES or version not in SUPPORTED_VERSIONS:
        raise RuntimeError("Выбрано неподдерживаемое ядро или версия Minecraft.")
    safe_version = urllib.parse.quote(version, safe=".")
    if core == "paper":
        # PaperMC Fill API v3 returns stable build download URLs directly.
        builds = _http_json(f"https://fill.papermc.io/v3/projects/paper/versions/{safe_version}/builds")
        if not isinstance(builds, list):
            raise RuntimeError("PaperMC вернул неожиданный ответ каталога сборок.")
        stable = next((item for item in builds
                       if item.get("channel") == "STABLE"
                       and item.get("downloads", {}).get("server:default", {}).get("url")), None)
        if not stable:
            raise RuntimeError(f"Paper пока не публикует стабильную сборку для Minecraft {version}.")
        return stable["downloads"]["server:default"]["url"]
    if core == "purpur":
        meta = _http_json(f"https://api.purpurmc.org/v2/purpur/{safe_version}/latest")
        if not meta.get("build"):
            raise RuntimeError(f"Purpur не публикует сборку для Minecraft {version}.")
        return f"https://api.purpurmc.org/v2/purpur/{safe_version}/latest/download"
    if core == "vanilla":
        manifest = _http_json("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json")
        item = next((x for x in manifest.get("versions", []) if x.get("id") == version), None)
        if not item:
            raise RuntimeError(f"Официальная версия Minecraft {version} не найдена.")
        details = _http_json(item["url"])
        download = details.get("downloads", {}).get("server", {}).get("url")
        if not download:
            raise RuntimeError("Для этой версии Mojang не предоставляет server JAR.")
        return download
    if core == "fabric":
        loaders = _http_json(f"https://meta.fabricmc.net/v2/versions/loader/{safe_version}")
        installers = _http_json("https://meta.fabricmc.net/v2/versions/installer")
        if not loaders or not installers:
            raise RuntimeError("Fabric не вернул доступные версии загрузчика.")
        loader_version = loaders[0]["loader"]["version"]
        installer_version = installers[0]["version"]
        return f"https://meta.fabricmc.net/v2/versions/loader/{safe_version}/{loader_version}/{installer_version}/server/jar"
    raise RuntimeError("Неизвестное ядро сервера.")


def _install_server_worker(server_id: str, core: str, version: str) -> None:
    instance = safe_instance_dir(server_id)
    instance.mkdir(parents=True, exist_ok=True)
    temporary = instance / "server.jar.part"
    target = instance / "server.jar"
    try:
        url = _server_jar_url(core, version)
        contact = os.getenv("GAMEHOST_CONTACT_URL", "https://github.com/PaperMC/Paper").strip()
        request = urllib.request.Request(url, headers={"User-Agent": f"GameHost/3.2 ({contact})"})
        total = 0
        with urllib.request.urlopen(request, timeout=90) as response, temporary.open("wb") as output:
            length = response.headers.get("Content-Length")
            if length and int(length) > 300 * 1024 * 1024:
                raise RuntimeError("Файл ядра превышает лимит 300 МБ.")
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > 300 * 1024 * 1024:
                    raise RuntimeError("Файл ядра превышает лимит 300 МБ.")
                output.write(chunk)
        if total < 100_000:
            raise RuntimeError("Скачанный server JAR выглядит неполным.")
        temporary.replace(target)
        with DB_LOCK, db() as con:
            con.execute("UPDATE servers SET install_status='ready',install_error='' WHERE id=?", (server_id,))
            record_activity(con, server_id, "GameHost", "core_installed", f"{core} · Minecraft {version}")
            con.commit()
        LOGS.setdefault(server_id, []).append(f"[GameHost] Ядро {core} для Minecraft {version} установлено.\n")
    except Exception as exc:
        try:
            temporary.unlink(missing_ok=True)
        except Exception:
            pass
        message = str(exc)[:500]
        with DB_LOCK, db() as con:
            con.execute("UPDATE servers SET install_status='error',install_error=? WHERE id=?", (message, server_id))
            record_activity(con, server_id, "GameHost", "core_install_failed", message)
            con.commit()
        LOGS.setdefault(server_id, []).append(f"[GameHost] Ошибка установки ядра: {message}\n")


def queue_server_install(server_id: str, core: str, version: str) -> None:
    threading.Thread(target=_install_server_worker, args=(server_id, core, version), daemon=True).start()


@app.get("/api/software/catalog")
def software_catalog():
    return {
        "cores": [
            {"id": "paper", "name": "Paper", "description": "Быстрое ядро с поддержкой Bukkit/Spigot-плагинов."},
            {"id": "purpur", "name": "Purpur", "description": "Расширенная настройка и производительность на базе Paper."},
            {"id": "vanilla", "name": "Vanilla", "description": "Официальное серверное ядро Mojang без плагинной платформы."},
            {"id": "fabric", "name": "Fabric", "description": "Лёгкий загрузчик модов; моды нужно добавить отдельно."},
        ],
        "versions": SUPPORTED_VERSIONS,
    }


@app.post("/api/orders")
def create_order(body: OrderIn, user: sqlite3.Row = Depends(current_user)):
    if body.location != "local":
        raise HTTPException(400, "В этой сборке доступен только локальный узел.")
    if body.core not in SUPPORTED_CORES or body.minecraft_version not in SUPPORTED_VERSIONS:
        raise HTTPException(400, "Выберите доступное ядро и версию Minecraft из списка.")
    if not re.fullmatch(r"[\wА-Яа-яЁё -]{2,32}", body.name.strip()):
        raise HTTPException(400, "Название: 2–32 символа, буквы и цифры.")
    with DB_LOCK, db() as con:
        con.execute("BEGIN IMMEDIATE")
        current = con.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
        plan = con.execute("SELECT * FROM plans WHERE id=?", (body.plan_id,)).fetchone()
        if not plan:
            raise HTTPException(404, "Тариф не найден.")
        quote = calculate_quote(con, current, plan, body.period, body.promo_code)
        if current["balance"] < quote["total"]:
            raise HTTPException(402, f"Недостаточно средств. Нужно {quote['total']} ₽, на балансе {current['balance']} ₽.")
        server_id = str(uuid.uuid4())
        used_ports = {r[0] for r in con.execute("SELECT port FROM servers UNION SELECT port FROM server_ports").fetchall()}
        port = next((p for p in range(25565, 26566) if p not in used_ports), None)
        if port is None:
            raise HTTPException(503, "Свободные локальные порты закончились.")
        expires = (datetime.now(timezone.utc)+timedelta(days=quote["days"])).isoformat(timespec="seconds")
        con.execute("UPDATE users SET balance=balance-? WHERE id=?", (quote["total"], user["id"]))
        tx(con,user["id"],"purchase",-quote["total"],f"Аренда {plan['name']} · {PERIOD_LABELS[body.period]}")
        if quote["promo_discount"]:
            con.execute("INSERT INTO promo_uses(id,user_id,code,created_at) VALUES(?,?,?,?)",
                        (str(uuid.uuid4()),user["id"],body.promo_code.strip().upper(),now_iso()))
        con.execute("INSERT INTO servers(id,user_id,plan_id,name,location,port,status,core,minecraft_version,install_status,install_error,expires_at,created_at) VALUES(?,?,?,?,?,?,'stopped',?,?, 'installing','',?,?)",
                    (server_id,user["id"],plan["id"],body.name.strip(),"local",port,body.core,body.minecraft_version,expires,now_iso()))
        con.execute("INSERT INTO server_startup(server_id,minecraft_version,server_jar,memory_mb,variables_json,updated_at) VALUES(?,?,?,?,?,?)",
                    (server_id,body.minecraft_version,"server.jar",min(1024, int(plan["ram"]) * 1024),"{}",now_iso()))
        invoice_no = "GH-" + datetime.now().strftime("%y%m%d") + "-" + secrets.token_hex(3).upper()
        con.execute("INSERT INTO invoices(id,user_id,number,description,amount,status,created_at) VALUES(?,?,?,?,?,'paid',?)",
                    (str(uuid.uuid4()),user["id"],invoice_no,f"Minecraft Java · {plan['name']} · {PERIOD_LABELS[body.period]}",quote["total"],now_iso()))
        cashback = quote["cashback"]
        if cashback:
            con.execute("UPDATE users SET balance=balance+? WHERE id=?",(cashback,user["id"]))
            tx(con,user["id"],"cashback",cashback,f"Кэшбэк {quote['cashback_percent']}% за заказ")
        con.commit()
        row = con.execute("SELECT s.*,p.name plan_name,p.ram,p.cpu,p.disk,p.price FROM servers s JOIN plans p ON p.id=s.plan_id WHERE s.id=?",(server_id,)).fetchone()
    queue_server_install(server_id, body.core, body.minecraft_version)
    return {"ok":True,"server":server_public(row),"quote":quote,"message":f"Заказ создан. Устанавливаем {body.core.title()} для Minecraft {body.minecraft_version}; статус можно смотреть в консоли сервера."}


@app.post("/api/servers/{server_id}/renew")
def renew_server(server_id: str, body: dict, user: sqlite3.Row = Depends(current_user)):
    period = body.get("period", "month")
    with DB_LOCK, db() as con:
        con.execute("BEGIN IMMEDIATE")
        current = con.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
        srv = get_owned_server(con,user["id"],server_id)
        require_server_owner(con,user["id"],server_id)
        if srv["status"] == "cancelled":
            raise HTTPException(400,"Нельзя продлить отменённый сервер.")
        days = PERIOD_DAYS.get(period)
        if not days:
            raise HTTPException(400,"Неизвестный период.")
        rank=rank_info(current["total_topups"])
        base=max(1,round(srv["price"]*days/30))
        cost=max(0,base-round(base*rank["discount_percent"]/100))
        if current["balance"] < cost:
            raise HTTPException(402,f"Недостаточно средств: требуется {cost} ₽.")
        expiry=datetime.fromisoformat(srv["expires_at"])
        if expiry < datetime.now(timezone.utc): expiry=datetime.now(timezone.utc)
        new_expiry=(expiry+timedelta(days=days)).isoformat(timespec="seconds")
        con.execute("UPDATE users SET balance=balance-? WHERE id=?",(cost,user["id"]))
        con.execute("UPDATE servers SET expires_at=? WHERE id=?",(new_expiry,server_id))
        tx(con,user["id"],"renewal",-cost,f"Продление {srv['name']} · {PERIOD_LABELS[period]}")
        cashback=round(cost*rank["cashback_percent"]/100)
        if cashback:
            con.execute("UPDATE users SET balance=balance+? WHERE id=?",(cashback,user["id"]))
            tx(con,user["id"],"cashback",cashback,f"Кэшбэк {rank['cashback_percent']}% за продление")
        con.commit()
    return {"ok":True,"expires_at":new_expiry,"charged":cost,"cashback":cashback}


@app.post("/api/servers/{server_id}/start")
def start_server(server_id: str, body: StartIn, user: sqlite3.Row = Depends(current_user)):
    if not body.accept_eula:
        raise HTTPException(400, "Перед запуском прочитайте и примите Minecraft EULA.")
    with DB_LOCK, db() as con:
        srv = require_server_operator(con, user["id"], server_id)
    if srv["status"] == "cancelled":
        raise HTTPException(400, "Сервер отменён.")
    proc = launch_local_server(server_id, srv, accept_eula=True)
    return {"ok": True, "pid": proc.pid, "port": srv["port"]}


@app.post("/api/servers/{server_id}/stop")
def stop_server(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con: require_server_operator(con,user["id"],server_id)
    msg=stop_process(server_id)
    with DB_LOCK, db() as con:
        con.execute("UPDATE servers SET status='stopped' WHERE id=? AND status!='cancelled'",(server_id,))
        record_activity(con, server_id, user["username"], "server_stopped", msg)
        con.commit()
    return {"ok":True,"message":msg}


@app.post("/api/servers/{server_id}/restart")
def restart_server(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        srv = require_server_operator(con, user["id"], server_id)
    stop_process(server_id)
    time.sleep(1)
    proc = launch_local_server(server_id, srv, accept_eula=False)
    return {"ok": True, "pid": proc.pid, "port": srv["port"]}


@app.post("/api/servers/{server_id}/command")
def server_command(server_id: str, body: CommandIn, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con: require_server_operator(con,user["id"],server_id)
    command=body.command.strip()
    if "\n" in command or "\r" in command:
        raise HTTPException(400,"Отправляйте одну команду за раз.")
    with PROCESS_LOCK:
        item=PROCESSES.get(server_id)
        if not item or item["proc"].poll() is not None or item["proc"].stdin is None:
            raise HTTPException(409,"Сервер не запущен.")
        try:
            item["proc"].stdin.write(command+"\n"); item["proc"].stdin.flush()
        except OSError as exc:
            raise HTTPException(500,f"Не удалось отправить команду: {exc}")
    append_log(server_id,"> "+command)
    with DB_LOCK, db() as con:
        record_activity(con, server_id, user["username"], "console_command", command[:200])
        con.commit()
    return {"ok":True}


@app.post("/api/servers/{server_id}/install")
def retry_server_install(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        srv = require_server_operator(con, user["id"], server_id)
        row = con.execute("SELECT core,minecraft_version,install_status FROM servers WHERE id=?", (server_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Сервер не найден.")
        if row["install_status"] == "installing":
            raise HTTPException(409, "Установка уже выполняется.")
        con.execute("UPDATE servers SET install_status='installing',install_error='' WHERE id=?", (server_id,))
        con.commit()
    queue_server_install(server_id, row["core"], row["minecraft_version"])
    return {"ok": True, "message": "Повторная установка ядра запущена."}


@app.get("/api/servers/{server_id}/logs")
def server_logs(server_id: str,user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con: get_owned_server(con,user["id"],server_id)
    with PROCESS_LOCK: return {"lines":LOGS.get(server_id,[])[-300:]}


@app.get("/api/servers/{server_id}/files")
def server_files(server_id: str, path: str = "", user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con: get_owned_server(con,user["id"],server_id)
    _purge_expired_trash(server_id)
    base=safe_instance_dir(server_id)
    target=(base/path).resolve()
    if target != base and base not in target.parents: raise HTTPException(400,"Недопустимый путь.")
    if not target.exists(): return {"path":path,"items":[]}
    if not target.is_dir(): raise HTTPException(400,"Это не папка.")
    items=[]
    for child in sorted(target.iterdir(),key=lambda x:(not x.is_dir(),x.name.lower())):
        if child.is_symlink() or (target == base and child.name == ".gamehost-trash"): continue
        items.append({"name":child.name,"directory":child.is_dir(),"size":child.stat().st_size if child.is_file() else None})
    return {"path":path,"items":items}


@app.get("/api/servers/{server_id}/files/download")
def download_server_file(server_id: str,path: str,user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con: get_owned_server(con,user["id"],server_id)
    base=safe_instance_dir(server_id); target=(base/path).resolve()
    if target==base or base not in target.parents or not target.is_file() or target.is_symlink(): raise HTTPException(404,"Файл не найден.")
    return FileResponse(target,filename=target.name)


@app.post("/api/servers/{server_id}/files/upload")
async def upload_server_file(server_id: str,file: UploadFile=File(...),path: str="",user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con: require_server_operator(con,user["id"],server_id)
    base=safe_instance_dir(server_id); target_dir=(base/path).resolve()
    if target_dir!=base and base not in target_dir.parents: raise HTTPException(400,"Недопустимый путь.")
    target_dir.mkdir(parents=True,exist_ok=True)
    safe_name=Path(file.filename or "upload.bin").name
    if safe_name in {".",".."}: raise HTTPException(400,"Недопустимое имя файла.")
    target=target_dir/safe_name
    size=0
    try:
        with target.open("wb") as out:
            while chunk:=await file.read(1024*1024):
                size+=len(chunk)
                if size>50*1024*1024:
                    out.close(); target.unlink(missing_ok=True)
                    raise HTTPException(413,"Максимальный размер одного файла — 50 МБ.")
                out.write(chunk)
    finally:
        await file.close()
    with DB_LOCK, db() as con:
        record_activity(con, server_id, user["username"], "file_uploaded", safe_name)
        con.commit()
    return {"ok":True,"filename":safe_name,"size":size}


@app.post("/api/servers/{server_id}/backups")
def create_backup(server_id: str,user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con:
        srv = get_owned_server(con, user["id"], server_id)
        require_server_owner(con, user["id"], server_id)
        if PLAN_FEATURES.get(srv["plan_id"], {}).get("backups") == 0:
            raise HTTPException(403, "В тарифе Free резервные копии не включены.")
    source=safe_instance_dir(server_id)
    if not source.exists() or not any(source.iterdir()): raise HTTPException(400,"Пока нечего сохранять. Сначала запустите сервер хотя бы один раз.")
    BACKUPS_DIR.mkdir(parents=True,exist_ok=True)
    backup_id=str(uuid.uuid4()); stamp=datetime.now().strftime("%Y%m%d-%H%M%S")
    filename=f"{server_id[:8]}-{stamp}.zip"; dest=BACKUPS_DIR/filename
    try:
        with zipfile.ZipFile(dest,"w",zipfile.ZIP_DEFLATED) as archive:
            for file in source.rglob("*"):
                if file.is_file() and not file.is_symlink() and file.name!="server.jar":
                    archive.write(file,file.relative_to(source))
    except OSError as exc:
        dest.unlink(missing_ok=True); raise HTTPException(500,f"Ошибка создания копии: {exc}")
    size=dest.stat().st_size
    with DB_LOCK, db() as con:
        con.execute("INSERT INTO backups(id,server_id,filename,size,created_at) VALUES(?,?,?,?,?)",(backup_id,server_id,filename,size,now_iso()))
        record_activity(con, server_id, user["username"], "backup_created", filename)
        con.commit()
    return {"ok":True,"id":backup_id,"filename":filename,"size":size}


@app.get("/api/servers/{server_id}/backups")
def list_backups(server_id: str,user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con:
        get_owned_server(con,user["id"],server_id)
        rows=con.execute("SELECT * FROM backups WHERE server_id=? ORDER BY created_at DESC",(server_id,)).fetchall()
    return [dict(r) for r in rows]


@app.get("/api/backups/{backup_id}/download")
def download_backup(backup_id: str,user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con:
        row=con.execute("SELECT b.* FROM backups b JOIN servers s ON s.id=b.server_id LEFT JOIN server_users su ON su.server_id=s.id AND su.user_id=? WHERE b.id=? AND (s.user_id=? OR su.user_id=?)",(user["id"],backup_id,user["id"],user["id"])).fetchone()
    if not row: raise HTTPException(404,"Копия не найдена.")
    path=(BACKUPS_DIR/row["filename"]).resolve()
    if BACKUPS_DIR.resolve() not in path.parents or not path.is_file(): raise HTTPException(404,"Файл копии не найден.")
    return FileResponse(path,filename=row["filename"])


@app.post("/api/servers/{server_id}/cancel")
def cancel_server(server_id: str,user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con: require_server_owner(con,user["id"],server_id)
    stop_process(server_id)
    with DB_LOCK, db() as con:
        con.execute("UPDATE servers SET status='cancelled',auto_renew=0 WHERE id=?",(server_id,)); con.commit()
    return {"ok":True}


@app.post("/api/billing/topup")
def topup_legacy_disabled(user: sqlite3.Row = Depends(current_user)):
    raise HTTPException(410, "Демо-пополнение отключено. Создайте заявку на оплату картой и свяжитесь с @danik747.")


@app.post("/api/billing/topup-request")
def create_topup_request(body: TopupRequestIn, user: sqlite3.Row = Depends(current_user)):
    request_id = str(uuid.uuid4())
    with DB_LOCK, db() as con:
        pending = con.execute("SELECT COUNT(*) n FROM payment_requests WHERE user_id=? AND status='pending'", (user["id"],)).fetchone()["n"]
        if pending >= 3:
            raise HTTPException(429, "У вас уже есть 3 ожидающие заявки. Дождитесь обработки или напишите @danik747.")
        con.execute(
            "INSERT INTO payment_requests(id,user_id,amount,method,status,note,created_at) VALUES(?,?,?,'card','pending',?,?)",
            (request_id, user["id"], body.amount, body.note.strip(), now_iso()),
        )
        con.commit()
    return {"ok": True, "request_id": request_id, "amount": body.amount,
            "status": "pending", "contact": "https://t.me/danik747",
            "message": "Заявка создана. Переведите сумму картой по согласованным реквизитам и отправьте подтверждение @danik747. Баланс будет начислен после проверки оплаты."}


@app.get("/api/billing/topup-requests")
def list_topup_requests(user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        rows = con.execute("SELECT id,amount,method,status,note,created_at,reviewed_at FROM payment_requests WHERE user_id=? ORDER BY created_at DESC LIMIT 30", (user["id"],)).fetchall()
    return [dict(row) for row in rows]


@app.get("/api/admin/payment-requests")
def admin_payment_requests(admin: sqlite3.Row = Depends(admin_user)):
    with DB_LOCK, db() as con:
        rows = con.execute("""SELECT pr.*,u.email,u.username FROM payment_requests pr
            JOIN users u ON u.id=pr.user_id ORDER BY CASE pr.status WHEN 'pending' THEN 0 ELSE 1 END, pr.created_at DESC LIMIT 100""").fetchall()
    return [dict(row) for row in rows]


@app.post("/api/admin/payment-requests/{request_id}/approve")
def admin_approve_payment_request(request_id: str, admin: sqlite3.Row = Depends(admin_user)):
    with DB_LOCK, db() as con:
        con.execute("BEGIN IMMEDIATE")
        request = con.execute("SELECT * FROM payment_requests WHERE id=?", (request_id,)).fetchone()
        if not request:
            raise HTTPException(404, "Заявка не найдена.")
        if request["status"] != "pending":
            raise HTTPException(409, "Заявка уже обработана.")
        con.execute("UPDATE users SET balance=balance+?,total_topups=total_topups+? WHERE id=?",
                    (request["amount"], request["amount"], request["user_id"]))
        tx(con, request["user_id"], "topup", request["amount"], "Пополнение банковской картой · заявка " + request_id[:8])
        con.execute("UPDATE payment_requests SET status='paid',reviewed_at=?,reviewed_by=? WHERE id=?",
                    (now_iso(), admin["id"], request_id))
        con.commit()
    return {"ok": True, "message": f"Зачислено {request['amount']} ₽. Сначала убедитесь, что платёж реально поступил на карту."}


@app.post("/api/admin/payment-requests/{request_id}/reject")
def admin_reject_payment_request(request_id: str, admin: sqlite3.Row = Depends(admin_user)):
    with DB_LOCK, db() as con:
        cur = con.execute("UPDATE payment_requests SET status='rejected',reviewed_at=?,reviewed_by=? WHERE id=? AND status='pending'",
                          (now_iso(), admin["id"], request_id))
        con.commit()
        if not cur.rowcount:
            raise HTTPException(404, "Ожидающая заявка не найдена.")
    return {"ok": True}


@app.get("/api/billing/transactions")
def transactions(user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con:
        rows=con.execute("SELECT * FROM transactions WHERE user_id=? ORDER BY created_at DESC LIMIT 100",(user["id"],)).fetchall()
    return [dict(r) for r in rows]


@app.get("/api/billing/invoices")
def invoices(user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con:
        rows=con.execute("SELECT * FROM invoices WHERE user_id=? ORDER BY created_at DESC LIMIT 100",(user["id"],)).fetchall()
    return [dict(r) for r in rows]


@app.get("/api/billing/invoices/{invoice_id}/text")
def invoice_text(invoice_id: str,user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con:
        row=con.execute("SELECT * FROM invoices WHERE id=? AND user_id=?",(invoice_id,user["id"])).fetchone()
    if not row: raise HTTPException(404,"Счёт не найден.")
    return PlainTextResponse(f"GAMEHOST — ДЕМОНСТРАЦИОННЫЙ СЧЁТ\nНомер: {row['number']}\nДата: {row['created_at']}\nУслуга: {row['description']}\nСумма: {row['amount']} RUB\nСтатус: {row['status']}\n\nДокумент создан локальным демо-приложением и не является фискальным чеком.")


@app.get("/api/loyalty")
def loyalty(user: sqlite3.Row=Depends(current_user)):
    return rank_info(user["total_topups"])


@app.get("/api/tickets")
def list_tickets(user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con:
        rows=con.execute("SELECT t.*, (SELECT message FROM ticket_messages m WHERE m.ticket_id=t.id ORDER BY created_at DESC LIMIT 1) last_message FROM tickets t WHERE t.user_id=? ORDER BY t.created_at DESC",(user["id"],)).fetchall()
    return [dict(r) for r in rows]


@app.post("/api/tickets")
def create_ticket(body: TicketIn,user: sqlite3.Row=Depends(current_user)):
    ticket_id=str(uuid.uuid4())
    dept=body.department if body.department in {"technical","billing","other"} else "other"
    with DB_LOCK, db() as con:
        con.execute("INSERT INTO tickets(id,user_id,subject,department,created_at) VALUES(?,?,?,?,?)",(ticket_id,user["id"],body.subject.strip(),dept,now_iso()))
        con.execute("INSERT INTO ticket_messages(id,ticket_id,sender,message,created_at) VALUES(?,?,?,?,?)",(str(uuid.uuid4()),ticket_id,"user",body.message.strip(),now_iso()))
        con.commit()
    return {"ok":True,"id":ticket_id}


@app.get("/api/tickets/{ticket_id}")
def get_ticket(ticket_id: str,user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con:
        ticket=con.execute("SELECT * FROM tickets WHERE id=? AND user_id=?",(ticket_id,user["id"])).fetchone()
        if not ticket: raise HTTPException(404,"Обращение не найдено.")
        messages=con.execute("SELECT * FROM ticket_messages WHERE ticket_id=? ORDER BY created_at",(ticket_id,)).fetchall()
    return {"ticket":dict(ticket),"messages":[dict(m) for m in messages]}


@app.post("/api/tickets/{ticket_id}/reply")
def reply_ticket(ticket_id: str,body: MessageIn,user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con:
        ticket=con.execute("SELECT * FROM tickets WHERE id=? AND user_id=?",(ticket_id,user["id"])).fetchone()
        if not ticket: raise HTTPException(404,"Обращение не найдено.")
        if ticket["status"]=="closed": raise HTTPException(400,"Обращение закрыто.")
        con.execute("INSERT INTO ticket_messages(id,ticket_id,sender,message,created_at) VALUES(?,?,?,?,?)",(str(uuid.uuid4()),ticket_id,"user",body.message.strip(),now_iso()))
        con.execute("UPDATE tickets SET status='open' WHERE id=?",(ticket_id,));con.commit()
    return {"ok":True}


@app.post("/api/promos/redeem")
def redeem_promo(body: PromoRedeemIn, user: sqlite3.Row = Depends(current_user)):
    code = body.code.strip().upper()
    if not re.fullmatch(r"[A-Z0-9][A-Z0-9_-]{2,31}", code):
        raise HTTPException(400, "Промокод содержит недопустимые символы.")
    install_job = None
    created_server = None
    with DB_LOCK, db() as con:
        con.execute("BEGIN IMMEDIATE")
        promo = con.execute("SELECT * FROM promo_codes WHERE code=?", (code,)).fetchone()
        if not promo or not promo["active"]:
            raise HTTPException(404, "Промокод не найден или отключён.")
        if promo["uses_count"] >= promo["max_uses"]:
            raise HTTPException(400, "Лимит активаций этого промокода исчерпан.")
        if con.execute("SELECT 1 FROM promo_redemptions WHERE code=? AND user_id=?", (code, user["id"])).fetchone():
            raise HTTPException(409, "Ты уже использовал этот промокод.")
        reward_value = ""
        if promo["reward_type"] == "balance":
            amount = int(promo["reward_amount"])
            con.execute("UPDATE users SET balance=balance+? WHERE id=?", (amount, user["id"]))
            tx(con, user["id"], "promo_reward", amount, f"Промокод {code}: бонус на баланс")
            reward_value = f"{amount} ₽"
        elif promo["reward_type"] == "server":
            plan = con.execute("SELECT * FROM plans WHERE id=?", (promo["reward_plan_id"],)).fetchone()
            if not plan:
                raise HTTPException(400, "Тариф для серверного промокода больше не существует.")
            used_ports = {r[0] for r in con.execute("SELECT port FROM servers UNION SELECT port FROM server_ports").fetchall()}
            port = next((candidate for candidate in range(25565, 26566) if candidate not in used_ports), None)
            if port is None:
                raise HTTPException(503, "Свободные локальные порты закончились.")
            server_id = str(uuid.uuid4())
            expires = (datetime.now(timezone.utc) + timedelta(days=int(promo["reward_days"]))).isoformat(timespec="seconds")
            server_name = "Промо-сервер " + code[:12]
            con.execute("INSERT INTO servers(id,user_id,plan_id,name,location,port,status,core,minecraft_version,install_status,install_error,expires_at,created_at) VALUES(?,?,?,?,?,?,'stopped',?,?, 'installing','',?,?)",
                        (server_id, user["id"], plan["id"], server_name, "local", port, promo["reward_core"], promo["reward_version"], expires, now_iso()))
            con.execute("INSERT INTO server_startup(server_id,minecraft_version,server_jar,memory_mb,variables_json,updated_at) VALUES(?,?,?,?,?,?)",
                        (server_id, promo["reward_version"], "server.jar", min(1024, int(plan["ram"]) * 1024), "{}", now_iso()))
            reward_value = server_id
            created_server = {"id": server_id, "name": server_name, "plan": plan["name"], "port": port}
            install_job = (server_id, promo["reward_core"], promo["reward_version"])
            record_activity(con, server_id, "GameHost", "promo_server_created", f"Промокод {code}")
        else:
            raise HTTPException(400, "Неизвестный тип награды промокода.")
        con.execute("INSERT INTO promo_redemptions(id,code,user_id,reward_type,reward_value,created_at) VALUES(?,?,?,?,?,?)",
                    (str(uuid.uuid4()), code, user["id"], promo["reward_type"], reward_value, now_iso()))
        con.execute("UPDATE promo_codes SET uses_count=uses_count+1 WHERE code=?", (code,))
        con.commit()
        updated_user = con.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
    if install_job:
        queue_server_install(*install_job)
    if promo["reward_type"] == "balance":
        return {"ok": True, "reward_type": "balance", "amount": int(promo["reward_amount"]), "user": user_public(updated_user), "message": f"Промокод активирован! На баланс начислено {int(promo['reward_amount'])} ₽."}
    return {"ok": True, "reward_type": "server", "server": created_server, "user": user_public(updated_user), "message": f"Промокод активирован! Сервер {created_server['name']} создан, ядро устанавливается автоматически."}


@app.get("/api/admin/promos")
def admin_list_promos(admin: sqlite3.Row = Depends(admin_user)):
    with DB_LOCK, db() as con:
        rows = con.execute("SELECT c.*,p.name AS plan_name FROM promo_codes c LEFT JOIN plans p ON p.id=c.reward_plan_id ORDER BY c.created_at DESC").fetchall()
    return [dict(row) for row in rows]


@app.post("/api/admin/promos")
def admin_create_promo(body: PromoCreateIn, admin: sqlite3.Row = Depends(admin_user)):
    code = body.code.strip().upper()
    if not re.fullmatch(r"[A-Z0-9][A-Z0-9_-]{2,31}", code):
        raise HTTPException(400, "Код: 3–32 символа, только A–Z, 0–9, дефис и подчёркивание.")
    if body.reward_type not in {"balance", "server"}:
        raise HTTPException(400, "Выберите награду: баланс или сервер.")
    if body.reward_core not in SUPPORTED_CORES or body.reward_version not in SUPPORTED_VERSIONS:
        raise HTTPException(400, "Недопустимое ядро или версия Minecraft.")
    if body.reward_type == "server" and not body.reward_plan_id:
        raise HTTPException(400, "Для серверной награды выберите тариф.")
    with DB_LOCK, db() as con:
        if body.reward_type == "server" and not con.execute("SELECT 1 FROM plans WHERE id=?", (body.reward_plan_id,)).fetchone():
            raise HTTPException(404, "Тариф не найден.")
        try:
            con.execute("INSERT INTO promo_codes(code,reward_type,reward_amount,reward_plan_id,reward_days,reward_core,reward_version,max_uses,uses_count,active,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,0,1,?,?)",
                        (code, body.reward_type, body.reward_amount if body.reward_type == "balance" else 0,
                         body.reward_plan_id if body.reward_type == "server" else None, body.reward_days,
                         body.reward_core, body.reward_version, body.max_uses, admin["id"], now_iso()))
            con.commit()
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Такой промокод уже существует.")
    return {"ok": True, "code": code, "message": f"Промокод {code} создан."}


@app.post("/api/admin/promos/{code}/toggle")
def admin_toggle_promo(code: str, body: dict, admin: sqlite3.Row = Depends(admin_user)):
    active = bool(body.get("active"))
    with DB_LOCK, db() as con:
        cur = con.execute("UPDATE promo_codes SET active=? WHERE code=?", (1 if active else 0, code.upper()))
        con.commit()
        if not cur.rowcount:
            raise HTTPException(404, "Промокод не найден.")
    return {"ok": True, "active": active}


@app.get("/api/admin/overview")
def admin_overview(admin: sqlite3.Row=Depends(admin_user)):
    with DB_LOCK, db() as con:
        users=con.execute("SELECT COUNT(*) n FROM users").fetchone()["n"]
        services=con.execute("SELECT COUNT(*) n FROM servers WHERE status!='cancelled'").fetchone()["n"]
        running=sum(1 for sid in list(PROCESSES) if process_running(sid))
        revenue=con.execute("SELECT COALESCE(SUM(-amount),0) n FROM transactions WHERE kind IN ('purchase','renewal')").fetchone()["n"]
        open_tickets=con.execute("SELECT COUNT(*) n FROM tickets WHERE status!='closed'").fetchone()["n"]
        recent_users=con.execute("SELECT id,email,username,balance,is_admin,created_at FROM users ORDER BY created_at DESC LIMIT 30").fetchall()
        recent_transactions=con.execute("SELECT t.*,u.email FROM transactions t JOIN users u ON u.id=t.user_id ORDER BY t.created_at DESC LIMIT 30").fetchall()
        all_tickets=con.execute("SELECT t.*,u.email FROM tickets t JOIN users u ON u.id=t.user_id ORDER BY t.created_at DESC LIMIT 30").fetchall()
        services_rows=con.execute("SELECT s.*,u.email,p.name plan_name,p.ram,p.disk,p.cpu,p.price FROM servers s JOIN users u ON u.id=s.user_id JOIN plans p ON p.id=s.plan_id ORDER BY s.created_at DESC LIMIT 50").fetchall()
    return {"stats":{"users":users,"services":services,"running":running,"revenue":revenue,"open_tickets":open_tickets},
            "users":[dict(x) for x in recent_users],"transactions":[dict(x) for x in recent_transactions],
            "tickets":[dict(x) for x in all_tickets],"servers":[{**server_public(x),"email":x["email"]} for x in services_rows]}


@app.post("/api/admin/balance")
def admin_adjust_balance(body: BalanceAdjustIn,admin: sqlite3.Row=Depends(admin_user)):
    with DB_LOCK, db() as con:
        con.execute("BEGIN IMMEDIATE")
        target=con.execute("SELECT * FROM users WHERE id=?",(body.user_id,)).fetchone()
        if not target: raise HTTPException(404,"Пользователь не найден.")
        if target["balance"]+body.amount<0: raise HTTPException(400,"Баланс не может быть отрицательным.")
        con.execute("UPDATE users SET balance=balance+? WHERE id=?",(body.amount,body.user_id))
        tx(con,body.user_id,"admin_adjustment",body.amount,"Администратор: "+body.reason.strip())
        con.commit()
    return {"ok":True}


@app.post("/api/admin/tickets/{ticket_id}/reply")
def admin_reply(ticket_id: str,body: MessageIn,admin: sqlite3.Row=Depends(admin_user)):
    with DB_LOCK, db() as con:
        ticket=con.execute("SELECT * FROM tickets WHERE id=?",(ticket_id,)).fetchone()
        if not ticket: raise HTTPException(404,"Тикет не найден.")
        con.execute("INSERT INTO ticket_messages(id,ticket_id,sender,message,created_at) VALUES(?,?,?,?,?)",(str(uuid.uuid4()),ticket_id,"admin",body.message.strip(),now_iso()))
        con.execute("UPDATE tickets SET status='answered' WHERE id=?",(ticket_id,));con.commit()
    return {"ok":True}


@app.post("/api/admin/tickets/{ticket_id}/close")
def admin_close_ticket(ticket_id: str,admin: sqlite3.Row=Depends(admin_user)):
    with DB_LOCK, db() as con:
        cur=con.execute("UPDATE tickets SET status='closed' WHERE id=?",(ticket_id,));con.commit()
        if not cur.rowcount: raise HTTPException(404,"Тикет не найден.")
    return {"ok":True}


@app.post("/api/admin/servers/{server_id}/suspend")
def admin_suspend_server(server_id: str,admin: sqlite3.Row=Depends(admin_user)):
    stop_process(server_id)
    with DB_LOCK, db() as con:
        cur=con.execute("UPDATE servers SET status='suspended' WHERE id=?",(server_id,));con.commit()
        if not cur.rowcount: raise HTTPException(404,"Сервер не найден.")
    return {"ok":True}




# Authenticated file editor helpers for per-user server instances.
@app.get("/api/servers/{server_id}/files/read")
def read_instance_file(server_id: str, path: str, user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con: get_owned_server(con,user["id"],server_id)
    base=safe_instance_dir(server_id); target=(base/path).resolve()
    if target==base or base not in target.parents or not target.is_file() or target.is_symlink():
        raise HTTPException(404,"Файл не найден.")
    if target.stat().st_size>512_000: raise HTTPException(413,"Файл больше 512 КБ.")
    try: content=target.read_text(encoding="utf-8")
    except UnicodeDecodeError: raise HTTPException(415,"Файл не является UTF-8 текстом.")
    return {"path":path,"content":content}


@app.put("/api/servers/{server_id}/files/write")
def write_instance_file(server_id: str, body: dict, user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con: require_server_operator(con,user["id"],server_id)
    rel=str(body.get("path","")); content=str(body.get("content",""))
    if not rel or len(rel)>240 or len(content)>512_000: raise HTTPException(400,"Проверьте путь и размер текста.")
    base=safe_instance_dir(server_id); target=(base/rel).resolve()
    if target==base or base not in target.parents: raise HTTPException(400,"Недопустимый путь.")
    target.parent.mkdir(parents=True,exist_ok=True)
    if target.exists() and target.is_dir(): raise HTTPException(400,"Указан путь к папке.")
    target.write_text(content,encoding="utf-8")
    with DB_LOCK, db() as con:
        record_activity(con, server_id, user["username"], "file_saved", rel)
        con.commit()
    return {"ok":True}


@app.post("/api/servers/{server_id}/files/mkdir")
def create_instance_folder(server_id: str, body: dict, user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con: require_server_operator(con,user["id"],server_id)
    rel=str(body.get("path","")); base=safe_instance_dir(server_id); target=(base/rel).resolve()
    if not rel or target==base or base not in target.parents: raise HTTPException(400,"Недопустимый путь.")
    target.mkdir(parents=True,exist_ok=False)
    with DB_LOCK, db() as con:
        record_activity(con, server_id, user["username"], "folder_created", rel)
        con.commit()
    return {"ok":True}


@app.delete("/api/servers/{server_id}/files")
def delete_instance_file(server_id: str, path: str, user: sqlite3.Row=Depends(current_user)):
    with DB_LOCK, db() as con: require_server_operator(con,user["id"],server_id)
    base=safe_instance_dir(server_id); target=(base/path).resolve()
    if target==base or base not in target.parents or not target.exists() or target.is_symlink():
        raise HTTPException(404,"Файл не найден.")
    if target.is_dir(): shutil.rmtree(target)
    else: target.unlink()
    with DB_LOCK, db() as con:
        record_activity(con, server_id, user["username"], "file_deleted", path)
        con.commit()
    return {"ok":True}


def _file_target(server_id: str, rel: str, *, allow_root: bool = False) -> tuple[Path, Path]:
    base = safe_instance_dir(server_id).resolve()
    if not rel or not str(rel).strip():
        if allow_root:
            return base, base
        raise HTTPException(400, "Укажите путь к файлу.")
    raw = Path(str(rel).replace("\\", "/"))
    if raw.is_absolute() or any(part in {"", ".", ".."} for part in raw.parts):
        raise HTTPException(400, "Недопустимый путь.")
    candidate = base / raw
    cursor = base
    for part in raw.parts:
        cursor = cursor / part
        if cursor.is_symlink():
            raise HTTPException(400, "Символические ссылки запрещены.")
    target = candidate.resolve()
    if target == base and not allow_root or base not in target.parents and target != base:
        raise HTTPException(400, "Недопустимый путь.")
    return base, target


def _trash_dir(server_id: str) -> Path:
    folder = safe_instance_dir(server_id) / ".gamehost-trash"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _purge_expired_trash(server_id: str) -> None:
    folder = _trash_dir(server_id)
    cutoff = datetime.now(timezone.utc) - timedelta(days=7)
    for meta in folder.glob("*/meta.json"):
        try:
            data = json.loads(meta.read_text(encoding="utf-8"))
            deleted = datetime.fromisoformat(data["deleted_at"])
            if deleted.tzinfo is None:
                deleted = deleted.replace(tzinfo=timezone.utc)
            if deleted < cutoff:
                shutil.rmtree(meta.parent, ignore_errors=True)
        except Exception:
            # Malformed metadata is kept for manual inspection rather than deleting user data.
            continue


class FilePathIn(BaseModel):
    path: str = Field(min_length=1, max_length=500)


class FileRenameIn(BaseModel):
    path: str = Field(min_length=1, max_length=500)
    new_name: str = Field(min_length=1, max_length=180)


class FileMoveIn(BaseModel):
    path: str = Field(min_length=1, max_length=500)
    destination: str = Field(default="", max_length=500)


@app.get("/api/servers/{server_id}/files/trash")
def list_file_trash(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        get_owned_server(con, user["id"], server_id)
    _purge_expired_trash(server_id)
    folder = _trash_dir(server_id)
    rows = []
    for meta in folder.glob("*/meta.json"):
        try:
            item = json.loads(meta.read_text(encoding="utf-8"))
            item["id"] = meta.parent.name
            deleted = datetime.fromisoformat(item["deleted_at"])
            if deleted.tzinfo is None:
                deleted = deleted.replace(tzinfo=timezone.utc)
            item["expires_at"] = (deleted + timedelta(days=7)).isoformat()
            rows.append(item)
        except Exception:
            continue
    rows.sort(key=lambda x: x.get("deleted_at", ""), reverse=True)
    return {"items": rows, "retention_days": 7}


@app.post("/api/servers/{server_id}/files/trash")
def move_file_to_trash(server_id: str, data: FilePathIn, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_operator(con, user["id"], server_id)
    base, target = _file_target(server_id, data.path)
    if not target.exists() or target == base / ".gamehost-trash":
        raise HTTPException(404, "Файл или папка не найдены.")
    trash_id = uuid.uuid4().hex
    bucket = _trash_dir(server_id) / trash_id
    bucket.mkdir(parents=True, exist_ok=False)
    original = str(target.relative_to(base)).replace("\\", "/")
    try:
        shutil.move(str(target), str(bucket / "payload"))
        meta = {"name": target.name, "original_path": original, "deleted_at": now_iso(),
                "is_directory": (bucket / "payload").is_dir()}
        (bucket / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    except Exception:
        shutil.rmtree(bucket, ignore_errors=True)
        raise
    with DB_LOCK, db() as con:
        record_activity(con, server_id, user["username"], "file_trashed", original)
        con.commit()
    return {"ok": True, "id": trash_id, "retention_days": 7}


@app.post("/api/servers/{server_id}/files/trash/{trash_id}/restore")
def restore_file_from_trash(server_id: str, trash_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_operator(con, user["id"], server_id)
    bucket = _trash_dir(server_id) / trash_id
    meta_path = bucket / "meta.json"
    if not meta_path.is_file():
        raise HTTPException(404, "Элемент корзины не найден.")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    base, destination = _file_target(server_id, meta["original_path"])
    if destination.exists():
        raise HTTPException(409, "По исходному пути уже существует файл или папка. Сначала переименуйте или переместите его.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(bucket / "payload"), str(destination))
    shutil.rmtree(bucket, ignore_errors=True)
    with DB_LOCK, db() as con:
        record_activity(con, server_id, user["username"], "file_restored", meta["original_path"])
        con.commit()
    return {"ok": True}


@app.delete("/api/servers/{server_id}/files/trash/{trash_id}")
def permanently_delete_trashed_file(server_id: str, trash_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_operator(con, user["id"], server_id)
    bucket = _trash_dir(server_id) / trash_id
    if not (bucket / "meta.json").is_file():
        raise HTTPException(404, "Элемент корзины не найден.")
    shutil.rmtree(bucket, ignore_errors=True)
    return {"ok": True}


@app.post("/api/servers/{server_id}/files/rename")
def rename_server_file(server_id: str, data: FileRenameIn, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_operator(con, user["id"], server_id)
    base, source = _file_target(server_id, data.path)
    new_name = Path(data.new_name).name.strip()
    if not new_name or new_name in {".", ".."} or "/" in data.new_name or "\\" in data.new_name:
        raise HTTPException(400, "Недопустимое новое имя.")
    destination = source.with_name(new_name)
    if destination.exists():
        raise HTTPException(409, "Файл с таким именем уже существует.")
    source.rename(destination)
    return {"ok": True, "name": new_name}


@app.post("/api/servers/{server_id}/files/move")
def move_server_file(server_id: str, data: FileMoveIn, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_operator(con, user["id"], server_id)
    base, source = _file_target(server_id, data.path)
    _, dest_dir = _file_target(server_id, data.destination, allow_root=True)
    if not source.exists() or not dest_dir.is_dir():
        raise HTTPException(404, "Источник или папка назначения не найдены.")
    if source.is_dir() and (dest_dir == source or source in dest_dir.parents):
        raise HTTPException(400, "Нельзя переместить папку внутрь самой себя.")
    destination = dest_dir / source.name
    if destination.exists():
        raise HTTPException(409, "В папке назначения уже есть элемент с таким именем.")
    shutil.move(str(source), str(destination))
    return {"ok": True, "path": str(destination.relative_to(base)).replace("\\", "/")}


@app.post("/api/servers/{server_id}/files/archive")
def archive_server_file(server_id: str, data: FilePathIn, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_operator(con, user["id"], server_id)
    base, source = _file_target(server_id, data.path)
    if not source.exists() or not (source.is_file() or source.is_dir()):
        raise HTTPException(404, "Файл или папка не найдены.")
    archive_name = source.name + ".tar.gz"
    destination = source.with_name(archive_name)
    if destination.exists():
        raise HTTPException(409, f"{archive_name} уже существует.")
    try:
        with tarfile.open(destination, "w:gz") as archive:
            archive.add(source, arcname=source.name, recursive=True)
    except Exception as exc:
        destination.unlink(missing_ok=True)
        raise HTTPException(500, f"Не удалось создать архив: {exc}")
    return {"ok": True, "filename": archive_name, "size": destination.stat().st_size}


# Extended server-panel API: schedules, local databases, team access, ports,
# startup configuration and audit activity.

class ScheduleIn(BaseModel):
    name: str = Field(min_length=2, max_length=48)
    action: str
    schedule_type: str
    run_at: Optional[str] = None
    time_of_day: Optional[str] = None
    interval_minutes: Optional[int] = None


class ServerSettingsIn(BaseModel):
    name: str = Field(min_length=2, max_length=32)


class StartupIn(BaseModel):
    # Startup memory and environment values are managed by the panel, not user-edited.
    startup_profile: str = Field(default="normal", min_length=5, max_length=6)


class InviteUserIn(BaseModel):
    email: str = Field(min_length=5, max_length=160)
    role: str = "operator"


class PortIn(BaseModel):
    protocol: str = "tcp"


def require_server_operator(con: sqlite3.Connection, user_id: str, server_id: str) -> sqlite3.Row:
    srv = get_owned_server(con, user_id, server_id)
    owner = con.execute("SELECT user_id FROM servers WHERE id=?", (server_id,)).fetchone()
    if owner and owner["user_id"] == user_id:
        return srv
    member = con.execute("SELECT role FROM server_users WHERE server_id=? AND user_id=?", (server_id, user_id)).fetchone()
    if not member or member["role"] != "operator":
        raise HTTPException(403, "Для этого действия нужны права оператора.")
    return srv


def _server_heap_mb(ram_gb: int) -> int:
    """Reserve host/container overhead automatically; never expose raw heap editing in Startup."""
    total_mb = max(1024, int(ram_gb) * 1024)
    if total_mb <= 1024:
        reserve_mb = 512
    elif total_mb <= 4096:
        reserve_mb = 1024
    else:
        reserve_mb = 1536
    return max(512, total_mb - reserve_mb)


AIKAR_FLAGS = [
    "-XX:+UseG1GC",
    "-XX:+ParallelRefProcEnabled",
    "-XX:MaxGCPauseMillis=200",
    "-XX:+UnlockExperimentalVMOptions",
    "-XX:+DisableExplicitGC",
    "-XX:+AlwaysPreTouch",
    "-XX:G1NewSizePercent=30",
    "-XX:G1MaxNewSizePercent=40",
    "-XX:G1HeapRegionSize=8M",
    "-XX:G1ReservePercent=20",
    "-XX:G1HeapWastePercent=5",
    "-XX:G1MixedGCCountTarget=4",
    "-XX:InitiatingHeapOccupancyPercent=15",
    "-XX:G1MixedGCLiveThresholdPercent=90",
    "-XX:G1RSetUpdatingPauseTimePercent=5",
    "-XX:SurvivorRatio=32",
    "-XX:+PerfDisableSharedMem",
    "-XX:MaxTenuringThreshold=1",
    "-Dusing.aikars.flags=https://mcflags.emc.gs",
    "-Daikars.new.flags=true",
]


def _startup_command(profile: str, memory_mb: int, jar_name: str = "server.jar", java_version: Optional[int] = None) -> list[str]:
    profile = profile if profile in {"normal", "aikar"} else "normal"
    if profile == "aikar":
        # Compact object headers are only available in newer JVMs; keep older Java compatible.
        flags = list(AIKAR_FLAGS)
        if java_version is not None and java_version >= 24:
            flags.insert(0, "-XX:+UseCompactObjectHeaders")
        return ["java", f"-Xms{memory_mb}M", f"-Xmx{memory_mb}M", *flags, "-jar", jar_name, "nogui"]
    return ["java", f"-Xms{min(1024, memory_mb)}M", f"-Xmx{memory_mb}M", "-jar", jar_name, "nogui"]


def _safe_startup_config(con: sqlite3.Connection, server_id: str, ram_gb: int) -> dict:
    row = con.execute("SELECT * FROM server_startup WHERE server_id=?", (server_id,)).fetchone()
    profile = (row["startup_profile"] if row and "startup_profile" in row.keys() else "normal")
    if profile not in {"normal", "aikar"}:
        profile = "normal"
    return {
        "minecraft_version": row["minecraft_version"] if row else "1.21.1",
        "server_jar": "server.jar",
        "memory_mb": _server_heap_mb(ram_gb),
        "startup_profile": profile,
    }


def launch_local_server(server_id: str, srv: sqlite3.Row, accept_eula: bool = False) -> subprocess.Popen:
    if "install_status" in srv.keys() and srv["install_status"] == "installing":
        raise HTTPException(409, "Ядро сервера ещё устанавливается. Подождите завершения загрузки.")
    if "install_status" in srv.keys() and srv["install_status"] == "error":
        raise HTTPException(400, "Не удалось установить ядро: " + (srv["install_error"] or "ошибка загрузки") + ". Повторите установку в консоли.")
    if process_running(server_id):
        return PROCESSES[server_id]["proc"]
    runtime_java = java_runtime_version()
    if runtime_java is None:
        raise HTTPException(400, "Java не найдена. Установите Java нужной версии.")
    required_java = required_java_for_minecraft(str(srv["minecraft_version"]) if "minecraft_version" in srv.keys() else "1.21.4")
    if runtime_java < required_java:
        raise HTTPException(400, f"Для Minecraft {srv['minecraft_version']} нужна Java {required_java} или новее. Сейчас установлена Java {runtime_java}.")
    instance = safe_instance_dir(server_id)
    instance.mkdir(parents=True, exist_ok=True)
    eula_file = instance / "eula.txt"
    if accept_eula:
        eula_file.write_text("eula=true\n", encoding="utf-8")
    elif not eula_file.exists() or "eula=true" not in eula_file.read_text(encoding="utf-8", errors="ignore").lower():
        raise HTTPException(400, "Для запланированного запуска сначала вручную примите Minecraft EULA в панели.")

    with DB_LOCK, db() as con:
        cfg = _safe_startup_config(con, server_id, int(srv["ram"]))
    jar_name = Path(cfg["server_jar"]).name
    if jar_name != cfg["server_jar"] or not jar_name.lower().endswith(".jar"):
        raise HTTPException(400, "Имя server JAR должно быть простым именем файла с расширением .jar.")
    jar_target = instance / jar_name
    if not jar_target.exists() and jar_name == "server.jar" and (TEMPLATE_DIR / "server.jar").is_file():
        shutil.copy2(TEMPLATE_DIR / "server.jar", jar_target)
    if not jar_target.is_file():
        raise HTTPException(400, f"Не найден {jar_name}. Загрузите JAR через файловый менеджер.")

    memory_mb = _server_heap_mb(int(srv["ram"]))
    cmd = _startup_command(cfg["startup_profile"], memory_mb, str(jar_target), runtime_java)
    try:
        with PROCESS_LOCK:
            if process_running(server_id):
                return PROCESSES[server_id]["proc"]
            proc = subprocess.Popen(cmd, cwd=instance, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                                   bufsize=1, env=os.environ.copy())
            PROCESSES[server_id] = {"proc": proc, "started_at": time.time()}
            LOGS.setdefault(server_id, []).append(f"[GameHost] Запуск PID {proc.pid} · профиль {cfg['startup_profile']} · heap {memory_mb} MB · порт {srv['port']}\n")
            threading.Thread(target=read_process_output, args=(server_id, proc), daemon=True).start()
    except OSError as exc:
        raise HTTPException(500, f"Не удалось запустить Java: {exc}")
    with DB_LOCK, db() as con:
        con.execute("UPDATE servers SET status='active' WHERE id=?", (server_id,))
        record_activity(con, server_id, "GameHost", "server_started", f"PID {proc.pid}")
        con.commit()
    return proc


@app.get("/api/servers/{server_id}/settings")
def get_server_settings(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        srv = get_owned_server(con, user["id"], server_id)
        return {"id": server_id, "name": srv["name"], "description": srv["description"],
                "auto_renew": bool(srv["auto_renew"]), "port": srv["port"]}


@app.patch("/api/servers/{server_id}/settings")
def patch_server_settings(server_id: str, body: ServerSettingsIn, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        con.execute("UPDATE servers SET name=? WHERE id=?", (body.name.strip(), server_id))
        record_activity(con, server_id, user["username"], "settings_updated", "Название сервера")
        con.commit()
    return {"ok": True}


@app.get("/api/servers/{server_id}/startup")
def get_server_startup(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        srv = get_owned_server(con, user["id"], server_id)
        cfg = _safe_startup_config(con, server_id, int(srv["ram"]))
        core_row = con.execute("SELECT core,minecraft_version,install_status,install_error FROM servers WHERE id=?", (server_id,)).fetchone()
    cfg["core"] = core_row["core"] if core_row else "paper"
    cfg["minecraft_version"] = core_row["minecraft_version"] if core_row else cfg["minecraft_version"]
    cfg["install_status"] = core_row["install_status"] if core_row else "pending"
    cfg["install_error"] = core_row["install_error"] if core_row else ""
    cfg["ram_gb"] = int(srv["ram"])
    cfg["command_previews"] = {
        "normal": " ".join(_startup_command("normal", cfg["memory_mb"], "server.jar", java_runtime_version())),
        "aikar": " ".join(_startup_command("aikar", cfg["memory_mb"], "server.jar", java_runtime_version())),
    }
    cfg["command_preview"] = cfg["command_previews"][cfg["startup_profile"]]
    return cfg


@app.put("/api/servers/{server_id}/startup")
def patch_server_startup(server_id: str, body: StartupIn, user: sqlite3.Row = Depends(current_user)):
    if body.startup_profile not in {"normal", "aikar"}:
        raise HTTPException(400, "Выберите обычный или ускоренный Aikar запуск.")
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        srv = con.execute("SELECT s.minecraft_version,p.ram FROM servers s JOIN plans p ON p.id=s.plan_id WHERE s.id=?", (server_id,)).fetchone()
        if not srv:
            raise HTTPException(404, "Сервер не найден.")
        memory_mb = _server_heap_mb(int(srv["ram"]))
        con.execute("""INSERT INTO server_startup(server_id,minecraft_version,server_jar,memory_mb,variables_json,startup_profile,updated_at)
                      VALUES(?,?, 'server.jar', ?, '{}', ?, ?)
                      ON CONFLICT(server_id) DO UPDATE SET memory_mb=excluded.memory_mb,
                      startup_profile=excluded.startup_profile,updated_at=excluded.updated_at""",
                    (server_id, srv["minecraft_version"], memory_mb, body.startup_profile, now_iso()))
        record_activity(con, server_id, user["username"], "startup_updated", f"Профиль запуска: {body.startup_profile}; heap {memory_mb} MB")
        con.commit()
    return {"ok": True, "startup_profile": body.startup_profile, "memory_mb": memory_mb}


@app.get("/api/servers/{server_id}/databases")
def list_server_databases(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        get_owned_server(con, user["id"], server_id)
        rows = con.execute("SELECT * FROM server_databases WHERE server_id=? ORDER BY created_at DESC", (server_id,)).fetchall()
    return [{"id": r["id"], "name": r["name"], "engine": "SQLite", "filename": r["filename"], "created_at": r["created_at"]} for r in rows]


@app.post("/api/servers/{server_id}/databases")
def create_server_database(server_id: str, body: dict, user: sqlite3.Row = Depends(current_user)):
    name = str(body.get("name", "")).strip()
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{1,30}", name):
        raise HTTPException(400, "Название базы: 2–31 символ, латиница, цифры и _.")
    with DB_LOCK, db() as con:
        srv = get_owned_server(con, user["id"], server_id)
        require_server_owner(con, user["id"], server_id)
        if PLAN_FEATURES.get(srv["plan_id"], {}).get("databases") == 0:
            raise HTTPException(403, "В тарифе Free базы данных не включены.")
        if con.execute("SELECT 1 FROM server_databases WHERE server_id=? AND name=?", (server_id, name)).fetchone():
            raise HTTPException(409, "База с таким названием уже существует.")
        db_id = str(uuid.uuid4())
        filename = f"database-{db_id[:8]}.sqlite3"
        folder = safe_instance_dir(server_id) / "databases"
        folder.mkdir(parents=True, exist_ok=True)
        sqlite_path = folder / filename
        with sqlite3.connect(sqlite_path) as local_db:
            local_db.execute("PRAGMA journal_mode=DELETE")
            local_db.execute("CREATE TABLE IF NOT EXISTS _gamehost_info (created_at TEXT NOT NULL)")
            local_db.execute("INSERT INTO _gamehost_info(created_at) VALUES(?)", (now_iso(),))
        con.execute("INSERT INTO server_databases(id,server_id,name,filename,created_at) VALUES(?,?,?,?,?)", (db_id, server_id, name, filename, now_iso()))
        record_activity(con, server_id, user["username"], "database_created", name)
        con.commit()
    return {"ok": True, "id": db_id, "name": name, "engine": "SQLite", "filename": filename,
            "note": "Создана локальная SQLite-база. Сетевой MySQL endpoint в local demo не предоставляется."}


@app.get("/api/servers/{server_id}/databases/{database_id}/download")
def download_server_database(server_id: str, database_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        row = con.execute("SELECT * FROM server_databases WHERE id=? AND server_id=?", (database_id, server_id)).fetchone()
    if not row:
        raise HTTPException(404, "База данных не найдена.")
    folder = (safe_instance_dir(server_id) / "databases").resolve()
    path = (folder / row["filename"]).resolve()
    if folder not in path.parents or not path.is_file() or path.is_symlink():
        raise HTTPException(404, "Файл базы данных не найден.")
    return FileResponse(path, filename=f"{row['name']}.sqlite3", media_type="application/vnd.sqlite3")


@app.delete("/api/servers/{server_id}/databases/{database_id}")
def delete_server_database(server_id: str, database_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        row = con.execute("SELECT * FROM server_databases WHERE id=? AND server_id=?", (database_id, server_id)).fetchone()
        if not row:
            raise HTTPException(404, "База данных не найдена.")
        path = safe_instance_dir(server_id) / "databases" / row["filename"]
        path.unlink(missing_ok=True)
        Path(str(path) + "-wal").unlink(missing_ok=True)
        Path(str(path) + "-shm").unlink(missing_ok=True)
        con.execute("DELETE FROM server_databases WHERE id=?", (database_id,))
        record_activity(con, server_id, user["username"], "database_deleted", row["name"])
        con.commit()
    return {"ok": True}


@app.get("/api/servers/{server_id}/schedules")
def list_server_schedules(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        get_owned_server(con, user["id"], server_id)
        rows = con.execute("SELECT * FROM server_schedules WHERE server_id=? ORDER BY created_at DESC", (server_id,)).fetchall()
    return [dict(r) for r in rows]


def _parse_schedule_datetime(raw: str) -> datetime:
    try:
        value = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(400, "Укажите корректную дату и время.")
    if value.tzinfo is None:
        value = value.astimezone()
    return value.astimezone(timezone.utc)


@app.post("/api/servers/{server_id}/schedules")
def create_server_schedule(server_id: str, body: ScheduleIn, user: sqlite3.Row = Depends(current_user)):
    if body.action not in {"start", "stop", "restart"}:
        raise HTTPException(400, "Действие должно быть start, stop или restart.")
    if body.schedule_type not in {"once", "daily", "interval"}:
        raise HTTPException(400, "Тип расписания должен быть once, daily или interval.")
    now = datetime.now(timezone.utc)
    time_of_day = None
    interval = None
    if body.schedule_type == "once":
        if not body.run_at:
            raise HTTPException(400, "Для разового запуска укажите дату и время.")
        next_run = _parse_schedule_datetime(body.run_at)
        if next_run <= now:
            raise HTTPException(400, "Время запуска должно быть в будущем.")
    elif body.schedule_type == "daily":
        if not body.time_of_day or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", body.time_of_day):
            raise HTTPException(400, "Укажите ежедневное время в формате ЧЧ:ММ.")
        time_of_day = body.time_of_day
        local_now = datetime.now().astimezone()
        hour, minute = map(int, time_of_day.split(":"))
        candidate = local_now.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if candidate <= local_now:
            candidate += timedelta(days=1)
        next_run = candidate.astimezone(timezone.utc)
    else:
        interval = body.interval_minutes or 0
        if interval < 5 or interval > 10080:
            raise HTTPException(400, "Интервал должен быть от 5 минут до 7 дней.")
        next_run = now + timedelta(minutes=interval)
    schedule_id = str(uuid.uuid4())
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        con.execute("""INSERT INTO server_schedules(id,server_id,name,action,schedule_type,next_run_at,time_of_day,interval_minutes,enabled,created_at)
                      VALUES(?,?,?,?,?,?,?,?,1,?)""",
                    (schedule_id, server_id, body.name.strip(), body.action, body.schedule_type,
                     next_run.isoformat(timespec="seconds"), time_of_day, interval, now_iso()))
        record_activity(con, server_id, user["username"], "schedule_created", f"{body.name} · {body.action}")
        con.commit()
    return {"ok": True, "id": schedule_id, "next_run_at": next_run.isoformat(timespec="seconds")}


@app.patch("/api/servers/{server_id}/schedules/{schedule_id}")
def toggle_server_schedule(server_id: str, schedule_id: str, body: dict, user: sqlite3.Row = Depends(current_user)):
    enabled = bool(body.get("enabled"))
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        cur = con.execute("UPDATE server_schedules SET enabled=? WHERE id=? AND server_id=?", (int(enabled), schedule_id, server_id))
        if not cur.rowcount:
            raise HTTPException(404, "Расписание не найдено.")
        record_activity(con, server_id, user["username"], "schedule_toggled", f"{schedule_id}: {'on' if enabled else 'off'}")
        con.commit()
    return {"ok": True, "enabled": enabled}


@app.delete("/api/servers/{server_id}/schedules/{schedule_id}")
def delete_server_schedule(server_id: str, schedule_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        cur = con.execute("DELETE FROM server_schedules WHERE id=? AND server_id=?", (schedule_id, server_id))
        if not cur.rowcount:
            raise HTTPException(404, "Расписание не найдено.")
        record_activity(con, server_id, user["username"], "schedule_deleted", schedule_id)
        con.commit()
    return {"ok": True}


def _execute_scheduled_action(server_id: str, action: str) -> str:
    with DB_LOCK, db() as con:
        row = con.execute("SELECT s.*,p.ram,p.cpu,p.disk,p.price,p.name AS plan_name FROM servers s JOIN plans p ON p.id=s.plan_id WHERE s.id=?", (server_id,)).fetchone()
    if not row:
        raise RuntimeError("Сервер не найден")
    if action == "stop":
        message = stop_process(server_id)
        with DB_LOCK, db() as con:
            con.execute("UPDATE servers SET status='stopped' WHERE id=? AND status!='cancelled'", (server_id,))
            record_activity(con, server_id, "Scheduler", "scheduled_stop", message)
            con.commit()
        return message
    if action == "restart":
        stop_process(server_id)
        time.sleep(1)
    proc = launch_local_server(server_id, row, accept_eula=False)
    with DB_LOCK, db() as con:
        record_activity(con, server_id, "Scheduler", "scheduled_" + action, f"PID {proc.pid}")
        con.commit()
    return f"{action}: PID {proc.pid}"


def _schedule_worker() -> None:
    while True:
        try:
            now = datetime.now(timezone.utc)
            with DB_LOCK, db() as con:
                due = con.execute("SELECT * FROM server_schedules WHERE enabled=1 AND next_run_at<=? ORDER BY next_run_at LIMIT 50",
                                  (now.isoformat(timespec="seconds"),)).fetchall()
                for item in due:
                    if item["schedule_type"] == "once":
                        con.execute("UPDATE server_schedules SET enabled=0,last_run_at=? WHERE id=?", (now_iso(), item["id"]))
                    elif item["schedule_type"] == "interval":
                        nxt = now + timedelta(minutes=int(item["interval_minutes"] or 60))
                        con.execute("UPDATE server_schedules SET next_run_at=?,last_run_at=? WHERE id=?",
                                    (nxt.isoformat(timespec="seconds"), now_iso(), item["id"]))
                    else:
                        local_now = datetime.now().astimezone()
                        hour, minute = map(int, item["time_of_day"].split(":"))
                        nxt = (local_now + timedelta(days=1)).replace(hour=hour, minute=minute, second=0, microsecond=0).astimezone(timezone.utc)
                        con.execute("UPDATE server_schedules SET next_run_at=?,last_run_at=? WHERE id=?",
                                    (nxt.isoformat(timespec="seconds"), now_iso(), item["id"]))
                con.commit()
            for item in due:
                try:
                    result = _execute_scheduled_action(item["server_id"], item["action"])
                    append_log(item["server_id"], f"[Scheduler] {item['name']}: {result}")
                except Exception as exc:
                    append_log(item["server_id"], f"[Scheduler] {item['name']}: ОШИБКА: {exc}")
                    with DB_LOCK, db() as con:
                        record_activity(con, item["server_id"], "Scheduler", "schedule_failed", str(exc))
                        con.commit()
        except Exception:
            pass
        time.sleep(5)


@app.on_event("startup")
def start_gamehost_scheduler():
    thread = threading.Thread(target=_schedule_worker, name="gamehost-scheduler", daemon=True)
    thread.start()


@app.get("/api/servers/{server_id}/users")
def list_server_users(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        owner = con.execute("SELECT u.id,u.email,u.username,'owner' role,s.created_at FROM servers s JOIN users u ON u.id=s.user_id WHERE s.id=?", (server_id,)).fetchone()
        members = con.execute("SELECT u.id,u.email,u.username,su.role,su.created_at FROM server_users su JOIN users u ON u.id=su.user_id WHERE su.server_id=? ORDER BY su.created_at", (server_id,)).fetchall()
    return [dict(owner)] + [dict(r) for r in members]


@app.post("/api/servers/{server_id}/users")
def invite_server_user(server_id: str, body: InviteUserIn, user: sqlite3.Row = Depends(current_user)):
    email = body.email.strip().lower()
    role = body.role if body.role in {"operator", "viewer"} else "operator"
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        target = con.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()
        if not target:
            raise HTTPException(404, "Сначала пользователь должен зарегистрироваться в GameHost.")
        if target["id"] == user["id"]:
            raise HTTPException(400, "Вы уже владелец этого сервера.")
        try:
            con.execute("INSERT INTO server_users(id,server_id,user_id,role,created_at) VALUES(?,?,?,?,?)",
                        (str(uuid.uuid4()), server_id, target["id"], role, now_iso()))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Пользователь уже добавлен.")
        record_activity(con, server_id, user["username"], "user_invited", f"{email} · {role}")
        con.commit()
    return {"ok": True, "email": email, "role": role}


@app.delete("/api/servers/{server_id}/users/{member_id}")
def remove_server_user(server_id: str, member_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        cur = con.execute("DELETE FROM server_users WHERE server_id=? AND user_id=?", (server_id, member_id))
        if not cur.rowcount:
            raise HTTPException(404, "Участник не найден.")
        record_activity(con, server_id, user["username"], "user_removed", member_id)
        con.commit()
    return {"ok": True}


@app.get("/api/servers/{server_id}/network/ports")
def list_server_ports(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        srv = get_owned_server(con, user["id"], server_id)
        rows = con.execute("SELECT * FROM server_ports WHERE server_id=? ORDER BY port", (server_id,)).fetchall()
    return [{"id": "primary", "port": srv["port"], "protocol": "tcp", "primary": True}] + [
        {"id": r["id"], "port": r["port"], "protocol": r["protocol"], "primary": False} for r in rows]


@app.post("/api/servers/{server_id}/network/ports")
def create_server_port(server_id: str, body: PortIn, user: sqlite3.Row = Depends(current_user)):
    protocol = body.protocol.lower()
    if protocol not in {"tcp", "udp"}:
        raise HTTPException(400, "Протокол должен быть TCP или UDP.")
    with DB_LOCK, db() as con:
        srv = get_owned_server(con, user["id"], server_id)
        require_server_owner(con, user["id"], server_id)
        port_limit = PLAN_FEATURES.get(srv["plan_id"], {}).get("extra_ports")
        if port_limit == 0:
            raise HTTPException(403, "В тарифе Free дополнительные порты не включены. Основной игровой порт продолжает работать.")
        if port_limit is not None:
            current_ports = con.execute("SELECT COUNT(*) n FROM server_ports WHERE server_id=?", (server_id,)).fetchone()["n"]
            if current_ports >= port_limit:
                raise HTTPException(403, "Лимит дополнительных портов по тарифу исчерпан.")
        used = {r[0] for r in con.execute("SELECT port FROM servers UNION SELECT port FROM server_ports").fetchall()}
        port = next((n for n in range(26566, 30001) if n not in used), None)
        if port is None:
            raise HTTPException(503, "Свободные дополнительные порты закончились.")
        port_id = str(uuid.uuid4())
        con.execute("INSERT INTO server_ports(id,server_id,port,protocol,created_at) VALUES(?,?,?,?,?)", (port_id, server_id, port, protocol, now_iso()))
        record_activity(con, server_id, user["username"], "port_allocated", f"{port}/{protocol.upper()}")
        con.commit()
    return {"ok": True, "id": port_id, "port": port, "protocol": protocol, "note": "Порт зарезервирован в панели; для внешнего доступа нужны firewall и проброс порта на VPS/роутере."}


@app.delete("/api/servers/{server_id}/network/ports/{port_id}")
def delete_server_port(server_id: str, port_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        require_server_owner(con, user["id"], server_id)
        row = con.execute("SELECT port,protocol FROM server_ports WHERE id=? AND server_id=?", (port_id, server_id)).fetchone()
        if not row:
            raise HTTPException(404, "Дополнительный порт не найден.")
        con.execute("DELETE FROM server_ports WHERE id=?", (port_id,))
        record_activity(con, server_id, user["username"], "port_released", f"{row['port']}/{row['protocol'].upper()}")
        con.commit()
    return {"ok": True}


@app.get("/api/servers/{server_id}/activity")
def list_server_activity(server_id: str, limit: int = 100, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        get_owned_server(con, user["id"], server_id)
        rows = con.execute("SELECT * FROM server_activity WHERE server_id=? ORDER BY created_at DESC LIMIT ?", (server_id, max(1, min(limit, 250)))).fetchall()
    return [dict(r) for r in rows]


@app.get("/api/servers/{server_id}/status")
def server_live_status(server_id: str, user: sqlite3.Row = Depends(current_user)):
    with DB_LOCK, db() as con:
        srv = get_owned_server(con, user["id"], server_id)
    running = process_running(server_id)
    item = PROCESSES.get(server_id)
    uptime = max(0, int(time.time() - item["started_at"])) if running and item else 0
    cpu_percent = memory_bytes = None
    if running and psutil is not None and item:
        try:
            process = psutil.Process(item["proc"].pid)
            cpu_percent = round(max(0.0, process.cpu_percent(interval=0.04)), 1)
            memory_bytes = int(process.memory_info().rss)
        except (psutil.Error, OSError, AttributeError):
            pass

    # Disk use is the real size of the server instance directory, cached briefly to avoid rescanning every poll.
    now = time.monotonic()
    cached = DISK_USAGE_CACHE.get(server_id)
    if cached and now - cached[0] < 8:
        disk_bytes = cached[1]
    else:
        base = safe_instance_dir(server_id)
        disk_bytes = 0
        if base.exists():
            for dirpath, _, filenames in os.walk(base):
                for filename in filenames:
                    try:
                        disk_bytes += (Path(dirpath) / filename).stat().st_size
                    except OSError:
                        continue
        DISK_USAGE_CACHE[server_id] = (now, disk_bytes)

    net_recv_rate = net_sent_rate = net_recv_total = net_sent_total = None
    network_scope = "Общий сетевой трафик компьютера/узла, не только Minecraft"
    if psutil is not None:
        try:
            counters = psutil.net_io_counters()
            current_time = time.monotonic()
            with NETWORK_METRICS_LOCK:
                previous = NETWORK_METRICS_LAST.copy()
                elapsed = current_time - previous["time"] if previous["time"] else 0
                if elapsed > 0 and previous["bytes_recv"] is not None:
                    net_recv_rate = round(max(0, counters.bytes_recv - previous["bytes_recv"]) / elapsed, 1)
                    net_sent_rate = round(max(0, counters.bytes_sent - previous["bytes_sent"]) / elapsed, 1)
                NETWORK_METRICS_LAST.update({"time": current_time, "bytes_sent": counters.bytes_sent, "bytes_recv": counters.bytes_recv})
            net_recv_total = int(counters.bytes_recv)
            net_sent_total = int(counters.bytes_sent)
        except (OSError, AttributeError):
            pass

    return {
        "status": "running" if running else "stopped", "uptime_seconds": uptime,
        "cpu_percent": cpu_percent, "cpu_limit_vcores": float(srv["cpu"]),
        "memory_bytes": memory_bytes, "memory_limit_bytes": int(srv["ram"]) * 1024**3,
        "disk_bytes": int(disk_bytes), "disk_limit_bytes": int(srv["disk"]) * 1024**3,
        "network_rx_bytes_per_sec": net_recv_rate, "network_tx_bytes_per_sec": net_sent_rate,
        "network_rx_total_bytes": net_recv_total, "network_tx_total_bytes": net_sent_total,
        "network_scope": network_scope,
        "metrics_available": psutil is not None,
        "note": "CPU и RAM измеряются для процесса Minecraft; диск — размер файлов инстанса; сеть — общий трафик узла." if psutil is not None else "Установите psutil из backend/requirements.txt для CPU/RAM/сети. Размер файлов на диске измеряется локально."
    }


def _trash_cleanup_worker() -> None:
    while True:
        try:
            if INSTANCES_DIR.exists():
                for instance in INSTANCES_DIR.iterdir():
                    if instance.is_dir() and not instance.is_symlink():
                        try:
                            _purge_expired_trash(instance.name)
                        except Exception:
                            continue
        except Exception:
            pass
        time.sleep(3600)


# A single backend process owns this cleanup loop; the provided systemd config uses one worker.
threading.Thread(target=_trash_cleanup_worker, name="gamehost-trash-cleanup", daemon=True).start()
