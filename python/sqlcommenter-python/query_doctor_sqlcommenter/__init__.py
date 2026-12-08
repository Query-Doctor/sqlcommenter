#!/usr/bin/python
#
# Copyright 2019 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

from ._serialize import already_has_trailing_comment, append_comment, serialize_tags


def generate_sql_comment(**meta):
    """
    Return a SQL comment with comma delimited key=value pairs created from
    **meta kwargs, sorted by key. Keys and values are encoded like JavaScript's
    encodeURIComponent, then `'` is escaped as `\\'`. A None or empty value is
    left out: `route=''` would read as a route.
    """
    values = ((key, value.decode() if isinstance(value, bytes) else value) for key, value in meta.items())
    return serialize_tags((key, value) for key, value in values if value is not None and value != '')


def add_sql_comment(sql, **meta):
    """
    Append the comment for **meta to `sql`, before a trailing `;`. A statement
    that already ends in a comment, or that is not a str, is returned unchanged.
    """
    return comment_sql(sql, meta, double_percent=False)


def comment_sql(sql, meta, double_percent):
    """
    add_sql_comment for the integrations. `double_percent` is for drivers that
    %-format the statement: the comment's URL encoding (`%2F`) must reach the
    database as written, so each `%` is sent as `%%`.
    """
    if not isinstance(sql, str) or already_has_trailing_comment(sql):
        return sql
    comment = generate_sql_comment(**meta)
    if not comment:
        return sql
    if double_percent:
        comment = comment.replace('%', '%%')
    return append_comment(sql, comment)
