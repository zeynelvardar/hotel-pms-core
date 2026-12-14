# URL routing map that uses DRF's DefaultRouter to define the automatic RESTful
# CRUD endpoints for the rooms and room types module.

from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import RoomTypeViewSet, RoomViewSet

app_name = "rooms"

router = DefaultRouter()
router.register(r"room-types", RoomTypeViewSet, basename="room-type")
router.register(r"rooms", RoomViewSet, basename="room")

urlpatterns = [
    path("", include(router.urls)),
]