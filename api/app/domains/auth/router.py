from __future__ import annotations

import base64
import hashlib
import re
import secrets
import time
from typing import Optional
from urllib.parse import urlencode

import httpx
import jwt
from app.core import config as settings
from app import container as runtime
from app.core.config import _GOOGLE_COOKIE, _GOOGLE_HEADERS, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI, SIGNUPS_PER_HOUR, USERNAME_RE, WEB_PUBLIC_URL
from app.core.security import _fails, bearer, client_ip, too_many
from app.domains.auth.dependencies import current_user
from app.core.storage import ws_dir
from app.domains.auth.oidc import safe_next, validate_id_token_claims
from app.domains.auth.schemas import GoogleExchange, Login, NameChange, PasswordChange, Signup
from app.domains.auth.service import me_out
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import RedirectResponse, Response
from starlette.concurrency import run_in_threadpool

router = APIRouter()


# ---------------------------------------------------------------- 계정


@router.post("/api/auth/signup")
def signup(body: Signup, request: Request):
    if runtime.accounts.setting("signup", "open") != "open":
        raise HTTPException(403, "지금은 회원가입을 받지 않습니다")
    username = body.username.strip().lower()
    if not USERNAME_RE.match(username):
        raise HTTPException(400, "아이디는 영문 소문자·숫자·밑줄 3~20자입니다")
    if len(body.password) < 8 or len(body.password) > 200:
        raise HTTPException(400, "비밀번호는 8자 이상이어야 합니다")
    name = re.sub(r"[\x00-\x1f<>]", "", body.name.strip())[:30]
    if not name:
        raise HTTPException(400, "이름을 입력하세요")
    ip = client_ip(request)
    if too_many(f"signup:{ip}", SIGNUPS_PER_HOUR, 3600):
        raise HTTPException(429, "가입 시도가 너무 많습니다. 잠시 후 다시 시도하세요")
    if runtime.accounts.by_username(username):
        raise HTTPException(409, "이미 있는 아이디입니다")
    u = runtime.accounts.create_user(username, body.password, name)
    _fails.setdefault(f"signup:{ip}", []).append(time.time())
    ws_dir(u["ws"]).mkdir(parents=True, exist_ok=True)
    return {"token": runtime.accounts.new_session(u["id"]), "user": me_out(u)}


@router.post("/api/auth/login")
def login(body: Login, request: Request):
    username = body.username.strip().lower()
    ip = client_ip(request)
    keys = (f"login:{ip}", f"login:{username}")
    # 아이디당 10회, IP당 50회 실패 / 10분
    if too_many(keys[0], 50) or too_many(keys[1], 10):
        raise HTTPException(429, "로그인 시도가 너무 많습니다. 10분 뒤 다시 시도하세요")
    u = runtime.accounts.by_username(username)
    if not u or not runtime.accounts.check_password(u, body.password[:200]):
        for k in keys:
            _fails.setdefault(k, []).append(time.time())
        raise HTTPException(401, "아이디 또는 비밀번호가 맞지 않습니다")
    if u["disabled"]:
        raise HTTPException(403, "사용이 중지된 계정입니다. 관리자에게 문의하세요")
    return {"token": runtime.accounts.new_session(u["id"]), "user": me_out(u)}


@router.post("/api/auth/logout")
def logout(authorization: Optional[str] = Header(None)):
    t = bearer(authorization)
    if t:
        runtime.accounts.end_session(t)
    return {"ok": True}


@router.get("/api/auth/me")
def me(u: dict = Depends(current_user)):
    return me_out(u)


def _google_public_host(request: Request) -> bool:
    # 운영과 같은 API 색상을 루프백 미리보기로 열어도 Google 로그인은 숨긴다.
    return request.url.hostname not in {"127.0.0.1", "localhost", "::1"}


def _google_available(request: Request) -> bool:
    return settings.GOOGLE_ENABLED and _google_public_host(request)


@router.get("/api/auth/config")
def auth_config(request: Request):
    drive = None
    if settings.GOOGLE_CLIENT_ID and settings.GOOGLE_PICKER_API_KEY and settings.GOOGLE_APP_ID and _google_public_host(request):
        drive = {"clientId": settings.GOOGLE_CLIENT_ID, "apiKey": settings.GOOGLE_PICKER_API_KEY, "appId": settings.GOOGLE_APP_ID}
    return {"signup": runtime.accounts.setting("signup", "open") == "open", "google": _google_available(request),
            "drive": drive}


# 색상마다 uvicorn 워커가 하나다. 로그인 도중 색상이 바뀌면 다시 로그인해야 한다.
_google_states: dict[str, tuple[float, str, str, str, str]] = {}
_google_codes: dict[str, tuple[float, int, str]] = {}


def _google_remember(store: dict, key: str, entry: tuple, now: float) -> None:
    for old_key, old_entry in list(store.items()):
        if old_entry[0] <= now:
            del store[old_key]
    if len(store) >= 2048:
        del store[next(iter(store))]
    store[key] = entry


def _google_rate_limit(request: Request, action: str) -> None:
    key = f"google:{action}:{client_ip(request)}"
    if too_many(key, 50):
        raise HTTPException(429, "로그인 시도가 너무 많습니다. 10분 뒤 다시 시도하세요")
    _fails[key].append(time.time())


def _google_redirect(**fragment: str) -> RedirectResponse:
    return RedirectResponse(f"{WEB_PUBLIC_URL}/login#{urlencode(fragment)}", 302, headers=_GOOGLE_HEADERS)


