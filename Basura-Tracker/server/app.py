import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import sqlite3
from datetime import date, datetime, time, timedelta, timezone
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse


ROOT = Path(__file__).resolve().parents[1]
DATABASE = Path(os.environ.get("BASURA_DB_PATH", ROOT / "data" / "basura-tracker.sqlite3"))
SESSION_HOURS = 12
MAX_BODY_SIZE = 64 * 1024
WASTE_CATEGORIES = {"Biodegradable", "Non-biodegradable", "Recyclable", "Residual Waste", "Special Waste"}
REPORT_CATEGORIES = {
    "Missed Garbage Collection",
    "Overflowing Garbage Bin",
    "Illegal Dumping",
    "Improper Waste Disposal",
    "Other Waste-Related Concerns",
}
SCHEDULE_STATUSES = {"Not Started", "In Progress", "Collected", "Partially Collected", "Unable to Collect"}
REPORT_STATUSES = {"Submitted", "Under Review", "Assigned", "In Progress", "Resolved", "Unable to Resolve", "Rejected"}
ACCOUNTS = [
    {"id": "resident-1", "name": "Alex Rivera", "email": "resident@gmail.com", "password": "resident123", "role": "citizen", "barangay": "San Isidro", "purok": "Purok 1"},
    {"id": "official-1", "name": "Jamie Santos", "email": "admin@gmail.com", "password": "admin123", "role": "official", "barangay": "San Isidro", "purok": ""},
    {"id": "collector-1", "name": "Taylor Cruz", "email": "basura@gmail.com", "password": "basura123", "role": "collector", "barangay": "San Isidro", "purok": ""},
]


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def connect():
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DATABASE, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def password_hash(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 180_000)
    return salt.hex(), digest.hex()


