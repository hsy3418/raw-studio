from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

MAX_REQUEST_BYTES = 65 * 1024 * 1024  # file plus bounded multipart overhead

ALLOWED_ORIGINS = {
    f"http://{host}:{port}" for host in ("localhost", "127.0.0.1") for port in (8000, 5173)
}


class LocalOnlyMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            if (scope["path"].startswith(("/api/export/", "/api/removed-images"))
                    or (scope["path"].startswith("/api/images/") and scope["path"].endswith("/remove"))):
                original_send = send

                async def no_store_send(message):
                    if message["type"] == "http.response.start":
                        from starlette.datastructures import MutableHeaders
                        MutableHeaders(scope=message)["Cache-Control"] = "no-store"
                    await original_send(message)

                send = no_store_send
            headers = dict(scope["headers"])
            host = headers.get(b"host", b"").decode("latin-1").split(":")[0]
            if host not in {"localhost", "127.0.0.1"}:
                await JSONResponse({"detail": "Invalid host"}, 400)(scope, receive, send)
                return
            origin = headers.get(b"origin")
            if (
                scope["method"] not in {"GET", "HEAD", "OPTIONS"}
                and origin is not None
                and origin.decode("latin-1") not in ALLOWED_ORIGINS
            ):
                await JSONResponse({"detail": "Origin not allowed"}, 403)(scope, receive, send)
                return
            limit = MAX_REQUEST_BYTES if scope["path"] == "/api/images" else 64 * 1024
            if scope["path"] == "/api/export/jobs" and scope["method"] == "POST":
                limit = 2 * 1024 * 1024
            try:
                length = int(headers.get(b"content-length", b"0"))
                if length < 0:
                    raise ValueError
            except ValueError:
                await JSONResponse({"detail": "Invalid content length"}, 400)(scope, receive, send)
                return
            if length > limit:
                await JSONResponse({"detail": "Request body too large"}, 413)(scope, receive, send)
                return
            total = 0
            original_receive = receive

            async def limited_receive():
                nonlocal total
                message = await original_receive()
                total += len(message.get("body", b""))
                if total > limit:
                    raise HTTPException(413, "Request body too large")
                return message

            receive = limited_receive
        await self.app(scope, receive, send)
