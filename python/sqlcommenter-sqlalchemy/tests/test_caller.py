import functools
import os
import sys
import sysconfig

import pytest

from query_doctor_sqlcommenter_sqlalchemy._caller import caller_from_frames, find_caller, is_app_file

HERE = os.path.abspath(__file__)


def _compiled_call(filename):
    """A function whose code object claims to live at `filename`, and calls `fn`."""
    namespace = {}
    exec(compile("def call(fn):\n    return fn()\n", filename, "exec"), namespace)
    return namespace["call"]


through_site_packages = _compiled_call("/venv/lib/python3.12/site-packages/somelib/run.py")
through_dist_packages = _compiled_call("/usr/lib/python3/dist-packages/somelib/run.py")
through_stdlib = _compiled_call(os.path.join(sysconfig.get_paths()["stdlib"], "fake_stdlib.py"))


def issue_query():
    return find_caller()  # the call site under test


ISSUE_LINE = issue_query.__code__.co_firstlineno + 1


def test_the_first_app_frame_is_the_caller():
    caller = find_caller()
    expected_line = sys._getframe().f_lineno - 1
    path, line = caller.file.split(":")[:2]
    assert (path, int(line)) == (HERE, expected_line)


@pytest.mark.parametrize(
    "through", [through_site_packages, through_dist_packages, through_stdlib]
)
def test_library_and_stdlib_frames_are_skipped(through):
    caller = through(lambda: through(issue_query))
    assert caller.file.startswith(f"{HERE}:{ISSUE_LINE}")


def test_a_console_script_is_not_app_code():
    # `bin/gunicorn`, `bin/uvicorn`: the bottom frame of a server process started from one.
    assert not is_app_file(os.path.join(sysconfig.get_paths()["scripts"], "gunicorn"))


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


def test_a_greenlet_not_spawned_by_sqlalchemy_does_not_borrow_its_parents_frames():
    greenlet = pytest.importorskip("greenlet")
    child = greenlet.greenlet(functools.partial(through_site_packages, find_caller))
    assert child.switch() is None
