from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import AgencyViewSet, ReservationViewSet

app_name = "reservations"

router = DefaultRouter()
router.register(r"reservations", ReservationViewSet, basename="reservation")
router.register(r"agencies", AgencyViewSet, basename="agency")

urlpatterns = [
    path("", include(router.urls)),
]
