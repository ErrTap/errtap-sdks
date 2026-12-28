"""Turns exceptions and values into what ErrTap accepts."""

import math
import os
import re
import sys
import traceback
from types import FrameType
from typing import Any, Dict, Iterable, List, Optional, Tuple

from ._transport import encode

MAX_METADATA_BYTES = 32 * 1024
_SECRET = re.compile(r"password|passwd|passphrase|secret|authorization|cookie|token|api[-_]?key", re.I)
_LIBRARY = re.compile(r".*/((?:site|dist)-packages/.*|lib/python3[^/]*/.*)")

try:
    _ROOT = os.getcwd().replace("\\", "/").rstrip("/") + "/"
except OSError:  # the folder was deleted
    _ROOT = "\0"


def text(value: Any, limit: int) -> str:
    # Lone surrogates, which Python uses for undecodable file names, aren't valid UTF-8.
    return str(value)[:limit].encode("utf-8", "replace").decode("utf-8")


def clean(value: Any, depth: int = 0) -> Any:
    """Plain JSON data with secrets removed."""
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else str(value)
    if depth < 6:
        if isinstance(value, dict):
            return {
                text(key, 200): "[redacted]" if _SECRET.search(str(key)) else clean(item, depth + 1)
                for key, item in list(value.items())[:200]
            }
        if isinstance(value, (list, tuple, set, frozenset)):
            return [clean(item, depth + 1) for item in list(value)[:200]]
    return text(value, 8192)


def metadata(*parts: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Merges, cleans and drops the largest entries until ErrTap accepts the rest."""
    merged: Dict[str, Any] = {}
    for part in parts:
        merged.update(part or {})
    result = clean(merged)
    while len(encode(result)) > MAX_METADATA_BYTES:
        del result[max(result, key=lambda key: len(encode({key: result[key]})))]
    return result


def _path(raw: str) -> str:
    """The same on every machine, so one bug stays one issue."""
    path = raw.replace("\\", "/")
    library = _LIBRARY.match(path)
    if library:
        return library.group(1)
    return path[len(_ROOT):] if path.startswith(_ROOT) else path


def _lines(frames: Iterable[Tuple[FrameType, int]]) -> List[str]:
    lines = []
    for frame, line in frames:
        code = frame.f_code
        name = getattr(code, "co_qualname", code.co_name)  # Python 3.11+
        lines.append(f"    at {name} ({_path(code.co_filename)}:{line})")
    return lines


def describe(error: BaseException) -> str:
    try:
        return str(error) or type(error).__name__
    except Exception:
        return type(error).__name__


def stacktrace(error: BaseException, message: str) -> str:
    if error.__traceback__:
        frames = list(traceback.walk_tb(error.__traceback__))[::-1]  # newest first
    else:  # never raised: show where it was reported
        here = __file__.rpartition("_event")[0]
        frames = [f for f in traceback.walk_stack(sys._getframe()) if not f[0].f_code.co_filename.startswith(here)]
    return "\n".join([f"{type(error).__name__}: {message}", *_lines(frames[:100])])[:50_000]


def causes(error: BaseException) -> List[str]:
    """What led to this error: the raise ... from chain and exception groups."""
    found: List[str] = []
    seen = {id(error)}
    queue = [error]
    while queue and len(found) < 10:
        current = queue.pop(0)
        linked = current.__cause__ or (None if current.__suppress_context__ else current.__context__)
        for item in [linked, *getattr(current, "exceptions", ())]:
            if isinstance(item, BaseException) and id(item) not in seen:
                seen.add(id(item))
                queue.append(item)
                found.append(text(f"{type(item).__name__}: {describe(item)}", 500))
    return found[:10]
