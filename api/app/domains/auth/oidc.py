"""Google OIDC 클레임 검증과 로그인 경로 확인."""
import re


def validate_id_token_claims(claims: dict, client_id: str, nonce: str, now: float) -> None:
    exp = claims.get("exp")
    sub = claims.get("sub")
    if (
        claims.get("iss") not in ("https://accounts.google.com", "accounts.google.com")
        or claims.get("aud") != client_id
        or claims.get("azp", client_id) != client_id
        or type(exp) is not int
        or exp <= now - 30
        or claims.get("nonce") != nonce
        or claims.get("email_verified") is not True
        or not isinstance(sub, str)
        or not sub.strip()
        or len(sub) > 255
    ):
        raise ValueError("Google ID 토큰의 클레임이 올바르지 않습니다")


def safe_next(path: str) -> str:
    # 브라우저는 역슬래시와 제어 문자가 섞인 경로도 외부 주소로 해석할 수 있다.
    if path.startswith("/") and not path.startswith("//") and not re.search(r"[\\\x00-\x1f\x7f]", path):
        return path
    return "/"
