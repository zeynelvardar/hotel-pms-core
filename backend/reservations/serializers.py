"""
Rezervasyon modülünün okuma (Dashboard) ve yazma (Create/Update) serializer katmanıdır.
Misafir çözümleme işi GuestService.resolve_guest'e devredilir; bu katman yalnızca
rezervasyon alanlarını ve ek misafir listesinin tekilleştirilmesini yönetir.
"""

from typing import Any, Optional

from django.db import transaction
from rest_framework import serializers

from core.exceptions import GuestIdentityConflict
from guests.models import Guest
from guests.serializers import GuestSummarySerializer
from guests.services import GuestService
from rooms.models import Room, RoomStatus, RoomType

from .models import HotelSettings, Reservation, ReservationStatus


class DashboardReservationSerializer(serializers.ModelSerializer):
    """
    Resepsiyon panosu için optimize edilmiş salt-okunur (read-only) serializer.
    İlişkili verileri düzleştirerek (flatten) frontend'e hazır hale getirir.
    Floating (Blokajsız) rezervasyonları destekler.
    """

    guest = GuestSummarySerializer(read_only=True)
    guest_full_name = serializers.CharField(source="guest.__str__", read_only=True)
    guest_phone = serializers.CharField(source="guest.phone", read_only=True)

    # Blokaj (Fiziksel Oda) ve Durumu (Housekeeping Statüsü) - Floating rezervasyonlarda null gelir
    room_number = serializers.CharField(source="room.room_number", read_only=True, allow_null=True)
    room_status = serializers.CharField(source="room.status", read_only=True, allow_null=True)

    # Satın Alınan Oda Tipi - Envanter ve Kapasite için zorunludur
    booked_room_type_code = serializers.CharField(source="booked_room_type.code", read_only=True)
    booked_room_type_name = serializers.CharField(source="booked_room_type.name", read_only=True)

    status_display = serializers.CharField(source="get_status_display", read_only=True)
    agency_display = serializers.CharField(source="get_agency_display", read_only=True)

    # N+1 olmadan çekilen Ek Misafirler listesi ve kişi sayısı
    accompanying_guests = GuestSummarySerializer(many=True, read_only=True)
    total_guest_count = serializers.SerializerMethodField()

    class Meta:
        model = Reservation
        fields = [
            "id",
            "guest",
            "guest_full_name",
            "guest_phone",
            "room_id",
            "room_number",
            "room_status",
            "booked_room_type_code",
            "booked_room_type_name",
            "check_in_date",
            "check_out_date",
            "status",
            "status_display",
            "agency",
            "agency_display",
            "total_price",
            "notes",
            "accompanying_guests",
            "total_guest_count",
        ]

    def get_total_guest_count(self, obj: Reservation) -> int:
        # prefetch_related("accompanying_guests") önbelleğini kullanarak ekstra COUNT(*) sorgusunu önler
        return 1 + len(obj.accompanying_guests.all())


