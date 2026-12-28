"""Report errors and logs from Python to ErrTap. https://docs.errtap.com/platforms/python"""

import atexit
import logging
import os
import platform
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any, Callable, Dict, Iterator, Optional

from . import _event, _transport

__version__ = "0.1.0"
__all__ = [
    "init", "capture_exception", "capture_message", "scope", "set_tag", "set_user", "set_context",
    "LogHandler", "check_in", "cron", "flush",
]

Fields = Dict[str, Any]
BeforeSend = Callable[[Fields], Optional[Fields]]
_AGENT = {"User-Agent": f"errtap-python/{__version__}"}
_IDENTITY = {
    "sdk": "python",
    "sdkName": "errtap-python",
    "sdkVersion": __version__,
    "python": platform.python_version(),
}


class _Client:
    def __init__(self, key: str, errors: str, logs: str, defaults: Fields, tags: Fields,
                 before_send: Optional[BeforeSend]) -> None:
        headers = {**_AGENT, "Authorization": f"DSN {key}"}
        self.errors = _transport.Sender(errors, headers)
        self.logs = _transport.Sender(logs, headers)
        self.defaults = defaults
        self.tags = tags
        self.before_send = before_send

    def submit(self, sender: _transport.Sender, event: Fields, tags: Optional[Fields],
               context: Optional[Fields]) -> None:
        current = _scope.get()
        event = {
            **self.defaults,
            **event,
            "tags": _event.metadata(self.tags, current.get("tags"), tags),
            "context": _event.metadata(current.get("context"), context, _IDENTITY),
        }
        if self.before_send:
            result = self.before_send(event)
            if not result:
                return
            event = result
        sender.send(_transport.encode(event))


_client: Optional[_Client] = None
_scope: ContextVar[Fields] = ContextVar("errtap", default={})
_hooks: Optional[tuple] = None


def init(dsn: Optional[str] = None, *, environment: str = "production", release: Optional[str] = None,
         tags: Optional[Fields] = None, before_send: Optional[BeforeSend] = None,
         endpoint: Optional[str] = None) -> bool:
    """Start reporting. Returns False, and does nothing, without a valid DSN.

    The DSN and release fall back to ERRTAP_DSN and ERRTAP_RELEASE.
    """
    global _client, _hooks
    target = _transport.resolve(dsn or os.environ.get("ERRTAP_DSN"), endpoint)
    if not target:
        _client = None
        return False
    release = release or os.environ.get("ERRTAP_RELEASE")
    defaults: Fields = {"environment": _event.text(environment, 100)}
    if release:
        defaults["release"] = _event.text(release, 100)
    _client = _Client(*target, defaults, dict(tags or {}), before_send)
    if _hooks is None:
        _hooks = (sys.excepthook, threading.excepthook)
        sys.excepthook = _on_crash
        threading.excepthook = _on_thread_crash
        atexit.register(flush)
    return True


def _on_crash(kind: Any, error: Any, trace: Any) -> None:
    if not issubclass(kind, KeyboardInterrupt):
        capture_exception(error, level="fatal")
    _hooks[0](kind, error, trace)  # type: ignore[index]


def _on_thread_crash(args: Any) -> None:
    if args.exc_value is not None and not issubclass(args.exc_type, SystemExit):
        capture_exception(args.exc_value, context={"thread": args.thread.name if args.thread else None})
    _hooks[1](args)  # type: ignore[index]


def capture_exception(error: Optional[BaseException] = None, *, tags: Optional[Fields] = None,
                      context: Optional[Fields] = None, user: Optional[Fields] = None, url: Optional[str] = None,
                      level: str = "error", fingerprint: Optional[str] = None) -> None:
    """Report an exception. Inside an except block you can leave the error out.

    The same exception object is only reported once.
    """
    client = _client
    if error is None:
        error = sys.exc_info()[1]
    if client is None or error is None or getattr(error, "__errtap__", False):
        return
    try:
        message = _event.text(_event.describe(error), 2000)
        event: Fields = {
            "message": message,
            "type": _event.text(type(error).__name__, 200),
            "stacktrace": _event.text(_event.stacktrace(error, message), 50_000),
            "level": level,
        }
        causes = _event.causes(error)
        _submit_error(client, event, tags, {**(context or {}), **({"causes": causes} if causes else {})},
                      user, url, fingerprint)
        error.__errtap__ = True  # type: ignore[attr-defined]
    except Exception:
        pass  # reporting must never break the application


