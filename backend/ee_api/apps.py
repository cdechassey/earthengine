from django.apps import AppConfig


class EeApiConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "ee_api"

    def ready(self) -> None:
        from pathlib import Path

        from py_map import ee_runtime
        from py_map.load_env import load_env

        root = Path(__file__).resolve().parent.parent.parent
        load_env(root)
        ee_runtime.ee_try_init()
