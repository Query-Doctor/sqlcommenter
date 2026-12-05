"""Finds the application code that issued a statement."""
import asyncio
import functools
import gc
import importlib.util
import inspect
import itertools
import os
import sys
import sysconfig
from types import FrameType
from typing import Iterable, Iterator, NamedTuple, Optional


class Caller(NamedTuple):
    # `path:line:column`, or `path:line` where Python has no column (before 3.11).
    file: str
    # The enclosing function's qualified name, a lambda's or comprehension's holder;
    # None at module level, and in a lambda or comprehension before 3.11.
    func_name: Optional[str]


def _dir(path: str) -> str:
    return os.path.join(os.path.dirname(os.path.abspath(path)), "")


def _package_dir(name: str) -> Optional[str]:
    # find_spec locates a top-level package without importing it.
    spec = importlib.util.find_spec(name)
    if spec is None or not spec.submodule_search_locations:
        return None
    return os.path.join(os.path.abspath(list(spec.submodule_search_locations)[0]), "")


# The frameworks and drivers this package hooks into, for when one runs from a
# source checkout rather than site-packages.
_LIBRARIES = ("django", "flask", "werkzeug", "fastapi", "starlette", "psycopg", "psycopg2")
_LIBRARY_DIRS = tuple(d for d in map(_package_dir, _LIBRARIES) if d is not None)
_OWN_DIR = _dir(__file__)
_ASGIREF_DIR = _package_dir("asgiref")
# Django's async ORM (`await Book.objects.aget()`) runs the query through
# asgiref's sync_to_async on a worker thread, whose stack holds only asgiref,
# Django and the standard library.
_ASGIREF_SYNC = os.path.join(_ASGIREF_DIR, "sync.py") if _ASGIREF_DIR else None
_STDLIB_DIRS = tuple(
    {
        os.path.join(os.path.abspath(sysconfig.get_paths()[key]), "")
        for key in ("stdlib", "platstdlib")
    }
)
# Console scripts (`bin/gunicorn`, `bin/celery`, `bin/django-admin`) are the bottom
# frame of a server or worker process; a query with nothing above them but
# libraries has no app caller.
_SCRIPTS_DIR = os.path.join(os.path.abspath(sysconfig.get_paths()["scripts"]), "")
_INSTALLED_SEGMENTS = (
    f"{os.sep}site-packages{os.sep}",
    f"{os.sep}dist-packages{os.sep}",
)


def _with_real_paths(dirs: Iterable[str]) -> tuple:
    # A frame's file can be named through a symlink or through its target:
    # Homebrew's sysconfig gives the stdlib as /opt/homebrew/opt/python@3.12/...,
    # while its frames name /opt/homebrew/Cellar/python@3.12/3.12.x/....
    return tuple({form for d in dirs for form in (d, os.path.join(os.path.realpath(d), ""))})


_NOT_APP_DIRS = _with_real_paths((_OWN_DIR, _SCRIPTS_DIR) + _LIBRARY_DIRS + _STDLIB_DIRS)


@functools.lru_cache(maxsize=4096)
def is_app_file(filename: str) -> bool:
    # `<frozen importlib._bootstrap>`, `<string>` and the like are not files.
    if filename.startswith("<"):
        return False
    path = os.path.abspath(filename)
    if any(segment in path for segment in _INSTALLED_SEGMENTS):
        return False
    return not path.startswith(_NOT_APP_DIRS)


def _is_entry_script(frame: FrameType) -> bool:
    # Django's generated manage.py, run as a script: under `manage.py migrate` or
    # `manage.py runserver --nothreading` it is the only frame outside Django,
    # and naming it would pin Django's own queries on it. A custom command's
    # handle() is still found above it.
    return (
        frame.f_globals.get("__name__") == "__main__"
        and os.path.basename(frame.f_code.co_filename) == "manage.py"
    )


def _is_asgiref_sync(frame: FrameType, name: str) -> bool:
    return frame.f_code.co_name == name and os.path.abspath(frame.f_code.co_filename) == _ASGIREF_SYNC


