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

import os
import re

PG = os.environ.get('SQLCOMMENTER_PG')


def _database(name):
    if not PG:
        return {'ENGINE': 'django.db.backends.sqlite3', 'TEST': {'NAME': None}}
    user, password, host, port, database = re.fullmatch(r'([^:]+):([^@]*)@([^:]+):(\d+)/(.+)', PG).groups()
    return {
        'ENGINE': 'django.db.backends.postgresql',
        'NAME': database,
        'USER': user,
        'PASSWORD': password,
        'HOST': host,
        'PORT': port,
        'TEST': {'NAME': f'test_sqlcommenter_{name}'},
    }


# Postgres when SQLCOMMENTER_PG names one, as the end-to-end tests need; SQLite otherwise.
DATABASES = {
    'default': _database('default'),
    'other': _database('other'),
}

INSTALLED_APPS = ['google.cloud.sqlcommenter.django', 'tests.django']

MIDDLEWARE = ['google.cloud.sqlcommenter.django.middleware.SqlCommenter']

ROOT_URLCONF = 'tests.django.urls'

SECRET_KEY = 'commenter_tests_secret_key'

DEFAULT_AUTO_FIELD = 'django.db.models.AutoField'

USE_TZ = True
