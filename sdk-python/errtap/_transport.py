"""Sends events in the background. Never raises into the application."""

import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
import uuid
from collections import deque
from email.utils import parsedate_to_datetime
from typing import Any, Deque, Optional, Tuple
from urllib.parse import urlsplit

MAX_PENDING = 100


def http_url(raw: str) -> Optional[Any]:
    try:
        url = urlsplit(raw)
        if url.scheme in ("http", "https") and url.hostname and not url.query and not url.fragment:
            url.port  # raises when out of range
            return url
    except ValueError:
        pass
    return None


def resolve(dsn: Optional[str], endpoint: Optional[str]) -> Optional[Tuple[str, str, str]]:
    """The key, error URL and log URL, or None when the DSN is missing or invalid."""
    key = (dsn or "").strip()
    url = http_url(key)
    if url and url.username:
        if url.password is not None:
            return None
        key = url.username
        endpoint = endpoint or f"{url.scheme}://{url.netloc.rpartition('@')[2]}/ingest/error"
    target = http_url(endpoint or "")
    if not re.fullmatch(r"et_[A-Za-z0-9_-]+", key) or not target or target.username:
        return None
    return key, endpoint or "", f"{target.scheme}://{target.netloc}/ingest/log"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any) -> None:
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def post(url: str, body: bytes, headers: dict, timeout: float = 5) -> Tuple[int, Any]:
    request = urllib.request.Request(url, body, headers, method="POST")
    try:
        with _opener.open(request, timeout=timeout) as response:
            return response.status, response.headers
    except urllib.error.HTTPError as error:
        with error:
            return error.code, error.headers


def _retry_after(headers: Any) -> float:
    raw = headers.get("Retry-After") or ""
    delay = 60.0
    try:
        delay = float(raw) if raw.isdigit() else parsedate_to_datetime(raw).timestamp() - time.time()
    except (TypeError, ValueError, OverflowError):
        pass
    if headers.get("X-ErrTap-Intake-Reason") in ("monthly_quota", "priority_reserve"):
        delay = min(delay, 3600)
    return max(delay, 0)


class Sender:
    """One per endpoint, so a flood of logs can't hold up an error."""

    def __init__(self, url: str, headers: dict) -> None:
        self.url = url
        self.headers = headers
        self._reset()
        if hasattr(os, "register_at_fork"):
            # Threads don't survive a fork, and gunicorn --preload forks after init().
            os.register_at_fork(after_in_child=self._reset)

    def _reset(self) -> None:
        self._wake = threading.Condition()
        self._queue: Deque[bytes] = deque()
        self._pending = 0
        self._paused_until = 0.0
        self._thread: Optional[threading.Thread] = None

    def send(self, body: bytes) -> None:
        with self._wake:
            if self._pending >= MAX_PENDING or time.monotonic() < self._paused_until:
                return
            self._pending += 1
            self._queue.append(body)
            if self._thread is None:
                self._thread = threading.Thread(target=self._run, name="errtap", daemon=True)
                try:
                    self._thread.start()
                except RuntimeError:  # the interpreter is shutting down
                    self._thread = None
            started = self._thread is not None
            self._wake.notify_all()
        if not started:
            self._next()

    def flush(self, timeout: float) -> bool:
        with self._wake:
            return self._wake.wait_for(lambda: self._pending == 0, timeout)

    def _run(self) -> None:
        while True:
            with self._wake:
                self._wake.wait_for(lambda: self._queue)
            self._next()

    def _next(self) -> None:
        with self._wake:
            body = self._queue.popleft()
        try:
            self._deliver(body)
        except Exception:
            pass  # losing one event is better than losing the thread
        finally:
            with self._wake:
                self._pending -= 1
                self._wake.notify_all()

    def _deliver(self, body: bytes) -> None:
        headers = {**self.headers, "Content-Type": "application/json", "Idempotency-Key": uuid.uuid4().hex}
        for attempt in range(3):
            if attempt:
                time.sleep(attempt * 0.2)
            if time.monotonic() < self._paused_until:
                return
            try:
                status, response = post(self.url, body, headers)
            except OSError:
                continue
            if status == 429:
                self._paused_until = time.monotonic() + _retry_after(response)
                return
            if status < 500 and status != 408:
                return


def encode(event: dict) -> bytes:
    return json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
