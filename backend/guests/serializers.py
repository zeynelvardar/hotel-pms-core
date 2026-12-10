from rest_framework import serializers
from .models import Guest, Gender
from reservations.models import Reservation
from .validators import validate_tckn
from core.exceptions import GuestIdentityConflict

class GuestReservationHistorySerializer(serializers.ModelSerializer):
    """Misafir profili içinde gösterilecek hafifletilmiş geçmiş konaklama özeti."""
    room_number = serializers.CharField(source="room.room_number", read_only=True, allow_null=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    agency_display = serializers.CharField(source="get_agency_display", read_only=True)

    class Meta:
        model = Reservation
        fields = [
            "id",
            "room_number",
            "agency",
            "agency_display",
            "check_in_date",
            "check_out_date",
            "status",
            "status_display",
            "total_price",
        ]


class GuestSummarySerializer(serializers.ModelSerializer):
    """
    Rezervasyon listeleme (Dashboard) ve nested CRUD işlemleri için N+1 korumalı
    hafif misafir profili serializer'ı. Geçmiş konaklama sorgusu tetiklemez.
    """
    gender_display = serializers.CharField(source="get_gender_display", read_only=True)

    class Meta:
        model = Guest
        fields = [
            "id",
            "first_name",
            "last_name",
            "tc_no",
            "passport_no",
            "birth_date",
            "gender",
            "gender_display",
            "email",
            "phone",
            "created_at",
            "updated_at",
        ]
        # Nested update işlemlerinde DRF'in ID ve default unique validator zorunluluklarını yönetmek için.
        extra_kwargs = {
            "id": {"read_only": False, "required": False},
            "tc_no": {"required": False, "allow_blank": True, "allow_null": True},
            "passport_no": {"required": False, "allow_blank": True, "allow_null": True},
            "birth_date": {"required": False, "allow_null": True},
            "gender": {"required": False, "allow_blank": True, "allow_null": True},
        }

    def validate_gender(self, value):
        return value or Gender.UNSPECIFIED

    def validate_tc_no(self, value: str | None) -> str | None:
        if not value:
            return value
        cleaned = value.strip()
        validate_tckn(cleaned)

        # Güncelleme sırasında kaydın kendi mevcut değerini çakışma saymamak için pk hariç tutulur.
        qs = Guest.objects.filter(tc_no=cleaned)
        if self.instance and self.instance.pk:
            qs = qs.exclude(pk=self.instance.pk)
        existing_guest = qs.first()
        if existing_guest:
            raise GuestIdentityConflict(
                detail="Bu TC Kimlik Numarası başka bir misafir kaydında kullanılıyor.",
                existing_guest=existing_guest.pk,
            )
        return cleaned

    def validate_passport_no(self, value: str | None) -> str | None:
        if not value:
            return value
        cleaned = value.strip().upper()

        qs = Guest.objects.filter(passport_no=cleaned)
        if self.instance and self.instance.pk:
            qs = qs.exclude(pk=self.instance.pk)
        existing_guest = qs.first()
        if existing_guest:
            raise GuestIdentityConflict(
                detail="Bu Pasaport Numarası başka bir misafir kaydında kullanılıyor.",
                existing_guest=existing_guest.pk,
            )
        return cleaned

    def to_internal_value(self, data):
        if isinstance(data, dict):
            mutable_data = data.copy()
            # Boş string gelen opsiyonel alanları güvenle None yapıyoruz
            for field in ["birth_date", "tc_no", "passport_no", "phone", "email"]:
                if mutable_data.get(field) == "":
                    mutable_data[field] = None
            data = mutable_data
        return super().to_internal_value(data)


class GuestSerializer(GuestSummarySerializer):
    """
    Misafir CRM Detay ve Listeleme Serializer'ı (/api/guests/).
    - total_stays: Veritabanında Count() ile hesaplanan toplam konaklama sayısı.
    - reservations: GuestViewSet üzerinde Prefetch ile çekilen geçmiş konaklamalar.
    """
    total_stays = serializers.IntegerField(read_only=True, default=0)
    reservations = GuestReservationHistorySerializer(many=True, read_only=True)

    class Meta(GuestSummarySerializer.Meta):
        fields = [
            *GuestSummarySerializer.Meta.fields,
            "total_stays",
            "reservations",
        ]