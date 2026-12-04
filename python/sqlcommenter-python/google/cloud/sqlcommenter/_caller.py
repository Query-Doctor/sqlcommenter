"""Finds the application code that issued a statement."""
import functools
import importlib.util
import itertools
import os
import sys
import sysconfig
from types import FrameType
from typing import Iterable, Iterator, NamedTuple, Optional


class Caller(NamedTuple):
    # `path:line:column`, or `path:line` where Python has no column (before 3.11).
    file: str
    # The enclosing function's qualified name; None at module level or in a lambda.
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


@functools.lru_cache(maxsize=4096)
def is_app_file(filename: str) -> bool:
    # `<frozen importlib._bootstrap>`, `<string>` and the like are not files.
    if filename.startswith("<"):
        return False
    path = os.path.abspath(filename)
    if any(segment in path for segment in _INSTALLED_SEGMENTS):
        return False
    return not path.startswith(
        (_OWN_DIR, _SCRIPTS_DIR) + _LIBRARY_DIRS + _STDLIB_DIRS
    )


def _is_entry_script(frame: FrameType) -> bool:
    # Django's generated manage.py, run as a script: under `manage.py migrate` or
    # `manage.py runserver --nothreading` it is the only frame outside Django,
    # and naming it would pin Django's own queries on it. A custom command's
    # handle() is still found above it.
    return (
        frame.f_globals.get("__name__") == "__main__"
        and os.path.basename(frame.f_code.co_filename) == "manage.py"
    )


def _frames(start: Optional[FrameType]) -> Iterator[FrameType]:
    frame = start
    while frame is not None:
        yield frame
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
    name = getattr(code, "co_qualname", code.co_name)
    # `<module>`, `<lambda>`, `<listcomp>`: no name a reader could search for.
    if name.rsplit(".", 1)[-1].startswith("<"):
        return None
    return name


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
