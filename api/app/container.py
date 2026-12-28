"""도메인 서비스를 연결하는 구성 루트."""
from __future__ import annotations

import json

from app.core import config as settings
from app.core.config import ADMIN_PASSWORD, ADMIN_USERNAME, FEEDBACK_AI_MODEL, FEEDBACK_AI_URL
from app.domains.auth.service import Accounts
from app.domains.feedback.service import FeedbackTriage
from app.domains.pipeline.service import FixPipeline
from app.domains.sharing.service import Rooms
from app.domains.telemetry.service import ErrorLogs

error_logs = ErrorLogs(settings.DATA_DIR / "logs")


accounts = Accounts(settings.DATA_DIR / "app.db")
fix_pipeline = FixPipeline(accounts)
feedback_triage = FeedbackTriage(accounts, FEEDBACK_AI_URL, FEEDBACK_AI_MODEL)
if ADMIN_PASSWORD and not accounts.by_username(ADMIN_USERNAME):
    _adm = accounts.create_user(ADMIN_USERNAME, ADMIN_PASSWORD, "관리자", is_admin=True)
    (settings.DATA_DIR / "ws" / _adm["ws"]).mkdir(parents=True, exist_ok=True)


def _adopt_orphans() -> None:
    """계정 도입 전(익명 작업공간) 파일을 관리자 계정으로 옮긴다 — 잃어버리지 않게."""
    adm = accounts.by_username(ADMIN_USERNAME)
    root = settings.DATA_DIR / "ws"
    if not adm or not root.is_dir():
        return
    target = root / adm["ws"]
    target.mkdir(parents=True, exist_ok=True)
    for d in root.iterdir():
        if d.is_dir() and d.name != adm["ws"] and not accounts.by_ws(d.name):
            for f in d.iterdir():
                if f.is_dir() and not (target / f.name).exists():
                    f.rename(target / f.name)
            try:
                d.rmdir()
            except OSError:
                pass
    for sh in (settings.DATA_DIR / "shares").glob("*.json") if (settings.DATA_DIR / "shares").is_dir() else []:
        try:
            j = json.loads(sh.read_text())
            if not accounts.by_ws(j["ws"]):
                j["ws"] = adm["ws"]
                sh.write_text(json.dumps(j))
        except Exception:
            pass


_adopt_orphans()

rooms = Rooms()
