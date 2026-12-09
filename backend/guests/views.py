"""
Sorumluluk & Mimari:
Bu dosya, PMS sisteminin Rezervasyon API Controller (View) katmanıdır.
Katman yalnızca Frontend ile okuma ('selectors.py') ve yazma ('services.py')
katmanları arasında ince bir HTTP köprüsü görevi görür:

- HTTP İstek, Yetki ve Serializasyon Yönetimi
  - Gelen istekleri karşılar, JWT/Oturum izinlerini denetler.
  - Aksiyon tipine göre dinamik serializer seçimi yapar.

- Operasyonel Dashboard ve Raporlama Uçları (GET)
  - Tekil dinamik liste ('dashboard/'), 4'lü operasyon sayacı ('dashboard/counts/'),
    doluluk tahmini ('forecast/'), acenta seçenekleri ve sistem günü.

- Durum Değişiklikleri (POST / RPC Aksiyonları)
  - Check-in, Check-out, İptal ve Gün Sonu (Night Audit) operasyonlarını yönetir.
  - Misafir kimlik çakışmaları (GuestIdentityConflict) tek bir ortak yanıt formatıyla 409 döner.
"""

import calendar
from typing import Any, Optional

from django.core.exceptions import ValidationError
from django.db.models import QuerySet
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError as DRFValidationError
from rest_framework.request import Request
from rest_framework.response import Response

from accounts.permissions import IsReceptionOrAdmin
from core.exceptions import GuestIdentityConflict
from core.pagination import StandardResultsSetPagination
from guests.serializers import GuestSummarySerializer

from .models import HotelSettings, Reservation, ReservationAgency, ReservationStatus
from .selectors import DashboardCountSelector, ReservationDashboardSelector
from .serializers import DashboardReservationSerializer, ReservationCreateUpdateSerializer
from .services import (
    NightAuditService,
    OccupancyForecastService,
    ReservationActionService,
    ReservationGuestService,
)


def _conflict_response(exc: GuestIdentityConflict) -> Response:
    """
    GuestIdentityConflict için standart 409 yanıtı.
    existing_guest servis katmanında zaten maskelenmiş (KVKK) olarak hazırlanır.
    """
    return Response(
        {
            "code": "guest_identity_conflict",
            "detail": exc.detail,
            "existing_guest": exc.existing_guest,
        },
        status=status.HTTP_409_CONFLICT,
    )


def _validation_error_response(exc: ValidationError) -> Response:
    """Django ValidationError'ı alan bazlı (veya genel) 400 yanıtına çevirir."""
    error_data: Any = exc.message_dict if hasattr(exc, "message_dict") else {"detail": list(exc)}
    return Response(error_data, status=status.HTTP_400_BAD_REQUEST)


class ReservationViewSet(viewsets.ModelViewSet):
    """
    Rezervasyon temel CRUD, tekil Operasyon Panosu (Dashboard) ve RPC Action uçları.
    SoC prensibi gereği okuma sorguları 'selectors.py', yazma iş mantıkları 'services.py'
    katmanlarında tutulur.
    """

    permission_classes = [IsReceptionOrAdmin]
    pagination_class = StandardResultsSetPagination

    def get_serializer_class(self):
        if self.action in ("create", "update", "partial_update"):
            return ReservationCreateUpdateSerializer
        return DashboardReservationSerializer

    def get_queryset(self) -> QuerySet[Reservation]:
        # N+1 korumalı temel sorgu selectors.py üzerinden tek kaynaktan (DRY) beslenir.
        return ReservationDashboardSelector.get_base_queryset().order_by("check_in_date", "id")

    # ==========================================
    # --- GET: OPERASYON PANOSU & RAPORLAMA ---
    # ==========================================

    @action(detail=False, methods=["get"], url_path="dashboard")
    def dashboard(self, request: Request) -> Response:
        """
        Tekil Operasyon Panosu uç noktası:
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
        Yalnızca 4 günlük ön büro operasyon sekmesinin (arrivals, arrived-today,
        in-house, departures) anlık kayıt sayılarını tek SQL sorgusuyla döner.
        """
        counts = DashboardCountSelector.get_operational_counts()
        return Response(counts, status=status.HTTP_200_OK)

    @action(detail=False, methods=["get"], url_path="agency-choices")
    def get_agency_choices(self, request: Request) -> Response:
        choices = [{"value": key, "label": label} for key, label in ReservationAgency.choices]
        return Response(choices, status=status.HTTP_200_OK)

    @action(detail=False, methods=["get"], url_path="forecast")
    def occupancy_forecast(self, request: Request) -> Response:
        """
        Otelin günlük doluluk oranını ve oda sayılarını döner.
        Parametre gönderilmezse otel sistem ayının başından sonuna kadar hesaplar.
        """
        system_date = HotelSettings.get_current_date()
        last_day_of_month = calendar.monthrange(system_date.year, system_date.month)[1]

        start_date = request.query_params.get("start_date") or system_date.replace(day=1).isoformat()
        end_date = request.query_params.get("end_date") or system_date.replace(
            day=last_day_of_month
        ).isoformat()
        room_type_id = request.query_params.get("room_type_id") or None

        if room_type_id is not None and not str(room_type_id).isdigit():
            return Response(
                {"detail": "Geçersiz oda tipi parametresi (room_type_id sayısal olmalıdır.)"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            forecast_data = OccupancyForecastService.generate_forecast(
                start_date_str=start_date,
                end_date_str=end_date,
                room_type_id=room_type_id,
            )
            return Response(forecast_data, status=status.HTTP_200_OK)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=["get"], url_path="system-date")
    def get_system_date(self, request: Request) -> Response:
        return Response({"system_date": HotelSettings.get_current_date()}, status=status.HTTP_200_OK)

    # ==========================================
    # --- POST: SİSTEM VE RPC ACTION UÇLARI ---
    # ==========================================

    @action(detail=False, methods=["post"], url_path="night-audit")
    def trigger_night_audit(self, request: Request) -> Response:
        try:
            result = NightAuditService.execute_end_of_day()
        except DRFValidationError:
            raise
        except Exception:
            # İç hata ayrıntısı istemciye sızdırılmaz; loglama global handler'a bırakılır.
            return Response(
                {"error": "Gün sonu işlemi sırasında beklenmeyen bir hata oluştu."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(
            {
                "message": "Gün sonu işlemi başarıyla tamamlandı.",
                "new_system_date": result["new_system_date"],
                "no_shows_processed": result["no_shows_processed"],
            },
            status=status.HTTP_200_OK,
        )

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
        except GuestIdentityConflict as exc:
            return _conflict_response(exc)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except ValidationError as exc:
            return _validation_error_response(exc)

        return Response(self.get_serializer(reservation).data, status=status.HTTP_200_OK)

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
        Rezervasyona yeni ek misafir ekler.
        POST /api/reservations/{id}/accompanying-guests/
        """
        # Girdi doğrulaması DRF serializer'a bırakılır (400 DRF formatında döner).
        serializer = GuestSummarySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            updated_reservation = ReservationGuestService.add_accompanying_guest(
                reservation_id=pk,
                guest_data=serializer.validated_data,
            )
        except GuestIdentityConflict as exc:
            return _conflict_response(exc)
        except ValidationError as exc:
            return _validation_error_response(exc)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        response_serializer = DashboardReservationSerializer(updated_reservation)
        return Response(response_serializer.data, status=status.HTTP_201_CREATED)
