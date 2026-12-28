"""계정/세션/파일 권한 저장소 (SQLite, 표준 라이브러리만 사용).

- 비밀번호: scrypt(n=2^14, r=8, p=1) + 사용자별 salt
- 세션: 무작위 토큰을 발급하고 DB에는 sha256 해시만 저장 (DB가 새어도 토큰 재사용 불가)
- 각 사용자는 내부 저장 폴더 id(ws)를 하나 가진다 (예전 익명 작업공간 구조 재사용)
"""
from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import shutil
import sqlite3
import threading
import time
from pathlib import Path

SESSION_DAYS = 30


def _hash_pw(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)


def _tok_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Accounts:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.feedback_dir = path.parent / "feedback"
        self.feedback_triage_lock = path.parent / ".feedback-triage.lock"
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.mu = threading.RLock()
        with self.mu:
            self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS users (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              username TEXT UNIQUE NOT NULL COLLATE NOCASE,
              name TEXT NOT NULL,
              pw_salt BLOB NOT NULL,
              pw_hash BLOB NOT NULL,
              ws TEXT UNIQUE NOT NULL,
              is_admin INTEGER NOT NULL DEFAULT 0,
              disabled INTEGER NOT NULL DEFAULT 0,
              created INTEGER NOT NULL,
              last_login INTEGER
            );
            CREATE TABLE IF NOT EXISTS sessions (
              token_hash TEXT PRIMARY KEY,
              user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              expires INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS grants (
              fid TEXT NOT NULL,
              owner_ws TEXT NOT NULL,
              user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              role TEXT NOT NULL CHECK (role IN ('edit','view')),
              created INTEGER NOT NULL,
              PRIMARY KEY (fid, user_id)
            );
            CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS feedback (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              created_at INTEGER NOT NULL,
              user_id INTEGER,
              kind TEXT NOT NULL CHECK (kind IN ('bug','suggestion','other')),
              message TEXT NOT NULL,
              email TEXT,
              page TEXT NOT NULL,
              file_type TEXT,
              ua TEXT,
              screen TEXT,
              build TEXT,
              session_id TEXT,
              errors_json TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','read','done'))
            );
            CREATE INDEX IF NOT EXISTS feedback_status_id ON feedback(status, id);
            CREATE TABLE IF NOT EXISTS feedback_images (
              feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
              n INTEGER NOT NULL CHECK (n BETWEEN 1 AND 3),
              ext TEXT NOT NULL,
              mime TEXT NOT NULL,
              size INTEGER NOT NULL,
              PRIMARY KEY (feedback_id, n)
            );
            """)
            self.db.execute("PRAGMA foreign_keys=ON")
            # 두 색상이 동시에 시작해도 스키마 확인과 열 추가를 직렬화한다.
            self.db.execute("BEGIN IMMEDIATE")
            try:
                columns = {row["name"] for row in self.db.execute("PRAGMA table_info(feedback)")}
                for name, sql_type in (
                    ("ai_status", "TEXT"), ("ai_verdict", "TEXT"), ("ai_category", "TEXT"),
                    ("ai_priority", "TEXT"), ("ai_summary", "TEXT"), ("ai_reason", "TEXT"),
                    ("ai_model", "TEXT"), ("ai_at", "INTEGER"), ("source", "TEXT"),
                ):
                    if name not in columns:
                        self.db.execute(f"ALTER TABLE feedback ADD COLUMN {name} {sql_type}")
                columns = {row["name"] for row in self.db.execute("PRAGMA table_info(users)")}
                if "google_sub" not in columns:
                    self.db.execute("ALTER TABLE users ADD COLUMN google_sub TEXT")
                self.db.execute("CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub ON users(google_sub)")
                self.db.commit()
            except BaseException:
                self.db.rollback()
                raise

    def _q(self, sql: str, args: tuple = ()) -> list:
        """읽기 — 같은 연결을 여러 스레드가 동시에 쓰면 sqlite3가 오류를 내므로 항상 잠금."""
        with self.mu:
            return self.db.execute(sql, args).fetchall()

    def _one(self, sql: str, args: tuple = ()):
        rows = self._q(sql, args)
        return rows[0] if rows else None

    # ------------------------------------------------------------ 의견
    def add_feedback(self, fields: tuple, images=()) -> int:
        directory = None
        with self.mu:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                fid = self.db.execute(
                    """INSERT INTO feedback
                       (created_at,user_id,kind,message,email,page,file_type,ua,screen,build,session_id,errors_json,ai_status)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pending')""",
                    (int(time.time()), *fields)).lastrowid
                if images:
                    target = self.feedback_dir / str(fid)
                    # 이전 프로세스가 커밋 전에 종료된 경우 남은 첨부를 정리한다.
                    if target.exists():
                        shutil.rmtree(target)
                    target.mkdir(parents=True)
                    directory = target
                    for n, (ext, mime, data) in enumerate(images, 1):
                        (directory / f"{n}.{ext}").write_bytes(data)
                        self.db.execute(
                            "INSERT INTO feedback_images (feedback_id,n,ext,mime,size) VALUES (?,?,?,?,?)",
                            (fid, n, ext, mime, len(data)))
                self.db.commit()
            except BaseException:
                if directory is not None:
                    shutil.rmtree(directory, ignore_errors=True)
                self.db.rollback()
                raise
        return fid

    def get_feedback_image(self, fid: int, n: int):
        with self.mu:
            image = self._one(
                "SELECT ext,mime FROM feedback_images WHERE feedback_id=? AND n=?", (fid, n))
            if image is not None:
                try:
                    path = self.feedback_dir / str(fid) / f"{n}.{image['ext']}"
                    return path.read_bytes(), image["mime"], image["ext"]
                except FileNotFoundError:
                    return None
        return None

    def next_feedback_triage(self):
        now = int(time.time())
        with self.mu:
            self.db.execute(
                "UPDATE feedback SET ai_status='pending', ai_at=NULL "
                "WHERE ai_status='running' AND (ai_at IS NULL OR ai_at<?)", (now - 600,))
            pending = self._one("SELECT id FROM feedback WHERE ai_status='pending' ORDER BY id LIMIT 1")
            if pending is None:
                return None
            return self._one(
                "UPDATE feedback SET ai_status='running', ai_at=? WHERE id=? AND ai_status='pending' "
                "RETURNING id, kind, message, source",
                (now, pending["id"]),
            )

    def finish_feedback_triage(self, fid: int, status: str, model: str | None, *,
                               verdict=None, category=None, priority=None, summary=None, reason=None) -> bool:
        with self.mu:
            return self.db.execute(
                "UPDATE feedback SET ai_status=?, ai_model=?, ai_at=?, ai_verdict=?, ai_category=?, "
                "ai_priority=?, ai_summary=?, ai_reason=? WHERE id=? AND ai_status='running'",
                (status, model, int(time.time()), verdict, category, priority, summary, reason, fid),
            ).rowcount > 0

    def requeue_feedback_triage(self, fid: int) -> bool:
        with self.mu:
            # 진행 중이거나 대기 중이면 그 작업을 그대로 사용한다.
            return self.db.execute(
                "UPDATE feedback SET ai_status='pending', ai_verdict=NULL, ai_category=NULL, "
                "ai_priority=NULL, ai_summary=NULL, ai_reason=NULL, ai_model=NULL, ai_at=NULL "
                "WHERE id=? AND (ai_status IS NULL OR ai_status NOT IN ('pending', 'running'))", (fid,),
            ).rowcount > 0 or self._one("SELECT 1 FROM feedback WHERE id=?", (fid,)) is not None

    def list_feedback(self, status, kind, limit: int, offset: int, *, ai_verdict=None, fid=None, fix_state=None) -> dict:
        filters, args = [], []
        if status:
            filters.append("status=?")
            args.append(status)
        if kind:
            filters.append("kind=?")
            args.append(kind)
        if ai_verdict:
            filters.append("ai_verdict=?")
            args.append(ai_verdict)
        if fid is not None:
            filters.append("id=?")
            args.append(fid)
        if fix_state:
            filters.append("""COALESCE((SELECT CASE
                WHEN status = 'review' THEN 'review'
                WHEN status IN ('queued','fixing','testing','deploy_approved','deploying','watching') THEN 'active'
                ELSE 'finished' END
                FROM fix_jobs WHERE feedback_id=feedback.id ORDER BY id DESC LIMIT 1), 'none') = ?""")
            args.append(fix_state)
        where = " WHERE " + " AND ".join(filters) if filters else ""
        with self.mu:
            rows = self._q(f"SELECT * FROM feedback{where} ORDER BY id DESC LIMIT ? OFFSET ?", (*args, limit, offset))
            items = {row["id"]: {**dict(row), "images": []} for row in rows}
            if items:
                placeholders = ",".join("?" for _ in items)
                images = self._q(
                    f"SELECT feedback_id,n,mime,size FROM feedback_images "
                    f"WHERE feedback_id IN ({placeholders}) ORDER BY n", tuple(items))
                for image in images:
                    items[image["feedback_id"]]["images"].append(
                        {"n": image["n"], "mime": image["mime"], "size": image["size"]})
            for item in items.values():
                item["image_count"] = len(item["images"])
            total = self._one(f"SELECT COUNT(*) FROM feedback{where}", tuple(args))[0]
            unread = self._one("SELECT COUNT(*) FROM feedback WHERE status='new'")[0]
        return {"items": list(items.values()), "total": total, "unread": unread}

    def update_feedback(self, fid: int, status: str) -> bool:
        with self.mu:
            return self.db.execute("UPDATE feedback SET status=? WHERE id=?", (status, fid)).rowcount > 0

    def delete_feedback(self, fid: int) -> bool:
        with self.mu:
            if not self._one("SELECT 1 FROM feedback WHERE id=?", (fid,)):
                return False
            directory = self.feedback_dir / str(fid)
            if directory.exists():
                shutil.rmtree(directory)
            return self.db.execute("DELETE FROM feedback WHERE id=?", (fid,)).rowcount > 0

    # ------------------------------------------------------------ users
    def create_user(self, username: str, password: str, name: str, is_admin: bool = False) -> dict:
        salt = os.urandom(16)
        ws = secrets.token_urlsafe(32)
        with self.mu:
            cur = self.db.execute(
                "INSERT INTO users(username,name,pw_salt,pw_hash,ws,is_admin,created) VALUES (?,?,?,?,?,?,?)",
                (username, name, salt, _hash_pw(password, salt), ws, int(is_admin), int(time.time())))
        return self.user(cur.lastrowid)

    def google_user(self, sub: str, base: str, name: str) -> dict | None:
        """Google 계정을 찾거나 가입한다. 가입이 닫혀 있으면 None을 돌려준다."""
        with self.mu:
            # 두 색상에서도 Google ID 조회, 가입 설정 확인, 아이디 할당을 직렬화한다.
            self.db.execute("BEGIN IMMEDIATE")
            try:
                row = self._one("SELECT * FROM users WHERE google_sub=?", (sub,))
                if row is None and self.setting("signup", "open") == "open":
                    username = base
                    n = 1
                    while self.by_username(username):
                        suffix = str(n)
                        username = base[:20 - len(suffix)] + suffix
                        n += 1
                    cur = self.db.execute(
                        "INSERT INTO users(username,name,pw_salt,pw_hash,ws,created,google_sub) "
                        "VALUES (?,?,?,?,?,?,?)",
                        (username, name or username, os.urandom(16), os.urandom(32),
                         secrets.token_urlsafe(32), int(time.time()), sub),
                    )
                    row = self.user(cur.lastrowid)
                self.db.commit()
            except BaseException:
                self.db.rollback()
                raise
        return dict(row) if row is not None else None

    def google_session(self, uid: int) -> tuple[str, dict] | None:
        with self.mu:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                user = self.user(uid)
                result = None
                if user and not user["disabled"] and user["google_sub"] is not None:
                    result = (self.new_session(uid), user)
                self.db.commit()
            except BaseException:
                self.db.rollback()
                raise
        return result

    def user(self, uid: int) -> dict | None:
        r = self._one("SELECT * FROM users WHERE id=?", (uid,))
        return dict(r) if r else None

    def by_username(self, username: str) -> dict | None:
        r = self._one("SELECT * FROM users WHERE username=?", (username,))
        return dict(r) if r else None

    def by_ws(self, ws: str) -> dict | None:
        r = self._one("SELECT * FROM users WHERE ws=?", (ws,))
        return dict(r) if r else None

    def users(self) -> list[dict]:
        return [dict(r) for r in self._q("SELECT * FROM users ORDER BY id")]

    def check_password(self, user: dict, password: str) -> bool:
        if user["google_sub"] is not None:
            return False
        return hmac.compare_digest(_hash_pw(password, user["pw_salt"]), user["pw_hash"])

    def set_password(self, uid: int, password: str) -> None:
        salt = os.urandom(16)
        with self.mu:
            self.db.execute("UPDATE users SET pw_salt=?, pw_hash=? WHERE id=?", (salt, _hash_pw(password, salt), uid))
            self.db.execute("DELETE FROM sessions WHERE user_id=?", (uid,))  # 다른 기기 로그아웃

    def update_user(self, uid: int, **fields) -> None:
        allowed = {k: v for k, v in fields.items() if k in ("name", "is_admin", "disabled")}
        if not allowed:
            return
        sets = ", ".join(f"{k}=?" for k in allowed)
        with self.mu:
            self.db.execute(f"UPDATE users SET {sets} WHERE id=?", (*allowed.values(), uid))
            if allowed.get("disabled"):
                self.db.execute("DELETE FROM sessions WHERE user_id=?", (uid,))

    def delete_user(self, uid: int) -> None:
        with self.mu:
            self.db.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
            self.db.execute("DELETE FROM grants WHERE user_id=?", (uid,))
            self.db.execute("DELETE FROM users WHERE id=?", (uid,))

    # ------------------------------------------------------------ sessions
    def new_session(self, uid: int) -> str:
        token = secrets.token_urlsafe(32)
        with self.mu:
            self.db.execute("INSERT INTO sessions VALUES (?,?,?)", (_tok_hash(token), uid, int(time.time()) + SESSION_DAYS * 86400))
            self.db.execute("UPDATE users SET last_login=? WHERE id=?", (int(time.time()), uid))
            self.db.execute("DELETE FROM sessions WHERE expires < ?", (int(time.time()),))
        return token

    def session_user(self, token: str | None) -> dict | None:
        if not token or len(token) > 100:
            return None
        r = self._one(
            "SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>? AND u.disabled=0",
            (_tok_hash(token), int(time.time())))
        return dict(r) if r else None

    def end_session(self, token: str) -> None:
        with self.mu:
            self.db.execute("DELETE FROM sessions WHERE token_hash=?", (_tok_hash(token),))

    # ------------------------------------------------------------ grants (사용자 지정 공유)
    def grant(self, fid: str, owner_ws: str, uid: int, role: str) -> None:
        with self.mu:
            self.db.execute("INSERT INTO grants VALUES (?,?,?,?,?) ON CONFLICT(fid,user_id) DO UPDATE SET role=excluded.role",
                            (fid, owner_ws, uid, role, int(time.time())))

    def revoke(self, fid: str, uid: int) -> None:
        with self.mu:
            self.db.execute("DELETE FROM grants WHERE fid=? AND user_id=?", (fid, uid))

    def revoke_file(self, fid: str) -> None:
        with self.mu:
            self.db.execute("DELETE FROM grants WHERE fid=?", (fid,))

    def revoke_owner(self, owner_ws: str) -> None:
        with self.mu:
            self.db.execute("DELETE FROM grants WHERE owner_ws=?", (owner_ws,))

    def grant_for(self, fid: str, uid: int) -> dict | None:
        r = self._one("SELECT * FROM grants WHERE fid=? AND user_id=?", (fid, uid))
        return dict(r) if r else None

    def grants_of_file(self, fid: str) -> list[dict]:
        return [dict(r) for r in self._q(
            "SELECT g.role, u.id user_id, u.username, u.name FROM grants g JOIN users u ON u.id=g.user_id WHERE g.fid=? ORDER BY g.created", (fid,))]

    def grants_to_user(self, uid: int) -> list[dict]:
        return [dict(r) for r in self._q(
            "SELECT g.fid, g.owner_ws, g.role, u.name owner_name, u.username owner_username FROM grants g "
            "JOIN users u ON u.ws=g.owner_ws WHERE g.user_id=? ORDER BY g.created DESC", (uid,))]

    # ------------------------------------------------------------ settings
    def setting(self, k: str, default: str) -> str:
        r = self._one("SELECT v FROM settings WHERE k=?", (k,))
        return r["v"] if r else default

    def set_setting(self, k: str, v: str) -> None:
        with self.mu:
            self.db.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, v))


def me_out(u: dict) -> dict:
    return {"id": u["id"], "username": u["username"], "name": u["name"], "isAdmin": bool(u["is_admin"])}
