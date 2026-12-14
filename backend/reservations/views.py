"""
Responsibility & Architecture:
This file is the Reservation API Controller (View) layer of the PMS system.
This layer acts only as a thin HTTP bridge between the frontend and the read ('selectors.py')
and write ('services.py') layers:

- HTTP request, permission and serialization management
  - Receives incoming requests and checks JWT/session permissions.
  - Selects the serializer dynamically based on the action type.

- Operational Dashboard and Reporting Endpoints (GET)
  - Single dynamic list ('dashboard/'), 4-tab operations counter ('dashboard/counts/'),
    occupancy forecast ('forecast/') and the system date.

- Agency Management (AgencyViewSet)
  - List of active agencies (GET /agencies/) and creation of a new agency (POST /agencies/).

- Status Changes (POST / RPC Actions)
  - Manages check-in, check-out, cancellation and Night Audit operations.

- Reservation-Specific Guest Editing (PATCH)
  - The 'guest/' and 'accompanying-guests/{guest_id}/' endpoints change only this reservation's
    snapshot data; they NEVER write to the shared Guest profile.
"""

import calendar
from typing import Optional

from django.core.exceptions import ValidationError
from rest_framework.exceptions import APIException, ValidationError as DRFValidationError

from django.db.models import QuerySet
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response

from accounts.permissions import IsReceptionOrAdmin
from core.pagination import StandardResultsSetPagination

from .models import Agency, HotelSettings, Reservation, ReservationStatus
from .selectors import DashboardCountSelector, ReservationDashboardSelector
from .serializers import (
    AgencySerializer,
    DashboardReservationSerializer,
    ReservationCreateUpdateSerializer,
    ReservationGuestEditSerializer,
)
from .services import (
    NightAuditService,
    OccupancyForecastService,
    ReservationActionService,
    ReservationGuestService,
    ReservationGuestSnapshotService,
)
from guests.serializers import GuestSummarySerializer


class AgencyViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    viewsets.GenericViewSet,
):
    """
    Dynamic agency endpoints:
    - GET  /api/agencies/ : Active agencies (sorted by name, no pagination)
    - POST /api/agencies/ : Creates a new agency (returns 400 for a duplicate name)
    """
    permission_classes = [IsReceptionOrAdmin]
    serializer_class = AgencySerializer
    pagination_class = None

    def get_queryset(self) -> QuerySet[Agency]:
        return Agency.objects.filter(is_active=True).order_by("name")


