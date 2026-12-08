from django.contrib import admin
from .models import Guest

@admin.register(Guest)
class GuestAdmin(admin.ModelAdmin):
    list_display = ("first_name", "last_name", "tc_no", "passport_no", "birth_date")
    list_filter = ("created_at",)
    search_fields = ("first_name", "last_name", "tc_no", "passport_no", "phone", "email")