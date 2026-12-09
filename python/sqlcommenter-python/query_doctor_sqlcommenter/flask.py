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

from importlib.metadata import version

try:
    import flask
    from flask import request
except ImportError:
    flask = None
else:
    # flask.__version__ is deprecated since Flask 3.0 and goes in 3.2.
    _FRAMEWORK = 'flask:%s' % version('flask')


def get_flask_info():
    """
    Get available info from the current flask request, if we're in a
    flask request-response cycle. Else, return an empty dict.
    """
    info = {}
    if flask and flask.has_request_context():
        info['framework'] = _FRAMEWORK
        if request.endpoint:
            info['controller'] = request.endpoint
        if request.url_rule and request.url_rule.rule:
            # The rule is relative to the app. An app served under a prefix, such
            # as by Werkzeug's DispatcherMiddleware, has that prefix in script_root.
            info['route'] = request.script_root + request.url_rule.rule
        info['method'] = request.method
    return info