class ReservationViewSet(viewsets.ModelViewSet):
    """
    Reservation base CRUD, the single Operations Dashboard endpoint and RPC action endpoints.
    Following SoC: read queries live in 'selectors.py' and write business logic in 'services.py'.
    """
    permission_classes = [IsReceptionOrAdmin]
    pagination_class = StandardResultsSetPagination

    def get_serializer_class(self):
        if self.action in ("create", "update", "partial_update"):
            return ReservationCreateUpdateSerializer
        return DashboardReservationSerializer

    def get_queryset(self) -> QuerySet[Reservation]:
        # The N+1-protected base query is fed from a single source (DRY) in selectors.py.
        return ReservationDashboardSelector.get_base_queryset().order_by("check_in_date", "id")

    # ==========================================
    # --- GET: OPERATIONS DASHBOARD & REPORTING ---
    # ==========================================

    @action(detail=False, methods=["get"], url_path="dashboard")
    def dashboard(self, request: Request) -> Response:
        """
        Single Operations Dashboard endpoint:
        GET /api/reservations/dashboard/?tab=arrivals&page=1&page_size=100&guest=...&ordering=...
        """
        try:
            qs = ReservationDashboardSelector.get_queryset(
                tab=request.query_params.get("tab"),
                filters=request.query_params,
                ordering=request.query_params.get("ordering"),
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        page = self.paginate_queryset(qs)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            return self.get_paginated_response(serializer.data)

        return Response(self.get_serializer(qs, many=True).data, status=status.HTTP_200_OK)

    @action(detail=False, methods=["get"], url_path="dashboard/counts")
    def dashboard_counts(self, request: Request) -> Response:
        """
        Returns, in a single SQL query, the live record counts of only the 4 daily front-desk
        operational tabs (arrivals, arrived-today, in-house, departures).
        """
        counts = DashboardCountSelector.get_operational_counts()
        return Response(counts, status=status.HTTP_200_OK)

    @action(detail=False, methods=["get"], url_path="forecast")
    def occupancy_forecast(self, request: Request) -> Response:
        """
        Returns the hotel's daily occupancy rate and room counts.
        If no parameters are sent, it calculates from the start to the end of the hotel's system month.
        """
        system_date = HotelSettings.get_current_date()
        last_day_of_month = calendar.monthrange(system_date.year, system_date.month)[1]

        start_date = request.query_params.get("start_date") or system_date.replace(day=1).isoformat()
        end_date = request.query_params.get("end_date") or system_date.replace(day=last_day_of_month).isoformat()
        room_type_id = request.query_params.get("room_type_id") or None

        if room_type_id is not None and not str(room_type_id).isdigit():
            return Response(
                {"detail": "Invalid room type parameter (room_type_id must be numeric)."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            forecast_data = OccupancyForecastService.generate_forecast(
                start_date_str=start_date,
                end_date_str=end_date,
                room_type_id=room_type_id
            )
            return Response(forecast_data, status=status.HTTP_200_OK)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=["get"], url_path="system-date")
    def get_system_date(self, request: Request) -> Response:
        return Response({"system_date": HotelSettings.get_current_date()}, status=status.HTTP_200_OK)

    # ==========================================
    # --- POST: SYSTEM AND RPC ACTION ENDPOINTS ---
    # ==========================================

    @action(detail=False, methods=["post"], url_path="night-audit")
    def trigger_night_audit(self, request: Request) -> Response:
        try:
            result = NightAuditService.execute_end_of_day()
            return Response(
                {
                    "message": "Night audit completed successfully.",
                    "new_system_date": result["new_system_date"],
                    "no_shows_processed": result["no_shows_processed"],
                },
                status=status.HTTP_200_OK,
            )
        except DRFValidationError:
            raise

        except Exception:
            return Response({"error": "An unexpected error occurred during the night audit."}, status=500)

    def _execute_service_action(
        self,
        pk: Optional[str],
        current_status: str,
        new_status: str,
    ) -> Response:
        try:
            reservation = ReservationActionService.process_state_transition(
                reservation_id=pk,
                current_expected_status=current_status,
                new_status=new_status,
            )
            return Response(self.get_serializer(reservation).data, status=status.HTTP_200_OK)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except ValidationError as exc:
            error_data = exc.message_dict if hasattr(exc, "message_dict") else {"detail": list(exc)}
            return Response(error_data, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=["post"], url_path="check-in")
    def check_in(self, request: Request, pk: Optional[str] = None) -> Response:
        return self._execute_service_action(pk, ReservationStatus.RESERVED, ReservationStatus.IN_HOUSE)

    @action(detail=True, methods=["post"], url_path="check-out")
    def check_out(self, request: Request, pk: Optional[str] = None) -> Response:
        return self._execute_service_action(pk, ReservationStatus.IN_HOUSE, ReservationStatus.CHECKED_OUT)

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request: Request, pk: Optional[str] = None) -> Response:
        return self._execute_service_action(pk, ReservationStatus.RESERVED, ReservationStatus.CANCELLED)

    @action(detail=True, methods=["post"], url_path="accompanying-guests", url_name="accompanying-guests")
    def add_accompanying_guest(self, request: Request, pk: Optional[str] = None) -> Response:
        """
        Adds a new accompanying guest to the reservation.
        POST /api/reservations/{id}/accompanying-guests/
        """
        # 1. Validate the incoming data against TCKN/passport rules with GuestSummarySerializer
        serializer = GuestSummarySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            # 2. Runs the safe, atomic accompanying guest addition operation from the service layer
            updated_reservation = ReservationGuestService.add_accompanying_guest(
                reservation_id=pk,
                guest_data=serializer.validated_data
            )
            # 3. Returns the fresh and complete result with DashboardReservationSerializer as 201
            response_serializer = DashboardReservationSerializer(updated_reservation)
            return Response(response_serializer.data, status=status.HTTP_201_CREATED)

        except ValidationError as exc:
            error_data = exc.message_dict if hasattr(exc, "message_dict") else {"detail": list(exc)}
            return Response(error_data, status=status.HTTP_400_BAD_REQUEST)
        except APIException:
            # GuestIdentityConflict (409), DRF ValidationError (400) and NotFound (404) are passed through as-is.
            raise
        except Exception as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    # ==========================================================
    # --- PATCH: RESERVATION-SPECIFIC GUEST EDITING (SNAPSHOT) ---
    # ==========================================================

    @action(detail=True, methods=["patch"], url_path="guest", url_name="guest")
    def update_main_guest(self, request: Request, pk: Optional[str] = None) -> Response:
        """
        Updates ONLY this reservation's data for the main guest.
        PATCH /api/reservations/{id}/guest/
        The shared Guest profile and other reservations are not affected. If the identity (TCKN/passport)
        changes, a different profile is resolved; a name mismatch returns 409.
        """
        serializer = ReservationGuestEditSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            reservation = ReservationGuestSnapshotService.update_main_guest(
                reservation_id=pk, guest_data=serializer.validated_data
            )
        except ValidationError as exc:
            error_data = exc.message_dict if hasattr(exc, "message_dict") else {"detail": list(exc)}
            return Response(error_data, status=status.HTTP_400_BAD_REQUEST)

        return Response(DashboardReservationSerializer(reservation).data, status=status.HTTP_200_OK)

    @action(
        detail=True,
        methods=["patch"],
        url_path=r"accompanying-guests/(?P<guest_id>\d+)",
        url_name="accompanying-guest-detail",
    )
    def update_accompanying_guest(
        self, request: Request, pk: Optional[str] = None, guest_id: Optional[str] = None
    ) -> Response:
        """
        Updates ONLY this reservation's data for one accompanying guest.
        PATCH /api/reservations/{id}/accompanying-guests/{guest_id}/
        guest_id is the id of the shared profile (same as guest.id in the read output).
        """
        serializer = ReservationGuestEditSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            reservation = ReservationGuestSnapshotService.update_accompanying_guest(
                reservation_id=pk,
                guest_id=int(guest_id),
                guest_data=serializer.validated_data,
            )
        except ValidationError as exc:
            error_data = exc.message_dict if hasattr(exc, "message_dict") else {"detail": list(exc)}
            return Response(error_data, status=status.HTTP_400_BAD_REQUEST)

        return Response(DashboardReservationSerializer(reservation).data, status=status.HTTP_200_OK)
