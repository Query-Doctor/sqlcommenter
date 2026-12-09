"""A project whose middleware queries on every request before Django resolves the URL, as a session lookup does."""
from django.db import connection
from django.http import HttpResponse
from django.urls import include, path


def query(label):
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT %s AS {label}", [1])


class SessionLookup:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        query("session_lookup")
        return self.get_response(request)


def show_thing(request, version, pk):
    query("in_view")
    return HttpResponse()


def not_found(request, exception):
    query("in_view")
    return HttpResponse(status=404)


things = ([path("things/<int:pk>/", show_thing, name="thing")], "things")

urlpatterns = [
    path("api/<str:version>/", include(things, namespace="v")),
]

handler404 = not_found