def _awaited_async_generator(awaitable):
    # `async for` awaits an async_generator_asend, and anext() an anext_awaitable
    # holding one. Neither has a frame or an attribute naming what it wraps; the
    # garbage collector's referents of it do.
    referents = gc.get_referents(awaitable)
    return next((ref for ref in referents if inspect.isasyncgen(ref)), None) or next(
        (ref for ref in referents if type(ref).__name__ == "async_generator_asend"), None
    )


def _coroutine_frames(coro) -> list:
    """The frames of `coro` and of each coroutine or async generator it awaits, outermost first."""
    frames = []
    seen = set()
    while coro is not None and id(coro) not in seen:
        seen.add(id(coro))
        frame = (
            getattr(coro, "cr_frame", None) or getattr(coro, "gi_frame", None) or getattr(coro, "ag_frame", None)
        )
        if frame is None:
            coro = _awaited_async_generator(coro)
            continue
        frames.append(frame)
        coro = (
            getattr(coro, "cr_await", None) or getattr(coro, "gi_yieldfrom", None) or getattr(coro, "ag_await", None)
        )
    return frames


def _awaiting_frames(thread_handler: FrameType) -> Iterator[FrameType]:
    """The frames of the coroutine that awaits this sync_to_async call, innermost first.

    SyncToAsync.__call__ hands its `child` (the sync function with its
    arguments bound) to thread_handler on the worker thread, then awaits the
    result on the event loop. The task whose await chain holds the __call__
    frame with that same `child` is the one waiting for this query.
    """
    local_vars = thread_handler.f_locals
    loop, args = local_vars.get("loop"), local_vars.get("args")
    if loop is None or not args:
        return
    child = args[-1]
    try:
        tasks = asyncio.all_tasks(loop)
    except RuntimeError:
        return
    for task in tasks:
        chain = _coroutine_frames(task.get_coro())
        for index, frame in enumerate(chain):
            if _is_asgiref_sync(frame, "__call__") and frame.f_locals.get("child") is child:
                yield from reversed(chain[:index])
                return


def _frames(start: Optional[FrameType]) -> Iterator[FrameType]:
    frame = start
    while frame is not None:
        yield frame
        # The coroutine awaiting sync_to_async called this thread's frames above
        # thread_handler, so its frames come next. Below thread_handler is
        # either a worker thread's loop or, under async_to_sync, the sync code
        # that started the event loop.
        if _ASGIREF_SYNC and _is_asgiref_sync(frame, "thread_handler"):
            yield from _awaiting_frames(frame)
        frame = frame.f_back


def _column(frame: FrameType) -> Optional[int]:
    positions = getattr(frame.f_code, "co_positions", None)
    if positions is None or frame.f_lasti < 0:
        return None
    # One entry per 2-byte code unit, so the current instruction is f_lasti // 2.
    position = next(itertools.islice(positions(), frame.f_lasti // 2, None), None)
    if position is None or position[2] is None:
        return None
    # Python counts columns from 0, stack traces in the Node packages from 1.
    return position[2] + 1


def _func_name(frame: FrameType) -> Optional[str]:
    code = frame.f_code
    # `place_order.<locals>.<lambda>`. Before 3.11 there is only `<lambda>`.
    parts = getattr(code, "co_qualname", code.co_name).split(".")
    # A lambda, comprehension or generator expression is named after the
    # function that holds it (SPEC.md 2.2); `<module>` has no name to give.
    while parts and parts[-1].startswith("<"):
        parts.pop()
        if parts and parts[-1] == "<locals>":
            parts.pop()
    return ".".join(parts) or None


def caller_from_frames(frames: Iterable[FrameType]) -> Optional[Caller]:
    for frame in frames:
        if not is_app_file(frame.f_code.co_filename) or _is_entry_script(frame):
            continue
        location = f"{os.path.abspath(frame.f_code.co_filename)}:{frame.f_lineno}"
        column = _column(frame)
        if column is not None:
            location += f":{column}"
        return Caller(location, _func_name(frame))
    return None


def find_caller() -> Optional[Caller]:
    return caller_from_frames(_frames(sys._getframe(1)))
