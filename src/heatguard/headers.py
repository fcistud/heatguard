"""What every reply tells the browser: how long to keep it, and what the page may load."""
from __future__ import annotations

from starlette.datastructures import MutableHeaders
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

MOST_BYTES = 64 * 1024  # the longest question we answer is about half of this

EVERYWHERE = {
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
}
# The app loads nothing from anyone else. Its clock runs in a worker made from a blob.
APP_POLICY = (
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; "
    "worker-src 'self' blob:; connect-src 'self'; form-action 'self'; "
    + EVERYWHERE["Content-Security-Policy"]
)


class HeadersMiddleware:
    """Headers for every reply, and a limit on the size of a question."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope["path"]
        size = dict(scope["headers"]).get(b"content-length", b"0")
        if size.isdigit() and int(size) > MOST_BYTES:
            return await JSONResponse({"detail": "That is too much to ask at once."}, 413)(scope, receive, send)

        async def finish(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in EVERYWHERE.items():
                    headers.setdefault(name, value)
                if path.startswith("/dashboard"):
                    headers["Content-Security-Policy"] = APP_POLICY
                    # The name of a built file changes whenever what is in it does.
                    built = path.startswith("/dashboard/assets/") and message["status"] in (200, 304)
                    headers.setdefault(
                        "Cache-Control", "public, max-age=31536000, immutable" if built else "no-cache"
                    )
            await send(message)

        await self.app(scope, receive, finish)
