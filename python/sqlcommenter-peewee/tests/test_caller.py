import functools
import os
import sys
import sysconfig

import peewee
import playhouse
import pytest

from query_doctor_sqlcommenter_peewee._caller import caller_from_frames, find_caller, is_app_file

HERE = os.path.abspath(__file__)


def _compiled_call(filename):
    """A function whose code object claims to live at `filename`, and calls `fn`."""
    namespace = {}
    exec(compile("def call(fn):\n    return fn()\n", filename, "exec"), namespace)
    return namespace["call"]


through_site_packages = _compiled_call("/venv/lib/python3.12/site-packages/somelib/run.py")
through_dist_packages = _compiled_call("/usr/lib/python3/dist-packages/somelib/run.py")
through_stdlib = _compiled_call(os.path.join(sysconfig.get_paths()["stdlib"], "fake_stdlib.py"))
through_peewee = _compiled_call(peewee.__file__)
through_playhouse = _compiled_call(os.path.join(os.path.dirname(playhouse.__file__), "pool.py"))
# A console script such as `bin/gunicorn` or `bin/flask` is not app code.
through_console_script = _compiled_call(os.path.join(sysconfig.get_paths()["scripts"], "gunicorn"))


def issue_query():
    return find_caller()  # the call site under test


ISSUE_LINE = issue_query.__code__.co_firstlineno + 1


def test_the_first_app_frame_is_the_caller():
    caller = find_caller()
    expected_line = sys._getframe().f_lineno - 1
    path, line = caller.file.split(":")[:2]
    assert (path, int(line)) == (HERE, expected_line)


@pytest.mark.parametrize(
    "through",
    [
        through_site_packages,
        through_dist_packages,
        through_stdlib,
        through_peewee,
        through_playhouse,
        through_console_script,
    ],
)
def test_library_stdlib_and_entry_script_frames_are_skipped(through):
    caller = through(lambda: through(issue_query))
    assert caller.file.startswith(f"{HERE}:{ISSUE_LINE}")


def test_only_peewee_py_itself_is_skipped_not_its_directory(tmp_path):
    # A vendored or source-checkout peewee.py sits next to the app's own modules.
    assert not is_app_file(peewee.__file__)
    from query_doctor_sqlcommenter_peewee import _caller

    vendored = tmp_path / "peewee.py"
    original = _caller._PEEWEE_FILE
    try:
        _caller._PEEWEE_FILE = str(vendored)
        _caller.is_app_file.cache_clear()
        assert not is_app_file(str(vendored))
        assert is_app_file(str(tmp_path / "orders.py"))
    finally:
        _caller._PEEWEE_FILE = original
        _caller.is_app_file.cache_clear()


@pytest.mark.skipif(sys.version_info < (3, 11), reason="columns need co_positions")
def test_the_column_is_one_based_and_points_at_the_call():
    caller = issue_query()
    col = int(caller.file.rsplit(":", 1)[1])
    source_line = open(HERE).read().splitlines()[ISSUE_LINE - 1]
    assert col == source_line.index("find_caller()") + 1


@pytest.mark.skipif(sys.version_info >= (3, 11), reason="older Pythons have no columns")
def test_line_only_before_3_11():
    assert issue_query().file == f"{HERE}:{ISSUE_LINE}"


def test_func_name_is_the_qualified_name_of_the_calling_function():
    assert issue_query().func_name == "issue_query"

    class Repo:
        def load(self):
            return find_caller()

    expected = (
        "test_func_name_is_the_qualified_name_of_the_calling_function.<locals>.Repo.load"
        if sys.version_info >= (3, 11)
        else "load"
    )
    assert Repo().load().func_name == expected


def test_module_level_code_has_no_func_name():
    namespace = {"find_caller": find_caller}
    exec(compile("caller = find_caller()\n", "/app/src/script.py", "exec"), namespace)
    assert namespace["caller"].file.startswith("/app/src/script.py:1")
    assert namespace["caller"].func_name is None


def test_a_lambda_is_named_after_the_function_holding_it():
    caller = (lambda: find_caller())()
    # Before 3.11 the lambda's code object does not know the function holding it.
    expected = "test_a_lambda_is_named_after_the_function_holding_it" if sys.version_info >= (3, 11) else None
    assert caller.func_name == expected


def test_a_comprehension_is_named_after_the_function_holding_it():
    [caller] = [find_caller() for _ in range(1)]
    assert caller.func_name == "test_a_comprehension_is_named_after_the_function_holding_it"


def test_a_lambda_at_module_level_has_no_func_name():
    namespace = {"find_caller": find_caller}
    exec(compile("caller = (lambda: find_caller())()\n", "/app/src/script.py", "exec"), namespace)
    assert namespace["caller"].func_name is None


def test_a_stack_of_only_library_frames_has_no_caller():
    library_frame = through_site_packages(sys._getframe)
    assert caller_from_frames([library_frame]) is None


through_peewee_bridge = _compiled_call(
    os.path.join(os.path.dirname(playhouse.__file__), "pwasyncio.py")
)


def test_peewee_asyncio_queries_are_traced_to_the_awaiting_code():
    # playhouse.pwasyncio runs the sync query in a child greenlet; the code that
    # awaited it is on the parent greenlet's stack.
    greenlet = pytest.importorskip("greenlet")
    child = greenlet.greenlet(
        functools.partial(through_peewee_bridge, functools.partial(through_site_packages, find_caller))
    )
    line = sys._getframe().f_lineno + 1
    caller = child.switch()
    assert caller.file.startswith(f"{HERE}:{line}")


def test_a_greenlet_not_spawned_by_peewee_does_not_borrow_its_parents_frames():
    # Under gevent the parent is the hub, whose own parent holds the main script's
    # frames. A query with no app frame of its own must not be pinned on those.
    greenlet = pytest.importorskip("greenlet")
    child = greenlet.greenlet(functools.partial(through_site_packages, find_caller))
    assert child.switch() is None