def capture_message(message: str, *, level: str = "error", tags: Optional[Fields] = None,
                    context: Optional[Fields] = None, user: Optional[Fields] = None, url: Optional[str] = None,
                    fingerprint: Optional[str] = None) -> None:
    """Create an issue without an exception."""
    client = _client
    if client is None or not message:
        return
    try:
        event = {"message": _event.text(message, 2000), "type": "Message", "level": level}
        _submit_error(client, event, tags, context, user, url, fingerprint)
    except Exception:
        pass


def _submit_error(client: _Client, event: Fields, tags: Optional[Fields], context: Optional[Fields],
                  user: Optional[Fields], url: Optional[str], fingerprint: Optional[str]) -> None:
    current = _scope.get()
    user = user or current.get("user")
    url = url or current.get("url")
    if user:
        event["user"] = _event.metadata(user)
    if url:
        event["url"] = _event.text(url.split("?", 1)[0].split("#", 1)[0], 2000)
    if fingerprint:
        event["fingerprint"] = _event.text(fingerprint, 200)
    client.submit(client.errors, event, tags, context)


def _update(**changes: Any) -> None:
    _scope.set({**_scope.get(), **changes})


def set_tag(name: str, value: Any) -> None:
    """Label everything reported from here to the end of the request or scope."""
    _update(tags={**_scope.get().get("tags", {}), name: value})


def set_context(**fields: Any) -> None:
    """Add details to everything reported from here to the end of the request or scope."""
    _update(context={**_scope.get().get("context", {}), **fields})


def set_user(user: Optional[Fields]) -> None:
    """Say who was affected, such as {"id": "42"}. An ID is enough."""
    _update(user=user)


@contextmanager
def scope() -> Iterator[None]:
    """Tags, context and the user set inside are removed at the end."""
    token = _scope.set(dict(_scope.get()))
    try:
        yield
    finally:
        _scope.reset(token)


class LogHandler(logging.Handler):
    """Sends Python logs to ErrTap. An error logged with its exception also creates an issue."""

    def __init__(self, level: Any = logging.WARNING) -> None:
        super().__init__(level)

    def emit(self, record: logging.LogRecord) -> None:
        client = _client
        if client is None:
            return
        try:
            error = record.exc_info[1] if record.exc_info else None
            context = {"logger": record.name}
            if error is not None and record.levelno >= logging.ERROR:
                capture_exception(error, context=context)
            level = ("error" if record.levelno >= logging.ERROR else "warning" if record.levelno >= logging.WARNING
                     else "info" if record.levelno >= logging.INFO else "debug")
            message = _event.text(record.getMessage(), 8192)
            if message:
                client.submit(client.logs, {"message": message, "level": level}, None, context)
        except Exception:
            self.handleError(record)


def check_in(url: str, status: str = "success", *, run_id: Optional[str] = None,
             duration: Optional[float] = None, error: Optional[str] = None) -> bool:
    """Tell a cron monitor how a job is going: "start", "success" or "failure". Duration is in seconds."""
    body: Fields = {"status": status}
    if run_id:
        body["runId"] = run_id
    if duration is not None:
        body["durationMs"] = min(int(duration * 1000), 2147483647)
    if error:
        body["error"] = _event.text(error, 1000)
    try:
        headers = {**_AGENT, "Content-Type": "application/json"}
        return 200 <= _transport.post(url, _transport.encode(body), headers)[0] < 300
    except (OSError, ValueError):
        return False


@contextmanager
def cron(url: str) -> Iterator[None]:
    """Wrap a scheduled job, so ErrTap knows when it starts, finishes, fails or never runs."""
    run_id = uuid.uuid4().hex
    began = time.monotonic()
    check_in(url, "start", run_id=run_id)
    try:
        yield
    except BaseException as error:
        if isinstance(error, SystemExit) and not error.code:
            check_in(url, "success", run_id=run_id, duration=time.monotonic() - began)
            raise
        if isinstance(error, Exception):
            capture_exception(error)
        check_in(url, "failure", run_id=run_id, duration=time.monotonic() - began, error=type(error).__name__)
        raise
    check_in(url, "success", run_id=run_id, duration=time.monotonic() - began)


def flush(timeout: float = 5) -> bool:
    """Wait for events to be sent. This happens by itself when your program ends."""
    client = _client
    if client is None:
        return True
    ends = time.monotonic() + timeout
    return client.errors.flush(timeout) and client.logs.flush(max(ends - time.monotonic(), 0))
