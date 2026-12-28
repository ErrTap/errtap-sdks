import json
import unittest

from test_errtap import DSN, errtap, received

try:
    import django
except ImportError:
    django = None


@unittest.skipUnless(django, "needs Django")
class DjangoTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from django.conf import settings

        settings.configure(
            SECRET_KEY="test", ALLOWED_HOSTS=["*"], ROOT_URLCONF=__name__,
            INSTALLED_APPS=["errtap.django"], ERRTAP={"dsn": DSN, "environment": "staging"},
        )
        django.setup()

    def test_failed_requests_only_and_nothing_carries_over(self):
        from django.test import Client

        received.clear()
        client = Client(raise_request_exception=False)
        failed = client.post("/orders/7/?token=s3cr3t", {"password": "hunter2"}, HTTP_X_REQUEST_ID="rid-1")
        self.assertEqual(failed.status_code, 500)
        self.assertEqual(client.get("/missing/").status_code, 404)
        self.assertEqual(client.get("/plain/").status_code, 500)
        self.assertTrue(errtap.flush())

        first, second = [event for _, _, event in received]
        self.assertEqual((first["type"], first["url"], first["environment"]), ("ValueError", "/orders/<int:pk>/", "staging"))
        self.assertEqual((first["tags"], first["context"]["requestId"]), ({"method": "POST", "area": "billing"}, "rid-1"))
        self.assertEqual((second["url"], second["tags"]), ("/plain/", {"method": "GET"}))
        self.assertNotEqual(second["context"]["requestId"], "rid-1")
        self.assertNotRegex(json.dumps([first, second]), "s3cr3t|hunter2")


def order(request, pk):
    errtap.set_tag("area", "billing")
    raise ValueError("order lookup")


def missing(request):
    from django.http import Http404

    raise Http404


def plain(request):
    raise RuntimeError("plain")


if django:
    from django.urls import path, re_path

    urlpatterns = [path("orders/<int:pk>/", order), path("missing/", missing), re_path(r"^plain/$", plain)]
