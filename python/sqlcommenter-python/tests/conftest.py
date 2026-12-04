import importlib.util

# Each framework's tests run only where that framework is installed, so one
# environment per framework (and per version) can run the whole suite.
collect_ignore = [
    directory
    for directory, module in [
        ("django", "django"),
        ("fastapi", "fastapi"),
        ("flask", "flask"),
        ("psycopg", "psycopg"),
        ("psycopg2", "psycopg2"),
    ]
    if importlib.util.find_spec(module) is None
]
