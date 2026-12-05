"""
Rezervasyon modülünün okuma (Dashboard) ve yazma (Create/Update) serializer katmanıdır.
SoC ve DRY prensipleriyle; 1. misafir, ek misafirler (accompanying_guests),
acenta (agency), oda blokaj (room) ve oda tipi (booked_room_type) işlemleri atomik olarak yönetilir.
"""

from typing import Optional
from rest_framework import serializers
from django.db import transaction
from .models import Reservation, ReservationStatus, HotelSettings
from rooms.models import Room, RoomType, RoomStatus
from guests.models import Guest, Gender
from guests.serializers import GuestSummarySerializer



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
    Yeni rezervasyon oluşturulurken ve güncellenirken kullanılan yazma (write) serializer'ı.
    Havuzda bekleyen (Floating/Blokajsız) rezervasyonları ve kısmi (PATCH) oda atamalarını destekler.
    """
    guest = GuestSummarySerializer(required=False)
    accompanying_guests = GuestSummarySerializer(many=True, required=False)

    # Satın alınan oda tipi (Yeni kayıtta zorunlu; PATCH ile sadece room_id güncellenirken instance üzerinden korunur)
    booked_room_type_id = serializers.PrimaryKeyRelatedField(
        queryset=RoomType.objects.all(), source="booked_room_type", required=False
    )

    # Fiziksel oda (Opsiyonel: Rezervasyon havuzda bekleyebilir, odaya atanmayabilir)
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

    def validate(self, attrs: dict) -> dict:
        """PMS İş Kuralları (Business Logic) Doğrulamaları"""
        current_date = HotelSettings.get_current_date()
        formatted_sys_date = current_date.strftime("%d.%m.%Y")
        check_in_date = attrs.get("check_in_date", getattr(self.instance, "check_in_date", None))

        # KURAL 0: Yeni rezervasyon sistem tarihinden önceye açılamaz
        if not self.instance and check_in_date and check_in_date < current_date:
            raise serializers.ValidationError({
                "check_in_date": f"Geçmiş tarihte rezervasyon oluşturulamaz. Giriş tarihi otel sistem gününden ({formatted_sys_date}) önce olamaz."
            })

        booked_room_type = attrs.get("booked_room_type", getattr(self.instance, "booked_room_type", None))
        if not booked_room_type:
            raise serializers.ValidationError({
                "booked_room_type_id": "Satın alınan oda tipi belirtilmelidir."
            })

        status = attrs.get("status", getattr(self.instance, "status", ReservationStatus.RESERVED))
        room = attrs.get("room", getattr(self.instance, "room", None))

        # KURAL 1: İçeride konaklayan (IN_HOUSE) misafir havuzda (blokajsız) bırakılamaz.
        if status == ReservationStatus.IN_HOUSE and not room:
            raise serializers.ValidationError({
                "room_id": "Konaklayan (IN_HOUSE) bir misafirin oda blokajı kaldırılamaz."
            })

        # KURAL 2: Arızalı (OOO) veya pasif bir odaya doğrudan blokaj atılamaz.
        if room and (room.status == RoomStatus.OOO or not room.is_active):
            raise serializers.ValidationError({
                "room_id": f"Oda {room.room_number} arızalı (OOO) veya kullanım dışı olduğu için blokaj atılamaz."
            })

        return attrs

    def _get_or_update_guests(self, guest_data: dict, is_main_guest: bool = False) -> Optional[Guest]:
        """
        Mükerrer misafir yaratmamak için TCKN veya Pasaporta göre arar,
        varsa günceller, yoksa yeni profil oluşturur (Upsert Mantığı).
        """
        if not guest_data:
            return None

        tc_no = guest_data.get("tc_no")
        passport_no = guest_data.get("passport_no")

        guest_data.pop("id", None)
        guest_data["is_main_guest"] = is_main_guest

        guest_instance = None
        if tc_no:
            guest_instance = Guest.objects.filter(tc_no=tc_no).first()
        elif passport_no:
            guest_instance = Guest.objects.filter(passport_no=passport_no.strip().upper()).first()

        if guest_instance:
            for attr, value in guest_data.items():
                if value in (None, "", Gender.UNSPECIFIED):
                    continue
                setattr(guest_instance, attr, value)
            guest_instance.save()
            return guest_instance

        return Guest.objects.create(**guest_data)

    @transaction.atomic
    def create(self, validated_data: dict) -> Reservation:
        guest_data = validated_data.pop("guest", None)
        accompanying_guests_data = validated_data.pop("accompanying_guests", [])

        if not guest_data:
            raise serializers.ValidationError({"guest": "Ana misafir bilgileri eksiksiz girilmelidir."})

        # 1. Ana Misafiri İşle
        main_guest = self._get_or_update_guests(guest_data, is_main_guest=True)
        validated_data["guest"] = main_guest

        # 2. Rezervasyonu oluştur (Fiziksel room_id null olabilir, sorun yok)
        reservation = super().create(validated_data)

        # 3. Ek Misafirleri İşle
        if accompanying_guests_data:
            acc_guests = []
            for acc_data in accompanying_guests_data:
                acc_guest = self._get_or_update_guests(acc_data, is_main_guest=False)
                if acc_guest and acc_guest.id != main_guest.id:
                    acc_guests.append(acc_guest)

            if acc_guests:
                reservation.accompanying_guests.set(acc_guests)

        return reservation

    @transaction.atomic
    def update(self, instance: Reservation, validated_data: dict) -> Reservation:
        guest_data = validated_data.pop("guest", None)
        accompanying_guests_data = validated_data.pop("accompanying_guests", None)

        # 1. Ana Misafiri Güncelle (veri geldiyse)
        if guest_data:
            main_guest = self._get_or_update_guests(guest_data, is_main_guest=True)
            validated_data["guest"] = main_guest

        # 2. Rezervasyon verilerini güncelle (Oda Blokajı dahil)
        reservation = super().update(instance, validated_data)

        # 3. Ek Misafir Listesini Güncelle
        if accompanying_guests_data is not None:
            acc_guests = []
            for acc_data in accompanying_guests_data:
                acc_guest = self._get_or_update_guests(acc_data, is_main_guest=False)
                if acc_guest and acc_guest.id != reservation.guest_id:
                    acc_guests.append(acc_guest)

            reservation.accompanying_guests.set(acc_guests)

        return reservation