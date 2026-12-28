import re

from fastapi import HTTPException
from pydantic import ValidationError

from .schemas import Feedback
from .triage import FeedbackTriage as FeedbackTriage


def validate_feedback(raw):
    try:
        body = Feedback.model_validate_json(raw)
    except ValidationError:
        raise HTTPException(422, "의견 입력 내용을 확인해 주세요") from None
    message = body.message.strip()
    if len(message) < 5:
        raise HTTPException(422, "내용을 5자 이상 입력해 주세요")
    email = (body.email or "").strip() or None
    if email and not re.fullmatch(
        r"[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*"
        r"@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+",
        email, re.I | re.ASCII,
    ):
        raise HTTPException(422, "이메일 주소를 확인해 주세요")
    if body.errors and not body.session_id:
        raise HTTPException(422, "오류 기록의 세션 ID가 필요합니다")
    return body, message, email