class ReservationCreateUpdateSerializer(serializers.ModelSerializer):
    """
    Yeni rezervasyon oluşturma ve güncelleme için yazma (write) serializer'ı.
    Havuzda bekleyen (Floating/Blokajsız) rezervasyonları ve kısmi (PATCH) güncellemeleri destekler.
    """

    guest = GuestSummarySerializer(required=False)
    accompanying_guests = GuestSummarySerializer(many=True, required=False)

    # Satın alınan oda tipi (Yeni kayıtta zorunlu; PATCH'te instance üzerinden korunur)
    booked_room_type_id = serializers.PrimaryKeyRelatedField(
        queryset=RoomType.objects.all(), source="booked_room_type", required=False
    )

    # Fiziksel oda (Opsiyonel: Rezervasyon havuzda bekleyebilir)
    room_id = serializers.PrimaryKeyRelatedField(
        queryset=Room.objects.all(), source="room", required=False, allow_null=True
    )

    total_price = serializers.DecimalField(
        max_digits=10, decimal_places=2, required=False, default=0.00
    )

    class Meta:
        model = Reservation
        fields = [
            "id",
            "guest",
            "accompanying_guests",
            "booked_room_type_id",
            "room_id",
            "agency",
            "check_in_date",
            "check_out_date",
            "total_price",
            "status",
            "notes",
        ]

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        """PMS İş Kuralları (Business Logic) Doğrulamaları"""
        current_date = HotelSettings.get_current_date()
        formatted_sys_date = current_date.strftime("%d.%m.%Y")
        check_in_date = attrs.get("check_in_date", getattr(self.instance, "check_in_date", None))

        # KURAL 0: Yeni rezervasyon sistem tarihinden önceye açılamaz
        if not self.instance and check_in_date and check_in_date < current_date:
            raise serializers.ValidationError({
                "check_in_date": (
                    f"Geçmiş tarihte rezervasyon oluşturulamaz. "
                    f"Giriş tarihi otel sistem gününden ({formatted_sys_date}) önce olamaz."
                )
            })

        booked_room_type = attrs.get("booked_room_type", getattr(self.instance, "booked_room_type", None))
        if not booked_room_type:
            raise serializers.ValidationError({
                "booked_room_type_id": "Satın alınan oda tipi belirtilmelidir."
            })

        status = attrs.get("status", getattr(self.instance, "status", ReservationStatus.RESERVED))
        room: Optional[Room] = attrs.get("room", getattr(self.instance, "room", None))

        # KURAL 1: İçeride konaklayan (IN_HOUSE) misafir havuzda (blokajsız) bırakılamaz.
        if status == ReservationStatus.IN_HOUSE and not room:
            raise serializers.ValidationError({
                "room_id": "Konaklayan (IN_HOUSE) bir misafirin oda blokajı kaldırılamaz."
            })

        # KURAL 2: Arızalı (OOO) veya pasif bir odaya doğrudan blokaj atılamaz.
        if room and (room.status == RoomStatus.OOO or not room.is_active):
            raise serializers.ValidationError({
                "room_id": (
                    f"Oda {room.room_number} arızalı (OOO) veya kullanım dışı olduğu için blokaj atılamaz."
                )
            })

        return attrs

    # ------------------------------------------------------------------
    # Misafir çözümleme (create & update ortak kullanım)
    # ------------------------------------------------------------------

    def _resolve_accompanying_guests(
        self, accompanying_data: list[dict[str, Any]], main_guest_id: int
    ) -> list[Guest]:
        """
        Ek misafirleri GuestService.resolve_guest ile çözer; ana misafirle aynı kayıtları
        ve listedeki mükerrerleri eler. Çakışmada indeks bilgisini ekleyip yeniden fırlatır;
        transaction çağıran @transaction.atomic metotta rollback edilir.
        """
        unique_guests: dict[int, Guest] = {}

        for index, acc_data in enumerate(accompanying_data):
            try:
                guest = GuestService.resolve_guest(acc_data)
            except GuestIdentityConflict as exc:
                raise GuestIdentityConflict(
                    detail=f"accompanying_guests[{index}]: {exc.detail}",
                    existing_guest=exc.existing_guest,
                ) from exc

            # Ana misafirle aynı kayıt ve listedeki mükerrerler sessizce atlanır
            if guest.id == main_guest_id or guest.id in unique_guests:
                continue
            unique_guests[guest.id] = guest

        return list(unique_guests.values())

    # ------------------------------------------------------------------
    # Yazma işlemleri
    # ------------------------------------------------------------------

    @transaction.atomic
    def create(self, validated_data: dict[str, Any]) -> Reservation:
        guest_data = validated_data.pop("guest", None)
        accompanying_data = validated_data.pop("accompanying_guests", None) or []

        if not guest_data:
            raise serializers.ValidationError({"guest": "Ana misafir bilgileri eksiksiz girilmelidir."})

        # GuestIdentityConflict yakalanmaz; atomic tüm yazımları geri alır, API 409 döner.
        main_guest = GuestService.resolve_guest(guest_data)
        validated_data["guest"] = main_guest

        reservation = super().create(validated_data)

        if accompanying_data:
            reservation.accompanying_guests.set(
                self._resolve_accompanying_guests(accompanying_data, main_guest.id)
            )

        return reservation

    @transaction.atomic
    def update(self, instance: Reservation, validated_data: dict[str, Any]) -> Reservation:
        guest_data = validated_data.pop("guest", None)
        # None: alan gönderilmedi (dokunma). []: tüm ek misafirleri temizle.
        accompanying_data = validated_data.pop("accompanying_guests", None)

        if guest_data:
            main_guest = GuestService.resolve_guest(guest_data)
            validated_data["guest"] = main_guest
        else:
            main_guest = instance.guest

        reservation = super().update(instance, validated_data)

        if accompanying_data is not None:
            reservation.accompanying_guests.set(
                self._resolve_accompanying_guests(accompanying_data, main_guest.id)
            )

        return reservation
