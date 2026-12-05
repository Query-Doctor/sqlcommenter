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

from django.urls import include, path, re_path

from . import views

urlpatterns = [
    path('', views.home, name='home'),
    path('path/', views.home, name='some-path'),
    path('other/', views.home_other_db, name='some-other-db-path'),
    path('app-urls/', include('tests.django.app_urls')),
    path('books/', views.book_titles, name='book-titles'),
    path('books/count/', views.book_count, name='book-count'),
    path('authors/<int:pk>/', views.home, name='author'),
    re_path(r'^archive/(?P<year>[0-9]{4})/$', views.home, name='archive'),
    path('meet/a/', views.meet_then_count, name='meet-a'),
    path('meet/b/', views.meet_then_count, name='meet-b'),
    path('ameet/a/', views.ameet_then_count, name='ameet-a'),
    path('ameet/b/', views.ameet_then_count, name='ameet-b'),
    path('prepared/a/', views.home_prepared, name='prepared-a'),
    path('prepared/b/', views.home_prepared, name='prepared-b'),
]
