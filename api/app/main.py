"""rhwp office API — 파일 저장소 + ONLYOFFICE 연동 + HWP 저장.

인증 모델: 계정(회원가입/로그인) → 세션 토큰을 Authorization: Bearer 로 보낸다.
각 계정은 내부 저장 폴더(ws)를 하나 가진다. 파일 공유는 (1) 특정 사용자에게 보기/편집 권한,
(2) 링크(X-Share 토큰, 로그인 없이) 두 가지. 관리자는 ADMIN_USERNAME/ADMIN_PASSWORD 로 자동 생성.
ONLYOFFICE 다운로드와 콜백 경로는 HMAC 서명으로 보호한다.
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager, suppress

from app.core.config import CORS_ORIGINS
from app.core.metrics import HTTPMetrics
from app.domains.auth.dependencies import admin_user
from app.container import error_logs, feedback_triage, fix_pipeline
from app.domains.admin import router as admin
from app.domains.auth import router as auth
from app.domains.drive import router as drive
from app.domains.feedback import router as feedback
from app.domains.files import router as files
from app.domains.office import router as office
from app.domains.office.preview import worker as preview_worker
from app.domains.office.service import autosave_loop
from app.domains.pipeline import router as pipeline
from app.domains.sharing import router as sharing
from app.domains.telemetry import router as telemetry
from app.domains.telemetry.service import RequestErrors
from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from prometheus_client import start_http_server
from starlette.exceptions import HTTPException as StarletteHTTPException


class GoogleCallbackAccessFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        # uvicorn 접근 로그의 요청 경로에는 Google 인가 코드가 포함될 수 있다.
        args = record.args
        return not (isinstance(args, tuple) and len(args) == 5
                    and str(args[2]).split("?", 1)[0] == "/api/auth/google/callback")


logging.getLogger("uvicorn.access").addFilter(GoogleCallbackAccessFilter())


@asynccontextmanager
async def lifespan(_app):
    import asyncio
    # 재시작 시 이전 리스너를 닫아 같은 포트를 다시 쓸 수 있게 한다.
    server, _ = start_http_server(9000)
    await asyncio.to_thread(error_logs.prune)
    task = asyncio.create_task(autosave_loop())
    preview_task = asyncio.create_task(preview_worker.run())
    prune_task = asyncio.create_task(error_logs.prune_daily())
    triage_task = asyncio.create_task(feedback_triage.run())
    try:
        yield
    finally:
        task.cancel()
        prune_task.cancel()
        triage_task.cancel()
        preview_task.cancel()
        with suppress(asyncio.CancelledError):
            await preview_task
        with suppress(asyncio.CancelledError):
            await triage_task
        server.shutdown()
        server.server_close()


app = FastAPI(lifespan=lifespan, title="rhwp office API", docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(StarletteHTTPException)
async def track_http_exception(request: Request, exc: StarletteHTTPException):
    if exc.status_code >= 500:
        request.state.error_log_http_exception = exc
    return await http_exception_handler(request, exc)


@app.exception_handler(RequestValidationError)
async def validate_request(request: Request, exc: RequestValidationError):
    # Pydantic validation details can contain the access token.
    route = getattr(request.scope.get("route"), "path", "")
    if route in {"/api/files/drive/import", "/api/files/{fid}/drive/save"}:
        return JSONResponse({"detail": "Google 드라이브 요청이 올바르지 않습니다"}, status_code=400)
    return await request_validation_exception_handler(request, exc)


app.include_router(pipeline.routes(fix_pipeline, admin_user, lambda: feedback_triage.wake.set()))
# 기존 경로 등록 순서를 유지한다.
app.include_router(telemetry.health_router)
app.include_router(office.rooms_router)
app.include_router(telemetry.router)
app.include_router(feedback.router)
app.include_router(telemetry.errors_router)
app.include_router(auth.router)
app.include_router(admin.router)
app.include_router(files.workspaces_router)
app.include_router(files.list_router)
app.include_router(files.folders_router)
app.include_router(files.create_router)
app.include_router(drive.import_router)
app.include_router(files.placement_router)
app.include_router(sharing.link_router)
app.include_router(files.detail_router)
app.include_router(sharing.router)
app.include_router(files.router)
app.include_router(office.router)
app.include_router(office.save_router)
app.include_router(drive.save_router)
app.include_router(files.conversion_router)
app.include_router(sharing.ws_router)

# FastAPI가 생성하는 서버 오류 응답에도 CORS와 요청 ID를 적용하고 계측한다.
app = CORSMiddleware(
    app,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "X-Share", "X-Client", "X-Base-Version", "Content-Type", "X-Request-ID"],
    expose_headers=["Content-Disposition", "X-File-Version", "X-Request-ID"],
    max_age=600,
)
app = HTTPMetrics(RequestErrors(app, error_logs))

