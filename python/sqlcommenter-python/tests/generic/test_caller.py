import functools
import os
import sys
import sysconfig
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from query_doctor_sqlcommenter import _caller
from query_doctor_sqlcommenter._caller import caller_from_frames, find_caller

HERE = os.path.abspath(__file__)


def _compiled_call(filename, name="__compiled__"):
    """A function whose code object claims to live at `filename`, and calls `fn`."""
    namespace = {"__name__": name}
    exec(compile("def call(fn):\n    return fn()\n", filename, "exec"), namespace)
    return namespace["call"]


through_site_packages = _compiled_call("/venv/lib/python3.12/site-packages/somelib/run.py")
through_dist_packages = _compiled_call("/usr/lib/python3/dist-packages/somelib/run.py")
through_stdlib = _compiled_call(os.path.join(sysconfig.get_paths()["stdlib"], "fake_stdlib.py"))
through_this_package = _compiled_call(os.path.join(os.path.dirname(_caller.__file__), "fake.py"))
# A console script such as `bin/gunicorn` or `bin/celery` is not app code.
through_console_script = _compiled_call(os.path.join(sysconfig.get_paths()["scripts"], "gunicorn"))
# Django's manage.py, run as `python manage.py ...`.
through_manage_py = _compiled_call("/srv/shop/manage.py", name="__main__")


def in_fresh_thread(fn):
    """Runs `fn` on a thread whose stack holds no frame from this test file."""
    with ThreadPoolExecutor(max_workers=1) as executor:
        return executor.submit(fn).result()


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
        through_this_package,
        through_console_script,
        through_manage_py,
    ],
)
def test_library_stdlib_and_entry_script_frames_are_skipped(through):
    caller = through(lambda: through(issue_query))
    assert caller.file.startswith(f"{HERE}:{ISSUE_LINE}")


def test_a_stack_of_only_manage_py_and_libraries_has_no_caller():
    # `manage.py migrate`: Django's own queries, with manage.py at the bottom.
    run = functools.partial(through_manage_py, functools.partial(through_site_packages, find_caller))
    assert in_fresh_thread(run) is None


def test_a_module_named_manage_py_that_is_not_the_script_is_app_code():
    imported_manage_py = _compiled_call("/srv/shop/inventory/manage.py", name="inventory.manage")
    run = functools.partial(imported_manage_py, functools.partial(through_site_packages, find_caller))
    caller = in_fresh_thread(run)
    assert caller.file.startswith("/srv/shop/inventory/manage.py:2")


def test_a_script_other_than_manage_py_is_app_code():
    namespace = {"__name__": "__main__", "find_caller": find_caller}
    exec(compile("caller = find_caller()\n", "/srv/shop/nightly_report.py", "exec"), namespace)
    assert namespace["caller"].file.startswith("/srv/shop/nightly_report.py:1")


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


@pytest.mark.skipif(sys.version_info < (3, 11), reason="code objects carry a qualified name from 3.11")
def test_a_lambda_or_generator_expression_is_named_after_the_function_that_holds_it():
    class Repo:
        def load(self):
            return (lambda: find_caller())()

        def load_all(self):
            return next(find_caller() for _ in range(1))

        def load_in_a_comprehension_in_a_lambda(self):
            return (lambda: [find_caller() for _ in range(1)][0])()

    prefix = "test_a_lambda_or_generator_expression_is_named_after_the_function_that_holds_it.<locals>.Repo"
    assert Repo().load().func_name == f"{prefix}.load"
    assert Repo().load_all().func_name == f"{prefix}.load_all"
    assert Repo().load_in_a_comprehension_in_a_lambda().func_name == f"{prefix}.load_in_a_comprehension_in_a_lambda"


@pytest.mark.skipif(sys.version_info >= (3, 11), reason="3.11 and later name the holder")
def test_a_lambda_has_no_func_name_before_3_11():
    # Before 3.11 a code object knows only `<lambda>`, not the function that holds it.
    assert (lambda: find_caller())().func_name is None


def test_a_lambda_at_module_level_has_no_func_name():
    namespace = {"find_caller": find_caller}
    exec(compile("caller = (lambda: find_caller())()\n", "/app/src/script.py", "exec"), namespace)
    assert namespace["caller"].func_name is None


def test_module_level_code_has_no_func_name():
    namespace = {"find_caller": find_caller}
    exec(compile("caller = find_caller()\n", "/app/src/script.py", "exec"), namespace)
    assert namespace["caller"].file.startswith("/app/src/script.py:1")
    assert namespace["caller"].func_name is None


def test_a_stack_of_only_library_frames_has_no_caller():
    library_frame = through_site_packages(sys._getframe)
    assert caller_from_frames([library_frame]) is None


def test_the_standard_library_is_skipped_under_its_real_path_and_its_configured_one():
    # Homebrew's sysconfig names the stdlib through a symlink, while frames name the target.
    for path in (threading.__file__, os.path.realpath(threading.__file__)):
        assert not _caller.is_app_file(path), path


def test_a_library_directory_named_through_a_symlink_is_skipped_under_its_target(tmp_path, monkeypatch):
    real = tmp_path / "Cellar" / "python" / "lib"
    real.mkdir(parents=True)
    (tmp_path / "opt").symlink_to(tmp_path / "Cellar")
    configured = os.path.join(str(tmp_path / "opt" / "python" / "lib"), "")
    monkeypatch.setattr(_caller, "_NOT_APP_DIRS", _caller._with_real_paths([configured]))
    _caller.is_app_file.cache_clear()
    try:
        assert not _caller.is_app_file(str(real / "threading.py"))
        assert not _caller.is_app_file(os.path.join(configured, "threading.py"))
    finally:
        _caller.is_app_file.cache_clear()