@router.get("/api/auth/google/start")
async def google_start(request: Request, next: str = "/"):
    if not _google_available(request):
        raise HTTPException(404)
    _google_rate_limit(request, "start")
    state, verifier, nonce, browser = (secrets.token_urlsafe(32) for _ in range(4))
    now = time.monotonic()
    _google_remember(_google_states, state, (now + 600, verifier, nonce, safe_next(next), browser), now)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    params = urlencode({
        "response_type": "code", "scope": "openid email profile", "client_id": settings.GOOGLE_CLIENT_ID,
        "redirect_uri": GOOGLE_REDIRECT_URI, "state": state, "nonce": nonce,
        "code_challenge": challenge, "code_challenge_method": "S256", "prompt": "select_account",
    })
    response = RedirectResponse(f"https://accounts.google.com/o/oauth2/v2/auth?{params}", 302, headers=_GOOGLE_HEADERS)
    # 콜백과 교환을 시작한 브라우저에 묶어 다른 계정으로 강제 로그인되는 일을 막는다.
    response.set_cookie(_GOOGLE_COOKIE, browser, max_age=660, secure=True, httponly=True, samesite="lax")
    return response


@router.get("/api/auth/google/callback")
async def google_callback(request: Request, state: str = "", code: str = "", error: str = ""):
    entry = _google_states.pop(state, None)
    if not entry or entry[0] <= time.monotonic() or entry[4] != request.cookies.get(_GOOGLE_COOKIE):
        return _google_redirect(google_error="state")
    _, verifier, nonce, path, browser = entry
    if not _google_available(request) or not code or error:
        return _google_redirect(google_error="failed")
    try:
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            response = await client.post("https://oauth2.googleapis.com/token", data={
                "grant_type": "authorization_code", "code": code, "code_verifier": verifier,
                "client_id": settings.GOOGLE_CLIENT_ID, "client_secret": GOOGLE_CLIENT_SECRET,
                "redirect_uri": GOOGLE_REDIRECT_URI,
            })
            response.raise_for_status()
        # OIDC Core 3.1.3.7 항목 6: Google 토큰 엔드포인트에서 TLS로 직접 받은
        # ID 토큰은 서명 검증을 TLS 서버 검증으로 대신할 수 있다. 클레임은 별도로 검증한다.
        claims = jwt.decode(response.json()["id_token"], options={"verify_signature": False})
        validate_id_token_claims(claims, settings.GOOGLE_CLIENT_ID, nonce, time.time())
    except (httpx.HTTPError, jwt.InvalidTokenError, ValueError, TypeError, KeyError, AttributeError):
        return _google_redirect(google_error="failed")

    email = claims.get("email")
    local, _, domain = email.partition("@") if isinstance(email, str) else ("", "", "")
    base = re.sub(r"[^a-z0-9_]", "", local.lower())[:20] if domain else ""
    if not USERNAME_RE.fullmatch(base):
        base = "google"
    name = claims.get("name")
    name = re.sub(r"[\x00-\x1f<>]", "", name).strip()[:30] if isinstance(name, str) else ""
    user = await run_in_threadpool(runtime.accounts.google_user, claims["sub"], base, name)
    if user is None:
        return _google_redirect(google_error="signup_closed")
    if user["disabled"]:
        return _google_redirect(google_error="failed")
    ws_dir(user["ws"]).mkdir(parents=True, exist_ok=True)
    login_code = secrets.token_urlsafe(32)
    now = time.monotonic()
    _google_remember(_google_codes, login_code, (now + 60, user["id"], browser), now)
    return _google_redirect(google_code=login_code, next=path)


@router.post("/api/auth/google/exchange")
async def google_exchange(body: GoogleExchange, request: Request, response: Response):
    _google_rate_limit(request, "exchange")
    entry = _google_codes.pop(body.code, None)
    if (not _google_available(request) or not entry or entry[0] <= time.monotonic()
            or entry[2] != request.cookies.get(_GOOGLE_COOKIE)):
        raise HTTPException(400, "구글 로그인에 실패했습니다")
    session = await run_in_threadpool(runtime.accounts.google_session, entry[1])
    if session is None:
        raise HTTPException(401, "구글 로그인에 실패했습니다")
    token, user = session
    response.headers.update(_GOOGLE_HEADERS)
    response.delete_cookie(_GOOGLE_COOKIE, secure=True, httponly=True, samesite="lax")
    return {"token": token, "user": me_out(user)}


@router.post("/api/auth/password")
def change_password(body: PasswordChange, u: dict = Depends(current_user)):
    if u["google_sub"] is not None:
        raise HTTPException(400, "Google 계정의 비밀번호는 Google에서 변경하세요")
    if not runtime.accounts.check_password(u, body.old[:200]):
        raise HTTPException(400, "현재 비밀번호가 맞지 않습니다")
    if len(body.new) < 8 or len(body.new) > 200:
        raise HTTPException(400, "새 비밀번호는 8자 이상이어야 합니다")
    runtime.accounts.set_password(u["id"], body.new)
    return {"token": runtime.accounts.new_session(u["id"])}


@router.patch("/api/auth/me")
def change_name(body: NameChange, u: dict = Depends(current_user)):
    name = re.sub(r"[\x00-\x1f<>]", "", body.name.strip())[:30]
    if not name:
        raise HTTPException(400, "이름을 입력하세요")
    runtime.accounts.update_user(u["id"], name=name)
    return me_out(runtime.accounts.user(u["id"]))
