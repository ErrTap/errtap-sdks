import re
import sys
import uuid
from typing import Any

import errtap
from django.apps import AppConfig
from django.conf import settings
from django.core.signals import got_request_exception, request_started


class ErrTapConfig(AppConfig):
    name = "errtap.django"
    label = "errtap"

    def ready(self) -> None:
        if errtap.init(**getattr(settings, "ERRTAP", {})):
            request_started.connect(_on_start, dispatch_uid="errtap")
            got_request_exception.connect(_on_error, dispatch_uid="errtap")


def _on_start(environ: Any = None, scope: Any = None, **_: Any) -> None:
    """Workers reuse threads, so drop what the previous request set."""
    if environ is not None:
        incoming = environ.get("HTTP_X_REQUEST_ID", "")
    else:
        incoming = dict((scope or {}).get("headers", ())).get(b"x-request-id", b"").decode("latin-1")
    request_id = incoming if re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", incoming) else uuid.uuid4().hex
    errtap._scope.set({"context": {"requestId": request_id}})


def _on_error(request: Any = None, **_: Any) -> None:
    # The route, such as orders/<int:pk>/, never the address: that can hold private values.
    match = getattr(request, "resolver_match", None)
    # Only a user Django has already loaded, so this never runs a query.
    user = getattr(request, "_cached_user", None) or getattr(request, "_acached_user", None)
    if user is not None and (not user.is_authenticated or errtap._scope.get().get("user")):
        user = None  # anonymous, or the app has already called set_user
    errtap.capture_exception(
        sys.exc_info()[1],
        tags={"method": getattr(request, "method", None)},
        url="/" + re.sub(r"^\^?/?|\$$", "", match.route) if match else None,
        context={"view": match.view_name} if match else None,
        user={"id": str(user.pk)} if user is not None else None,
    )
