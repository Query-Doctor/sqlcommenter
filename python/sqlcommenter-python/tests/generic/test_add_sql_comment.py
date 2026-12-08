#!/usr/bin/python
#
# Copyright 2022 Google LLC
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

from unittest import TestCase

from query_doctor_sqlcommenter import add_sql_comment, comment_sql


class AddSqlCommentTests(TestCase):
    def test_no_args(self):
        self.assertEqual(add_sql_comment('Select 1'), 'Select 1')

    def test_end_comment_escaping(self):
        self.assertEqual("Select 1/*a='*%2Fabc'*/", add_sql_comment("Select 1", a='*/abc'))

    def test_bytes(self):
        self.assertEqual("Select 1/*a='*%2Fabc'*/", add_sql_comment("Select 1", a=b'*/abc'))

    def test_url_quoting(self):
        self.assertEqual("Select 1/*foo='bar%2Cbaz'*/", add_sql_comment("Select 1", foo='bar,baz'))

    def test_empty_values_add_no_comment(self):
        self.assertEqual('Select 1', add_sql_comment('Select 1', route='', method=None))

    def test_sql_with_semicolon(self):
        self.assertEqual("Select 1/*foo='bar%2Cbaz'*/;", add_sql_comment("Select 1;", foo='bar,baz'))

    def test_a_statement_that_already_ends_in_a_comment_is_unchanged(self):
        self.assertEqual("Select 1 /*app='mine'*/;", add_sql_comment("Select 1 /*app='mine'*/;", foo='bar'))

    def test_a_statement_that_is_not_a_string_is_unchanged(self):
        statement = b"Select 1"
        self.assertIs(add_sql_comment(statement, foo='bar'), statement)


class CommentSqlTests(TestCase):
    def test_percent_is_left_single_for_a_driver_that_does_not_format(self):
        self.assertEqual("Select 1/*foo='a%2Fb'*/", comment_sql("Select 1", {'foo': 'a/b'}, double_percent=False))

    def test_percent_is_doubled_for_a_driver_that_formats(self):
        self.assertEqual("Select %s/*foo='a%%2Fb'*/", comment_sql("Select %s", {'foo': 'a/b'}, double_percent=True))
