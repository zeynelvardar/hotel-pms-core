from django.utils import timezone
from datetime import date
from django.db.models import Count, Prefetch, Q
from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.response import Response
from accounts.permissions import (
    IsHotelAdmin,
    IsHotelStaffUser,
)
from .models import RoomType, Room, RoomStatus
from .serializers import (
    RoomTypeSerializer,
    RoomSerializer,
    RoomStatusUpdateSerializer,
    RoomRackSerializer
)
from reservations.models import Reservation, ReservationStatus


class RoomTypeViewSet(viewsets.ModelViewSet):
    """
    Room Type Management:
    - Uses annotate(total_rooms_count=Count('rooms')) to avoid N+1 queries.
    - List/Detail: All hotel staff (Admin, Reception, Housekeeping).
    - Create/Update/Delete: Hotel Admin only.
    """

    queryset = RoomType.objects.annotate(total_rooms_count=Count("rooms")).all()
    serializer_class = RoomTypeSerializer

    def get_permissions(self):
        if self.action in ["list", "retrieve"]:
            return [IsHotelStaffUser()]
        return [IsHotelAdmin()]


class RoomViewSet(viewsets.ModelViewSet):
    """
    Room Management:
    - Uses select_related('room_type') to avoid N+1 queries.
    - DDL/CRUD (Create, Update, Destroy): Hotel Admin only.
    - Operational status change (change_status): Admin, Reception and Housekeeping.
    - List and retrieve (list, retrieve): All hotel staff.
    """

    queryset = Room.objects.select_related("room_type").all()

    def get_serializer_class(self):
        if self.action == "change_status":
            return RoomStatusUpdateSerializer
        if self.action == "rack":
            return RoomRackSerializer
        return RoomSerializer

    def get_permissions(self):
        # 1. Creating rooms, changing physical details, deleting: Admin only
        if self.action in ["create", "update", "partial_update", "destroy"]:
            return [IsHotelAdmin()]

        # 2. Operational status changes (VC, VD, OC, OD, OOO)
        # Reception, Housekeeping and Admin are authorized
        if self.action in ["change_status", "rack", "list", "retrieve"]:
            return [IsHotelStaffUser()]
        return [IsHotelStaffUser()]

    @action(detail=False, methods=["get"], url_path="rack")
    def rack(self, request):
        """
        Returns the status of every room in the hotel, the in-house guests and
        today's arrivals, grouped by floor, without causing N+1 queries.
        """
        today = timezone.localdate()

        # 1. N+1 shield: We only select the reservations we need. (In-house OR arriving today)
        relevant_reservations = Reservation.objects.filter(
            Q(status=ReservationStatus.IN_HOUSE) |
            Q(status=ReservationStatus.RESERVED, check_in_date=today)
        ).select_related('guest')

        # 2. Main query: when fetching rooms, we attach the room type (JOIN) and related reservations (PREFETCH).
        rooms = Room.objects.select_related('room_type').prefetch_related(
            Prefetch(
                'reservations',
                queryset=relevant_reservations,
                to_attr='relevant_reservations',
            )
        ).order_by('floor', 'room_number')

        # 3. Backend for Frontend (BFF): group data by floor so the JS client does less work.
        rack_data = {}
        for room in rooms:
            floor_key = str(room.floor)
            if floor_key not in rack_data:
                rack_data[floor_key] = []

            # We use the serializer only as a dict converter.
            rack_data[floor_key].append(self.get_serializer(room).data)

        return Response(rack_data, status=status.HTTP_200_OK)

    @action(detail=False, methods=["get"], url_path="available")
    def availabe(self, request):
        """
        Lists rooms with no overlapping reservations for the check-in and
        check-out dates and that are not out of order (OOO).
        URL: /api/rooms/available/?check_in=YYYY-MM-DD&check_out=YYYY-MM-DD
        """
        check_in_str = request.query_params.get("check_in")
        check_out_str = request.query_params.get("check_out")

        if not check_in_str or not check_out_str:
            return Response(
                {"detail": "The check_in and check_out parameters are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            check_in = date.fromisoformat(check_in_str)
            check_out = date.fromisoformat(check_out_str)
        except ValueError:
            return Response(
                {"detail": "Invalid date format. It must be YYYY-MM-DD."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if check_out < check_in:
            return Response(
                {"detail": "The check-out date cannot be before the check-in date."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Overlap rule: (Res.CheckIn < Request.CheckOut) and (Res.CheckOut > Request.CheckIn)
        conflicting_room_ids = Reservation.objects.filter(
            status__in=[ReservationStatus.RESERVED, ReservationStatus.IN_HOUSE],
            room__isnull=False,
            check_in_date__lt=check_out,
            check_out_date__gt=check_in,
        ).values_list("room_id", flat=True)

        available_rooms = (
            Room.objects.select_related("room_type")
            .filter(is_active=True)
            .exclude(id__in=conflicting_room_ids)
            .exclude(status=RoomStatus.OOO)
            .order_by("floor", "room_number")
        )

        serializer = RoomSerializer(available_rooms, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)



    @action(detail=True, methods=["patch"], url_path="change-status")
    def change_status(self, request, pk=None):
        """Quick status update endpoint for Housekeeping, Reception or Management."""
        room = self.get_object()
        serializer = self.get_serializer(room, data=request.data, partial=True)

        if serializer.is_valid():
            serializer.save()
            return Response(RoomSerializer(room).data, status=status.HTTP_200_OK)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)