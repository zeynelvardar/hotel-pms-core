"""
Guest CRUD API endpoints.
Supports single-profile updates from the Guest Card modal.
"""
from django.db.models import Count, Prefetch
from rest_framework import viewsets
from accounts.permissions import IsReceptionOrAdmin
from core.pagination import StandardResultsSetPagination

from .models import Guest
from .serializers import GuestSerializer
from reservations.models import Reservation


class GuestViewSet(viewsets.ModelViewSet):
    """
    Optimized CRUD endpoint for guest profiles.

    N+1 protection:
    - total_stays: Aggregates the guest's total reservation count at the SQL level with Count().
    - reservations & room: Loads past stays and their rooms into memory with Prefetch + select_related
      using only 2 queries.
    """
    serializer_class = GuestSerializer
    permission_classes = [IsReceptionOrAdmin]
    pagination_class = StandardResultsSetPagination

    def get_queryset(self):
        return (
            Guest.objects.annotate(total_stays=Count("reservations"))
            .prefetch_related(
                Prefetch(
                    "reservations",
                    queryset=Reservation.objects.select_related("room").order_by("-check_in_date"),
                )
            )
            .order_by("-created_at")
        )