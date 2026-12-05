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

import asyncio
import threading

from django.http import HttpResponse

from .models import Author, Book


def home(request):
    list(Author.objects.all().using('default'))
    return HttpResponse()


def home_other_db(request):
    list(Author.objects.all().using('other'))
    return HttpResponse()


def book_titles(request):
    # One query for the books, then one per book for its author: the N+1.
    titles = [f'{book.title} by {book.author.name}' for book in Book.objects.order_by('id')]
    return HttpResponse(', '.join(titles))


async def book_count(request):
    count = await Book.objects.acount()
    return HttpResponse(str(count))


class Meeting:
    """Holds each request until `size` requests are in their views, so they overlap for real."""

    def __init__(self, size):
        self.barrier = threading.Barrier(size, timeout=10)
        self.size = size
        self.arrived = 0
        self.everyone = None

    def wait(self):
        self.barrier.wait()

    async def await_all(self):
        # asyncio.Barrier is 3.11 and later.
        if self.everyone is None:
            self.everyone = asyncio.Event()
        self.arrived += 1
        if self.arrived == self.size:
            self.everyone.set()
        await asyncio.wait_for(self.everyone.wait(), 10)


meeting = None


def count_ursulas():
    return Author.objects.filter(name='Ursula').count()


def meet_then_count(request):
    meeting.wait()
    return HttpResponse(str(count_ursulas()))


async def ameet_then_count(request):
    await meeting.await_all()
    return HttpResponse(str(await Author.objects.filter(name='Ursula').acount()))


def home_prepared(request):
    list(Author.objects.using('prepared').filter(name='Ursula'))
    return HttpResponse()
