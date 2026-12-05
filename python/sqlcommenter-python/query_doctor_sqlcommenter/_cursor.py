"""Builds the comment for the psycopg2 and psycopg cursor factories."""

from query_doctor_sqlcommenter import comment_sql
from query_doctor_sqlcommenter._caller import find_caller
from query_doctor_sqlcommenter.fastapi import get_fastapi_info
from query_doctor_sqlcommenter.flask import get_flask_info
from query_doctor_sqlcommenter.opentelemetry import get_opentelemetry_values


def get_framework_info():
    return get_flask_info() or get_fastapi_info()


class CursorTagger:
    def __init__(self, driver_info, attributes, with_opentelemetry, with_file):
        # The driver's own details, sent only when their with_ option is on.
        self.driver_info = driver_info
        self.attributes = attributes
        self.with_opentelemetry = with_opentelemetry
        self.with_file = with_file

    def tag(self, sql, double_percent):
        data = dict(self.driver_info)
        # Because psycopg is a plain database connectivity module,
        # folks using it in a web framework such as Flask or FastAPI will
        # use it in unison with that framework but initialize the parts disjointly,
        # unlike Django which uses ORMs directly as part of the framework.
        data.update(get_framework_info())
        # Filter down to just the requested attributes.
        data = {k: v for k, v in data.items() if self.attributes.get(k)}
        if self.with_opentelemetry:
            data.update(get_opentelemetry_values())
        if self.with_file:
            caller = find_caller()
            if caller is not None:
                data['file'] = caller.file
                data['func_name'] = caller.func_name
        return comment_sql(sql, data, double_percent)
