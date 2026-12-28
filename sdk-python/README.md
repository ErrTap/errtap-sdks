<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for Python

Find out when your Python app breaks. Django is built in, and there is nothing else to install.

## What it reports

- Errors in Django views and management commands
- Crashes in scripts and threads
- Your logs, and errors you catch yourself
- Cron jobs that fail or never run

It never sends form fields, headers, cookies, query strings or the values of your variables. Error messages are sent as they are, so [edit or drop events](#edit-or-drop-events) if yours contain private data.

## Install

You need Python 3.9 or later.

```bash
pip install errtap
```

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

Without a DSN the package stays off, so you can leave it unset on your own machine.

## Django

```python
# settings.py
INSTALLED_APPS = [
    "errtap.django",
    # your other apps
]

ERRTAP = {
    "dsn": os.environ.get("ERRTAP_DSN"),
    "environment": "production",
    "release": os.environ.get("GIT_SHA"),  # your version or commit SHA
}
```

Each error shows the route, such as `/orders/<int:pk>/`, a request ID, and the ID of the signed-in user. ErrTap uses the `x-request-id` header if there is one. Pages that aren't found and denied requests are left out.

**Check that it works.** Add this route for a moment, open it and look under **Issues**.

```python
def errtap_test(request):
    raise RuntimeError("Testing ErrTap")

urlpatterns = [path("errtap-test/", errtap_test)]
```

## Scripts and other apps

```python
import errtap

errtap.init(
    "https://et_<key>@api.errtap.com/<project>",
    environment="production",
    release="1.4.3",  # your version or commit SHA
)

raise RuntimeError("Testing ErrTap")
```

Leave out the DSN and release to read them from `ERRTAP_DSN` and `ERRTAP_RELEASE`.

## Report an error you catch

```python
try:
    charge(order)
except PaymentError as error:
    errtap.capture_exception(error, tags={"flow": "checkout"}, context={"order": order.id})
```

## Add details

These last until the end of the Django request:

```python
errtap.set_user({"id": str(user.pk)})
errtap.set_tag("area", "billing")
errtap.set_context(cart=cart.id)
```

Outside a request, use `with errtap.scope():` to remove them at the end of the block.

## Send your logs

```python
# settings.py
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {
        "errtap": {"class": "errtap.LogHandler", "level": "WARNING"},
        "console": {"class": "logging.StreamHandler"},
    },
    "root": {"handlers": ["errtap", "console"], "level": "INFO"},
}
```

Outside Django, use `logging.getLogger().addHandler(errtap.LogHandler())`.

Each line uses one log event. `logger.exception(...)` also creates an issue. Django logs a line with the page's path for every failed request.

### Celery

Celery logs the errors in your tasks, so the handler reports them too. Add it to the module that creates your Celery app:

```python
from celery import signals

@signals.after_setup_logger.connect
def add_errtap(logger, **kwargs):
    logger.addHandler(errtap.LogHandler())
```

Call `errtap.init()` in that module as well if you don't use Django.

## Watch a cron job

Copy the URL from your monitor in ErrTap:

```python
with errtap.cron(os.environ["ERRTAP_CRON_URL"]):
    send_invoices()
```

ErrTap tells you if the job fails, runs too long or never starts.

## Edit or drop events

```python
def before_send(event):
    if event.get("type") == "ConnectionResetError":
        return None  # drop it
    return event

errtap.init(before_send=before_send)
```

In tags, context and the user, values under names such as `password`, `token` or `api_key` are replaced with `[redacted]`.

## Options

| Option | What it does |
| --- | --- |
| `dsn` | Where to send events |
| `environment` | Default: `production` |
| `release` | Your version or commit SHA |
| `tags` | Labels added to every event |
| `before_send` | Edit or drop each event |
| `endpoint` | The full error URL. Only needed with a bare key |

Events are sent in the background and don't slow your app down. They are flushed when the program ends. Call `errtap.flush()` first if your platform freezes the process, as AWS Lambda does.

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)
