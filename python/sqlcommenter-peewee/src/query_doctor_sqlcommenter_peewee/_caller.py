"""Finds the application code that issued a statement."""
import functools
import itertools
import os
import sys
import sysconfig
from types import FrameType
from typing import Iterable, Iterator, NamedTuple, Optional

import peewee
import playhouse


class Caller(NamedTuple):
    # `path:line:column`, or `path:line` where Python has no column (before 3.11).
    file: str
    # The enclosing function's qualified name; None at module level, and before
    # Python 3.11 in a lambda or generator expression.
    func_name: Optional[str]


def _dir(path: str) -> str:
    return os.path.join(os.path.dirname(os.path.abspath(path)), "")


# Peewee is one module, so only that file is skipped: the directory holding a
# vendored peewee.py may hold the app's own code too.
_PEEWEE_FILE = os.path.abspath(peewee.__file__)
_PLAYHOUSE_DIR = _dir(playhouse.__file__)
_PEEWEE_ASYNC_BRIDGE = os.path.join(_PLAYHOUSE_DIR, "pwasyncio.py")
_OWN_DIRS = (_dir(__file__), _PLAYHOUSE_DIR)
_STDLIB_DIRS = tuple(
    {
        os.path.join(os.path.abspath(sysconfig.get_paths()[key]), "")
        for key in ("stdlib", "platstdlib")
    }
)
# Console scripts (`bin/gunicorn`, `bin/flask`) are the bottom frame of a server
# process; a query with nothing above them but libraries has no app caller.
_SCRIPTS_DIR = os.path.join(os.path.abspath(sysconfig.get_paths()["scripts"]), "")
_INSTALLED_SEGMENTS = (
    f"{os.sep}site-packages{os.sep}",
    f"{os.sep}dist-packages{os.sep}",
)


@functools.lru_cache(maxsize=4096)
def is_app_file(filename: str) -> bool:
    # `<frozen importlib._bootstrap>`, `<string>` and the like are not files.
    if filename.startswith("<"):
        return False
    path = os.path.abspath(filename)
    if path == _PEEWEE_FILE:
        return False
    if any(segment in path for segment in _INSTALLED_SEGMENTS):
        return False
    return not path.startswith(_OWN_DIRS + _STDLIB_DIRS + (_SCRIPTS_DIR,))


def _frames(start: Optional[FrameType]) -> Iterator[FrameType]:
    frame = start
    current = None
    while True:
        last = None
        while frame is not None:
            yield frame
            last = frame
            frame = frame.f_back
        # playhouse.pwasyncio runs the sync query in a greenlet whose stack ends in
        # its bridge; the code awaiting it is on the parent greenlet's stack. Any
        # other greenlet (a gevent worker, say) keeps to its own stack.
        if last is None or os.path.abspath(last.f_code.co_filename) != _PEEWEE_ASYNC_BRIDGE:
            return
        greenlet = sys.modules.get("greenlet")
        if greenlet is None:
            return
        current = (current or greenlet.getcurrent()).parent
        if current is None:
            return
        frame = current.gr_frame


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


# Before 3.12 these run as their own frame, called directly by the code holding them.
_COMPREHENSIONS = ("<listcomp>", "<setcomp>", "<dictcomp>")


def _func_name(frame: FrameType) -> Optional[str]:
    code = frame.f_code
    name = getattr(code, "co_qualname", None)
    if name is None:
        # Before 3.11 a code object has only its bare name, so a comprehension is
        # named through its caller, and a lambda or generator gets no name.
        if code.co_name in _COMPREHENSIONS and frame.f_back is not None:
            return _func_name(frame.f_back)
        name = code.co_name
    # SPEC.md names a lambda or comprehension after the function holding it:
    # `list_orders.<locals>.<lambda>` is `list_orders`. `<module>` has no name.
    parts = name.split(".")
    while parts and parts[-1].startswith("<"):
        parts.pop()
    return ".".join(parts) or None


def caller_from_frames(frames: Iterable[FrameType]) -> Optional[Caller]:
    for frame in frames:
        if not is_app_file(frame.f_code.co_filename):
            continue
        location = f"{os.path.abspath(frame.f_code.co_filename)}:{frame.f_lineno}"
        column = _column(frame)
        if column is not None:
            location += f":{column}"
        return Caller(location, _func_name(frame))
    return None


def find_caller() -> Optional[Caller]:
    return caller_from_frames(_frames(sys._getframe(1)))
