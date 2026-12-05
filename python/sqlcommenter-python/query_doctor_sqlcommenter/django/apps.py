from django.apps import AppConfig


class SqlCommenterConfig(AppConfig):
    """
    Listing 'query_doctor_sqlcommenter.django' in INSTALLED_APPS tags every
    query, including those outside a request: management commands, Celery
    tasks, scripts that call django.setup().
    """
    name = 'query_doctor_sqlcommenter.django'
    label = 'sqlcommenter'
    verbose_name = 'SQLCommenter'

    def ready(self):
        from .middleware import install

        install()
