from __future__ import annotations

import os
import re
from pathlib import Path

DATA_DIR = Path(os.environ.get("DATA_DIR", "/data"))

TEMPLATE_DIR = Path(os.environ.get("TEMPLATE_DIR", "/app/templates"))
JWT_SECRET = os.environ["JWT_SECRET"]
SIGN_SECRET = os.environ["SIGN_SECRET"].encode()
# 브라우저가 보는 ONLYOFFICE 주소 / API 컨테이너가 보는 ONLYOFFICE 주소
DS_PUBLIC_PATH = "/office/"  # 프론트 nginx가 ONLYOFFICE를 프록시하는 경로 (도메인 무관)
DS_INTERNAL_URL = os.environ.get("DS_INTERNAL_URL", "http://onlyoffice/").rstrip("/") + "/"
# ONLYOFFICE 컨테이너가 이 API에 닿는 주소 (도커 네트워크 내부)
API_INTERNAL_URL = os.environ.get("API_INTERNAL_URL", "http://web:8080").rstrip("/")
CORS_ORIGINS = [o.strip() for o in os.environ.get("CORS_ORIGINS", "https://www.myoffice.p-e.kr").split(",") if o.strip()]
GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
GOOGLE_CLIENT_SECRET = os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()
GOOGLE_PICKER_API_KEY = os.environ.get("GOOGLE_PICKER_API_KEY", "").strip()
GOOGLE_APP_ID = os.environ.get("GOOGLE_APP_ID", "").strip()
GOOGLE_ENABLED = bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)
GOOGLE_REDIRECT_URI = (os.environ.get("GOOGLE_REDIRECT_URI")
                       or "https://api.myoffice.p-e.kr/api/auth/google/callback")
WEB_PUBLIC_URL = (os.environ.get("WEB_PUBLIC_URL") or "https://www.myoffice.p-e.kr").rstrip("/")

MAX_FILE_BYTES = int(os.environ.get("MAX_FILE_MB", "50")) * 1024 * 1024
MAX_WS_BYTES = int(os.environ.get("MAX_WORKSPACE_MB", "50")) * 1024 * 1024
MAX_FILES = int(os.environ.get("MAX_FILES", "300"))

TIME_BUCKETS = (0, .001, .0025, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5, 10, 20, 30, 60, 120)
BYTE_BUCKETS = (0, 512, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864, 500000000)

RUM_SEGMENTS = ("dns", "connect", "tls", "ttfb", "download", "total")

HTTP_METHODS = {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "CONNECT", "TRACE"}
TIMING_ORIGINS = ", ".join(origin for origin in CORS_ORIGINS if origin != "*")

# 형식별 분류
WORD = {"docx", "doc", "odt", "rtf", "txt"}
CELL = {"xlsx", "xls", "ods", "csv"}
SLIDE = {"pptx", "ppt", "odp"}
HWP = {"hwp", "hwpx"}
PDF = {"pdf"}
IMAGE_FORMATS = {"png": "PNG", "jpg": "JPEG", "jpeg": "JPEG", "webp": "WEBP",
                 "gif": "GIF", "bmp": "BMP"}
IMAGE = set(IMAGE_FORMATS) | {"svg", "psd"}
IMAGE_TARGETS = {"png", "jpg", "webp"}
MAX_GIF_FRAMES = 500
ALLOWED = WORD | CELL | SLIDE | HWP | PDF | IMAGE
OO_EDITABLE = {"docx", "xlsx", "pptx", "odt", "ods", "odp", "txt", "csv"}
NEW_TYPES = {"docx", "xlsx", "pptx", "hwp", "hwpx"}
# 한셀/한쇼: 고유 형식(.cell/.show)은 공개 엔진이 없어 xlsx/pptx(한셀·한쇼에서 바로 열림)로 만든다
APP_NEW = {"hcell": "xlsx", "hshow": "pptx"}
APP_EXT = {"hcell": {"xlsx", "xls", "ods", "csv"}, "hshow": {"pptx", "ppt", "odp"}}
HANCOM_NATIVE = {"cell", "show", "nxl", "hcdt", "hsdt"}

WS_RE = re.compile(r"^[A-Za-z0-9_-]{32,64}$")
ID_RE = re.compile(r"^[a-f0-9]{32}$")

ADMIN_USERNAME = os.environ.get("ADMIN_USERNAME", "admin")
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD")

AUTOSAVE_SEC = int(os.environ.get("AUTOSAVE_SEC", "30"))

USERNAME_RE = re.compile(r"^[a-z0-9_]{3,20}$")

RUM_BODY_LIMIT = 64 * 1024

SIGNUPS_PER_HOUR = int(os.environ.get("SIGNUPS_PER_IP_HOUR", "20"))

_GOOGLE_COOKIE = "__Host-rhwp-google"
_GOOGLE_HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}

MAX_FOLDERS = 200
MAX_FOLDER_DEPTH = 8

DEFAULT_NAMES = {"docx": "새 워드", "xlsx": "새 엑셀", "pptx": "새 파워포인트",
                 "hwp": "새 한글", "hwpx": "새 한글", "hcell": "새 한셀", "hshow": "새 한쇼"}

SHARE_RE = re.compile(r"^[A-Za-z0-9_-]{20,64}$")

RANK = {"view": 1, "edit": 2, "owner": 3}

CONVERT_TARGETS = {
    "word": {"docx", "pdf", "odt", "txt"},
    "cell": {"xlsx", "pdf", "ods", "csv"},
    "slide": {"pptx", "pdf", "odp"},
    "hwp": {"docx", "pdf"},
    "pdf": {"docx"},
}

FEEDBACK_AI_URL = os.environ.get("FEEDBACK_AI_URL", "").strip()
FEEDBACK_AI_MODEL = os.environ.get("FEEDBACK_AI_MODEL", "qwen2.5:7b-instruct")
APP_VERSION = os.getenv("APP_VERSION") or "0.1.0"


def build_sha() -> str:
    return os.environ.get("GIT_SHA", "unknown")
