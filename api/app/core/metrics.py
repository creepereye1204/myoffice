from __future__ import annotations

import time

from app.core.config import BYTE_BUCKETS, HTTP_METHODS, TIME_BUCKETS, TIMING_ORIGINS
from prometheus_client import Counter, Histogram
from starlette.datastructures import MutableHeaders

HTTP_DURATION = Histogram("myoffice_http_request_duration_seconds", "응답 헤더까지 걸린 시간",
                          ["method", "route", "status"], buckets=TIME_BUCKETS)
HTTP_RESPONSE_BYTES = Histogram("myoffice_http_response_bytes", "응답 본문 바이트", ["route"], buckets=BYTE_BUCKETS)
HTTP_REQUEST_BYTES = Histogram("myoffice_http_request_bytes", "읽은 요청 본문 바이트", ["route"], buckets=BYTE_BUCKETS)
OO_CONVERT = Histogram("myoffice_oo_convert_seconds", "문서 변환과 결과 다운로드 시간", ["to"], buckets=TIME_BUCKETS)
OO_FORCESAVE = Histogram("myoffice_oo_forcesave_seconds", "강제 저장 확인 시간", ["result"], buckets=TIME_BUCKETS)


RUM_DURATION = Histogram("myoffice_rum_segment_seconds", "브라우저 구간별 시간",
                         ["kind", "segment", "page"], buckets=TIME_BUCKETS)
RUM_TRANSFER = Histogram("myoffice_rum_transfer_bytes", "브라우저 전송 바이트",
                         ["kind", "page"], buckets=BYTE_BUCKETS)
RUM_RESOURCES = Counter("myoffice_rum_resources_total", "브라우저 리소스 수", ["kind", "cached", "page"])
FEEDBACK_TOTAL = Counter("myoffice_feedback_total", "접수한 의견 수", ["kind"])


class HTTPMetrics:
    """본문을 미리 읽거나 버퍼링하지 않고 ASGI 메시지를 계측한다."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = time.perf_counter()
        elapsed = None
        status = 500
        request_bytes = response_bytes = 0

        async def counted_receive():
            nonlocal request_bytes
            message = await receive()
            if message["type"] == "http.request":
                request_bytes += len(message.get("body", b""))
            return message

        async def counted_send(message):
            nonlocal elapsed, status, response_bytes
            if message["type"] == "http.response.start":
                status = message["status"]
                elapsed = time.perf_counter() - started
                if TIMING_ORIGINS:
                    MutableHeaders(scope=message)["Timing-Allow-Origin"] = TIMING_ORIGINS
            await send(message)
            if message["type"] == "http.response.body" and scope["method"] != "HEAD":
                response_bytes += len(message.get("body", b""))

        try:
            await self.app(scope, counted_receive, counted_send)
        finally:
            route = getattr(scope.get("route"), "path", "other")
            method = scope["method"] if scope["method"] in HTTP_METHODS else "OTHER"
            HTTP_DURATION.labels(method, route, status).observe(
                elapsed if elapsed is not None else time.perf_counter() - started
            )
            HTTP_REQUEST_BYTES.labels(route).observe(request_bytes)
            HTTP_RESPONSE_BYTES.labels(route).observe(response_bytes)
