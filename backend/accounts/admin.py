from django.contrib import admin

from accounts.models import UserMapState


@admin.register(UserMapState)
class UserMapStateAdmin(admin.ModelAdmin):
    list_display = ("user", "updated_at")