def init_database():
    with connect() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
                password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL,
                barangay TEXT NOT NULL, purok TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS schedules (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES users(id),
                creator_role TEXT NOT NULL, barangay TEXT NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL,
                location TEXT NOT NULL, category TEXT NOT NULL, status TEXT NOT NULL,
                assigned_collector_id TEXT REFERENCES users(id), is_deleted INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS schedules_scope ON schedules(barangay, assigned_collector_id, is_deleted);
            CREATE TABLE IF NOT EXISTS reports (
                id TEXT PRIMARY KEY, citizen_id TEXT NOT NULL REFERENCES users(id), citizen_name TEXT NOT NULL,
                barangay TEXT NOT NULL, purok TEXT NOT NULL, category TEXT NOT NULL,
                description TEXT NOT NULL, location TEXT NOT NULL, status TEXT NOT NULL,
                remarks TEXT NOT NULL DEFAULT '', assigned_to TEXT REFERENCES users(id),
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS history (
                id TEXT PRIMARY KEY, schedule_id TEXT, report_id TEXT, actor TEXT NOT NULL,
                previous_status TEXT NOT NULL, status TEXT NOT NULL, remarks TEXT NOT NULL,
                at TEXT NOT NULL
            );
        """)
        for account in ACCOUNTS:
            salt, digest = password_hash(account["password"])
            db.execute("""
                INSERT OR IGNORE INTO users (id, name, email, password_salt, password_hash, role, barangay, purok)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (account["id"], account["name"], account["email"], salt, digest,
                  account["role"], account["barangay"], account["purok"]))
        db.execute("""
            INSERT OR IGNORE INTO schedules
            (id, title, created_by, creator_role, barangay, date, time, location, category, status,
             assigned_collector_id, is_deleted, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        """, ("schedule-1", "Purok 1 collection", "official-1", "official", "San Isidro",
              "2027-01-05", "08:00", "Purok 1", "Biodegradable", "Not Started", "collector-1",
              now_iso(), now_iso()))


def clean_text(value, label, maximum, minimum=1, optional=False):
    if not isinstance(value, str):
        raise ApiError(f"{label} must be text.")
    value = value.strip()
    if not optional and not value:
        raise ApiError(f"{label} is required.")
    if value and len(value) < minimum:
        raise ApiError(f"{label} must be at least {minimum} characters.")
    if len(value) > maximum:
        raise ApiError(f"{label} must be {maximum} characters or fewer.")
    return value


def validate_date(value):
    try:
        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
            raise ValueError()
    except ValueError:
        raise ApiError("Enter a valid collection date.") from None
    return value


def validate_time(value):
    try:
        if not isinstance(value, str) or time.fromisoformat(value).strftime("%H:%M") != value:
            raise ValueError()
    except ValueError:
        raise ApiError("Enter a valid time in 24-hour format.") from None
    return value


def check_fields(body, allowed):
    if not isinstance(body, dict) or set(body) - set(allowed):
        raise ApiError("The submitted data contains unsupported fields.")


def record_dict(row):
    record = dict(row)
    aliases = {
        "citizen_id": "citizenId",
        "citizen_name": "citizenName",
        "assigned_to": "assignedTo",
        "created_at": "createdAt",
        "updated_at": "updatedAt",
        "previous_status": "previousStatus",
        "schedule_id": "scheduleId",
        "report_id": "reportId",
    }
    for source, target in aliases.items():
        if source in record:
            record[target] = record[source]
    if "location" in record:
        record["purok"] = record["location"]
    if "assigned_collector_id" in record:
        record["assignedCollectorId"] = record["assigned_collector_id"]
    if "created_by" in record:
        record["createdBy"] = record["created_by"]
        record["creatorRole"] = record["creator_role"]
        record["createdAt"] = record["created_at"]
        record["updatedAt"] = record["updated_at"]
    return record


class TrackerHandler(BaseHTTPRequestHandler):
    server_version = "BasuraTracker/1.0"

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args))

    def send_json(self, payload, status=200, headers=None):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ApiError("Invalid request size.", 400) from None
        if length > MAX_BODY_SIZE:
            raise ApiError("Request is too large.", 413)
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise ApiError("The submitted data could not be read.", 400) from None
        if not isinstance(body, dict):
            raise ApiError("The submitted data is invalid.", 400)
        return body

    def cookie_token(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
            return cookie["basura_session"].value if "basura_session" in cookie else ""
        except Exception:
            return ""

    def current_user(self, db):
        token = self.cookie_token()
        if not token:
            raise ApiError("Please sign in again.", 401)
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        row = db.execute("""
            SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
            WHERE sessions.token_hash = ? AND sessions.expires_at > ?
        """, (token_hash, now_iso())).fetchone()
        if not row:
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
            raise ApiError("Please sign in again.", 401)
        return dict(row)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith("/api/"):
            self.api_request("GET", parsed.path)
        else:
            self.serve_static(parsed.path)

    def do_POST(self):
        self.api_request("POST", urlparse(self.path).path)

    def do_PATCH(self):
        self.api_request("PATCH", urlparse(self.path).path)

    def do_DELETE(self):
        self.api_request("DELETE", urlparse(self.path).path)

    def api_request(self, method, path):
        try:
            body = self.read_json() if method in {"POST", "PATCH", "DELETE"} else {}
            with connect() as db:
                if path == "/api/login" and method == "POST":
                    self.login(db, body)
                    return
                if path == "/api/logout" and method == "POST":
                    token_hash = hashlib.sha256(self.cookie_token().encode()).hexdigest()
                    db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
                    self.send_json({"ok": True}, headers={"Set-Cookie": "basura_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"})
                    return
                user = self.current_user(db)
                result = self.route_authenticated(db, user, method, path, body)
            self.send_json(result)
        except ApiError as error:
            self.send_json({"error": str(error)}, error.status)
        except sqlite3.Error:
            self.send_json({"error": "The database could not complete this request. Please retry."}, 500)

    def login(self, db, body):
        check_fields(body, {"email", "password"})
        email = clean_text(body.get("email"), "Email", 254).lower()
        password = body.get("password")
        if not isinstance(password, str) or not 8 <= len(password) <= 64:
            raise ApiError("Password must be between 8 and 64 characters.")
        row = db.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if not row:
            raise ApiError("Email or password is incorrect.", 401)
        digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(row["password_salt"]), 180_000).hex()
        if not hmac.compare_digest(digest, row["password_hash"]):
            raise ApiError("Email or password is incorrect.", 401)
        token = secrets.token_urlsafe(32)
        expires = (datetime.now(timezone.utc) + timedelta(hours=SESSION_HOURS)).isoformat(timespec="seconds")
        db.execute("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
                   (hashlib.sha256(token.encode()).hexdigest(), row["id"], expires))
        safe_user = {key: row[key] for key in ("id", "name", "email", "role", "barangay", "purok")}
        self.send_json({"user": safe_user}, headers={
            "Set-Cookie": f"basura_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_HOURS * 3600}"
        })

    def route_authenticated(self, db, user, method, path, body):
        if path == "/api/session" and method == "GET":
            return {"user": {key: user[key] for key in ("id", "name", "email", "role", "barangay", "purok")}}

        if path == "/api/schedules" and method == "GET":
            if user["role"] == "citizen":
                rows = db.execute("""
                    SELECT * FROM schedules WHERE is_deleted = 0 AND barangay = ?
                    AND (created_by = ? OR location = ?) ORDER BY date, time LIMIT 100
                """, (user["barangay"], user["id"], user["purok"])).fetchall()
            elif user["role"] == "official":
                rows = db.execute("SELECT * FROM schedules WHERE is_deleted = 0 AND barangay = ? ORDER BY date, time LIMIT 100", (user["barangay"],)).fetchall()
            elif user["role"] == "collector":
                rows = db.execute("SELECT * FROM schedules WHERE is_deleted = 0 AND assigned_collector_id = ? ORDER BY date, time LIMIT 100", (user["id"],)).fetchall()
            else:
                raise ApiError("This account cannot view schedules.", 403)
            return {"schedules": [record_dict(row) for row in rows]}

        if path == "/api/schedules" and method == "POST":
            if user["role"] not in {"citizen", "official"}:
                raise ApiError("This account cannot create schedules.", 403)
            check_fields(body, {"title", "date", "time", "purok", "category", "assignedCollectorId"})
            title = clean_text(body.get("title"), "Title", 80, 3)
            scheduled_date = validate_date(body.get("date"))
            scheduled_time = validate_time(body.get("time", "08:00"))
            location = clean_text(body.get("purok", user["purok"]), "Purok / sitio", 50, 2)
            category = clean_text(body.get("category", "Residual Waste"), "Waste category", 30)
            if category not in WASTE_CATEGORIES:
                raise ApiError("Choose a waste category from the list.")
            if user["role"] == "citizen" and location != user["purok"]:
                raise ApiError("Residents can only create schedules for their own purok.", 403)
            collector_id = body.get("assignedCollectorId") or "collector-1"
            collector = db.execute("SELECT id, barangay, role FROM users WHERE id = ?", (collector_id,)).fetchone()
            if not collector or collector["role"] != "collector" or collector["barangay"] != user["barangay"]:
                raise ApiError("Choose a collector in your barangay.")
            record_id = "schedule-" + secrets.token_urlsafe(12)
            timestamp = now_iso()
            db.execute("""
                INSERT INTO schedules (id, title, created_by, creator_role, barangay, date, time, location,
                    category, status, assigned_collector_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Not Started', ?, ?, ?)
            """, (record_id, title, user["id"], user["role"], user["barangay"], scheduled_date,
                  scheduled_time, location, category, collector_id, timestamp, timestamp))
            row = db.execute("SELECT * FROM schedules WHERE id = ?", (record_id,)).fetchone()
            return {"schedule": record_dict(row)}

        schedule_match = re.fullmatch(r"/api/schedules/([\w-]+)", path)
        if schedule_match:
            schedule_id = schedule_match.group(1)
            row = db.execute("SELECT * FROM schedules WHERE id = ? AND is_deleted = 0", (schedule_id,)).fetchone()
            if not row:
                raise ApiError("Schedule not found.", 404)
            if method == "DELETE":
                can_manage = (user["role"] == "official" and row["barangay"] == user["barangay"])
                can_manage = can_manage or (user["role"] == "citizen" and row["created_by"] == user["id"])
                if not can_manage:
                    raise ApiError("You cannot delete this schedule.", 403)
                db.execute("UPDATE schedules SET is_deleted = 1, updated_at = ? WHERE id = ?", (now_iso(), schedule_id))
                return {"ok": True}
            if method == "PATCH":
                timestamp = now_iso()
                if user["role"] == "collector" and row["assigned_collector_id"] == user["id"]:
                    check_fields(body, {"status", "remarks"})
                    if body.get("status") not in {"In Progress", "Collected", "Partially Collected", "Unable to Collect"}:
                        raise ApiError("Choose a valid collection status.")
                    remarks = clean_text(body.get("remarks", ""), "Remarks", 300, optional=True)
                    if body["status"] in {"Partially Collected", "Unable to Collect"} and not remarks:
                        raise ApiError("Add a reason for incomplete or unsuccessful collection.")
                    db.execute("UPDATE schedules SET status = ?, updated_at = ? WHERE id = ?", (body["status"], timestamp, schedule_id))
                    self.add_history(db, user, schedule_id, None, row["status"], body["status"], remarks)
                else:
                    can_manage = (user["role"] == "official" and row["barangay"] == user["barangay"])
                    can_manage = can_manage or (user["role"] == "citizen" and row["created_by"] == user["id"])
                    if not can_manage:
                        raise ApiError("You cannot edit this schedule.", 403)
                    check_fields(body, {"title", "date", "time", "purok", "category", "assignedCollectorId"})
                    title = clean_text(body.get("title", row["title"]), "Title", 80, 3)
                    scheduled_date = validate_date(body.get("date", row["date"]))
                    scheduled_time = validate_time(body.get("time", row["time"]))
                    location = clean_text(body.get("purok", row["location"]), "Purok / sitio", 50, 2)
                    category = clean_text(body.get("category", row["category"]), "Waste category", 30)
                    if category not in WASTE_CATEGORIES:
                        raise ApiError("Choose a waste category from the list.")
                    collector_id = body.get("assignedCollectorId", row["assigned_collector_id"])
                    collector = db.execute("SELECT id, barangay, role FROM users WHERE id = ?", (collector_id,)).fetchone()
                    if not collector or collector["role"] != "collector" or collector["barangay"] != user["barangay"]:
                        raise ApiError("Choose a collector in your barangay.")
                    if user["role"] == "citizen" and location != user["purok"]:
                        raise ApiError("Residents can only manage schedules for their own purok.", 403)
                    db.execute("""
                        UPDATE schedules SET title = ?, date = ?, time = ?, location = ?, category = ?,
                            assigned_collector_id = ?, updated_at = ? WHERE id = ?
                    """, (title, scheduled_date, scheduled_time, location, category, collector_id, timestamp, schedule_id))
                updated = db.execute("SELECT * FROM schedules WHERE id = ?", (schedule_id,)).fetchone()
                return {"schedule": record_dict(updated)}

        if path == "/api/reports" and method == "GET":
            if user["role"] == "official":
                rows = db.execute("SELECT * FROM reports WHERE barangay = ? ORDER BY created_at DESC LIMIT 100", (user["barangay"],)).fetchall()
            elif user["role"] == "collector":
                rows = db.execute("SELECT * FROM reports WHERE assigned_to = ? ORDER BY created_at DESC LIMIT 100", (user["id"],)).fetchall()
            else:
                rows = db.execute("SELECT * FROM reports WHERE citizen_id = ? ORDER BY created_at DESC LIMIT 100", (user["id"],)).fetchall()
            return {"reports": [record_dict(row) for row in rows]}

        if path == "/api/reports" and method == "POST":
            if user["role"] != "citizen":
                raise ApiError("Only residents can submit reports.", 403)
            check_fields(body, {"category", "description", "location"})
            category = clean_text(body.get("category"), "Category", 40)
            description = clean_text(body.get("description"), "Description", 500, 10)
            location = clean_text(body.get("location"), "Location", 120, 3)
            if category not in REPORT_CATEGORIES:
                raise ApiError("Choose a category from the list.")
            record_id = "report-" + secrets.token_urlsafe(12)
            timestamp = now_iso()
            db.execute("""
                INSERT INTO reports (id, citizen_id, citizen_name, barangay, purok, category, description,
                    location, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?, ?)
            """, (record_id, user["id"], user["name"], user["barangay"], user["purok"], category,
                  description, location, timestamp, timestamp))
            report = record_dict(db.execute("SELECT * FROM reports WHERE id = ?", (record_id,)).fetchone())
            return {"report": report}

        report_match = re.fullmatch(r"/api/reports/([\w-]+)", path)
        if report_match and method == "PATCH":
            report = db.execute("SELECT * FROM reports WHERE id = ?", (report_match.group(1),)).fetchone()
            if not report:
                raise ApiError("Report not found.", 404)
            if user["role"] == "official" and report["barangay"] == user["barangay"]:
                check_fields(body, {"status", "assignedTo", "remarks"})
                if body.get("status") not in {"Under Review", "Assigned", "Rejected"}:
                    raise ApiError("Choose Under Review, Assigned, or Rejected.")
                assigned_to = body.get("assignedTo", "") if body["status"] == "Assigned" else ""
                if body["status"] == "Assigned":
                    collector = db.execute("SELECT id FROM users WHERE id = ? AND role = 'collector' AND barangay = ?", (assigned_to, user["barangay"])).fetchone()
                    if not collector:
                        raise ApiError("Choose a collector in your barangay.")
            elif user["role"] == "collector" and report["assigned_to"] == user["id"]:
                check_fields(body, {"status", "remarks"})
                if body.get("status") not in {"In Progress", "Resolved", "Unable to Resolve"}:
                    raise ApiError("Choose a valid work status.")
                assigned_to = report["assigned_to"]
            else:
                raise ApiError("You cannot update this report.", 403)
            remarks = clean_text(body.get("remarks", ""), "Remarks", 300, optional=True)
            if user["role"] == "collector" and body["status"] != "In Progress" and not remarks:
                raise ApiError("Add a note when finishing or unable to resolve a report.")
            timestamp = now_iso()
            db.execute("UPDATE reports SET status = ?, remarks = ?, assigned_to = ?, updated_at = ? WHERE id = ?",
                       (body["status"], remarks, assigned_to, timestamp, report["id"]))
            self.add_history(db, user, None, report["id"], report["status"], body["status"], remarks)
            return {"report": record_dict(db.execute("SELECT * FROM reports WHERE id = ?", (report["id"],)).fetchone())}

        if path == "/api/history" and method == "GET":
            rows = db.execute("""
                SELECT history.* FROM history LEFT JOIN schedules ON schedules.id = history.schedule_id
                LEFT JOIN reports ON reports.id = history.report_id
                WHERE (history.schedule_id IS NOT NULL AND schedules.assigned_collector_id = ?)
                   OR (history.report_id IS NOT NULL AND reports.assigned_to = ?)
                ORDER BY history.at DESC LIMIT 100
            """, (user["id"], user["id"])).fetchall()
            return {"history": [dict(row) for row in rows]}

        raise ApiError("That action is not available.", 404)

    @staticmethod
    def add_history(db, user, schedule_id, report_id, previous_status, status, remarks):
        db.execute("""
            INSERT INTO history (id, schedule_id, report_id, actor, previous_status, status, remarks, at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, ("history-" + secrets.token_urlsafe(12), schedule_id, report_id, user["name"],
              previous_status, status, remarks, now_iso()))

    def serve_static(self, url_path):
        requested = unquote(url_path).lstrip("/") or "index.html"
        target = (ROOT / requested).resolve()
        if ROOT not in target.parents and target != ROOT:
            self.send_error(404)
            return
        if target.is_dir():
            target = target / "index.html"
        if not target.is_file():
            self.send_error(404)
            return
        content = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(target.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)


if __name__ == "__main__":
    init_database()
    host = os.environ.get("BASURA_HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "4174"))
    print(f"Basura Tracker serving http://{host}:{port}")
    ThreadingHTTPServer((host, port), TrackerHandler).serve_forever()