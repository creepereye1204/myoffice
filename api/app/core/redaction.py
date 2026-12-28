from contextvars import ContextVar

PRIVATE_VALUES: ContextVar[list | None] = ContextVar("error_private_values", default=None)


def remember_document(meta):
    private_values = PRIVATE_VALUES.get()
    if private_values is not None:
        name = meta.get("name", "")
        private_values.extend((name, name.rsplit(".", 1)[0], (meta.get("share") or {}).get("token")))
