"""
Rezervasyon modülünün okuma (Dashboard) ve yazma (Create/Update) serializer katmanıdır.

Misafir verisi mimarisi:
- Ortak Guest profili yalnızca kimlik kaydıdır (GuestService.resolve_guest ile çözülür, güncellenmez).
- Rezervasyonda gösterilen misafir verisi, rezervasyona özel snapshot ile profilin birleşimidir
  (guest_snapshot.merged_view). Böylece bir rezervasyondaki değişiklik diğerlerine sızmaz.

Acenta:
- Acenta bir PK (Agency) olarak taşınır. Yeni kayıtta acenta verilmezse varsayılan acenta atanır.
- AgencySerializer, acenta oluşturma ucunda büyük-küçük harf duyarsız tekillik doğrular.
"""

from typing import Any, Optional

from django.db import transaction
from rest_framework import serializers

from core.exceptions import GuestIdentityConflict
from guests.models import Gender, Guest
from guests.serializers import GuestSummarySerializer
from guests.services import GuestService
from guests.validators import validate_past_date, validate_tckn
from rooms.models import Room, RoomStatus, RoomType

from .guest_snapshot import build_snapshot, merged_view
from .models import Agency, HotelSettings, Reservation, ReservationStatus
from .services import ReservationGuestSnapshotService


def _serialize_accompanying(obj: Reservation) -> list[dict[str, Any]]:
    # selectors.py içindeki Prefetch önbelleğini kullanır (ek sorgu yok).
    return [merged_view(link.guest, link.snapshot) for link in obj.accompanying_links.all()]


class AgencySerializer(serializers.ModelSerializer):
    """
    Dinamik acenta listeleme ve oluşturma serializer'ı.
    Aynı isim (boşluk ve büyük-küçük harf farkı gözetilmeden) tekrar girilirse 400 döner.
    """

    class Meta:
        model = Agency
        fields = ["id", "name", "is_active", "created_at"]
        read_only_fields = ["id", "is_active", "created_at"]

    def validate_name(self, value: str) -> str:
        normalized = Agency.normalize_name(value)
        if len(normalized) < 2:
            raise serializers.ValidationError("Acenta adı en az 2 karakter olmalıdır.")

        duplicate_qs = Agency.objects.filter(name__iexact=normalized)
        if self.instance is not None:
            duplicate_qs = duplicate_qs.exclude(pk=self.instance.pk)
        if duplicate_qs.exists():
            raise serializers.ValidationError(f"'{normalized}' adlı bir acenta zaten kayıtlı.")

        return normalized


class ReservationGuestEditSerializer(serializers.Serializer):
    """
    Rezervasyon içinden misafir düzenleme girdisi (PATCH .../guest/ ve .../accompanying-guests/{id}/).
    Tüm alanlar opsiyoneldir; yalnızca gönderilen anahtarlar işlenir (null dahil).
    Ortak Guest modelinin unique doğrulayıcıları bilinçli olarak YOKTUR: bu girdi profile yazılmaz.
    """

    id = serializers.IntegerField(required=False, allow_null=True)
    first_name = serializers.CharField(max_length=100, required=False)
    last_name = serializers.CharField(max_length=100, required=False)
    tc_no = serializers.CharField(
        max_length=11, required=False, allow_null=True, allow_blank=True, validators=[validate_tckn]
    )
    passport_no = serializers.CharField(max_length=50, required=False, allow_null=True, allow_blank=True)
    birth_date = serializers.DateField(
        required=False, allow_null=True, validators=[validate_past_date]
    )
    gender = serializers.ChoiceField(choices=Gender.choices, required=False, allow_null=True)
    email = serializers.EmailField(required=False, allow_null=True, allow_blank=True)
    phone = serializers.CharField(max_length=20, required=False, allow_null=True, allow_blank=True)


class DashboardReservationSerializer(serializers.ModelSerializer):
    """
    Resepsiyon panosu için optimize edilmiş salt-okunur (read-only) serializer.
    İlişkili verileri düzleştirerek (flatten) frontend'e hazır hale getirir.
    Floating (Blokajsız) rezervasyonları destekler.
    """

    guest = serializers.SerializerMethodField()
    guest_full_name = serializers.SerializerMethodField()
    guest_phone = serializers.SerializerMethodField()

    # Blokaj (Fiziksel Oda) ve Durumu (Housekeeping Statüsü) - Floating rezervasyonlarda null gelir
    room_number = serializers.CharField(source="room.room_number", read_only=True, allow_null=True)
    room_status = serializers.CharField(source="room.status", read_only=True, allow_null=True)

    # Satın Alınan Oda Tipi - Envanter ve Kapasite için zorunludur
    booked_room_type_code = serializers.CharField(source="booked_room_type.code", read_only=True)
    booked_room_type_name = serializers.CharField(source="booked_room_type.name", read_only=True)

    status_display = serializers.CharField(source="get_status_display", read_only=True)

    # Acenta: agency = PK (filtre/form için), agency_display = görünen ad (tablo için)
    agency_display = serializers.CharField(source="agency.name", read_only=True)

    accompanying_guests = serializers.SerializerMethodField()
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

    def get_guest(self, obj: Reservation) -> dict[str, Any]:
        return merged_view(obj.guest, obj.guest_snapshot)

    def get_guest_full_name(self, obj: Reservation) -> str:
        view = merged_view(obj.guest, obj.guest_snapshot)
        return f"{view['first_name']} {view['last_name']}".strip()

    def get_guest_phone(self, obj: Reservation) -> Optional[str]:
        return merged_view(obj.guest, obj.guest_snapshot)["phone"]

    def get_accompanying_guests(self, obj: Reservation) -> list[dict[str, Any]]:
        return _serialize_accompanying(obj)

    def get_total_guest_count(self, obj: Reservation) -> int:
        # Prefetch önbelleğini kullanarak ekstra COUNT(*) sorgusunu önler
        return 1 + len(obj.accompanying_links.all())


class ReservationCreateUpdateSerializer(serializers.ModelSerializer):
    """
    Yeni rezervasyon oluşturma ve güncelleme için yazma (write) serializer'ı.
    Havuzda bekleyen (Floating/Blokajsız) rezervasyonları ve kısmi (PATCH) güncellemeleri destekler.
    Misafir verisi ortak profile DEĞİL, rezervasyonun snapshot alanlarına yazılır.
    """
    guest_matched: bool = False
    accompanying_guests_matched: bool = False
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

    # Acenta (PK). Yeni kayıtta boş bırakılırsa Agency.get_default() atanır.
    agency = serializers.PrimaryKeyRelatedField(
        queryset=Agency.objects.filter(is_active=True), required=False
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

        # Acenta: yeni kayıtta gönderilmediyse varsayılan acentayı ata (Walk-in / ilk aktif)
        if not self.instance and "agency" not in attrs:
            default_agency = Agency.get_default()
            if not default_agency:
                raise serializers.ValidationError({"agency": "Aktif bir acenta bulunamadı."})
            attrs["agency"] = default_agency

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
    ) -> tuple[list[tuple[Guest, dict[str, Any]]], bool]:
        """
        Ek misafirleri GuestService.resolve_guest ile çözer (profile yazmaz); ana misafirle aynı
        kayıtları ve listedeki mükerrerleri eler. Çakışmada indeks bilgisini ekleyip yeniden
        fırlatır; transaction çağıran @transaction.atomic metotta rollback edilir.
        Dönüş: (profil, formdan gelen veri) çiftleri; snapshot servis katmanında üretilir.
        """
        unique: dict[int, tuple[Guest, dict[str, Any]]] = {}
        accompanying_matched = False

        for index, acc_data in enumerate(accompanying_data):
            try:
                guest, matched = GuestService.resolve_guest(acc_data)
            except GuestIdentityConflict as exc:
                raise GuestIdentityConflict(
                    detail=f"accompanying_guests[{index}]: {exc.detail}",
                    existing_guest=exc.existing_guest,
                ) from exc
            # En az bir ek misafir mevcut profile eşleştiyse bayrağı aktif tut
            if matched:
                accompanying_matched = True

            # Ana misafirle aynı kayıt ve listedeki mükerrerler sessizce atlanır
            if guest.id == main_guest_id or guest.id in unique:
                continue
            unique[guest.id] = (guest, dict(acc_data))

        return list(unique.values()), accompanying_matched

    # ------------------------------------------------------------------
    # Yazma işlemleri
    # ------------------------------------------------------------------

    @transaction.atomic
    def create(self, validated_data: dict[str, Any]) -> Reservation:
        self.accompanying_guests_matched = False
        guest_data = validated_data.pop("guest", None)
        accompanying_data = validated_data.pop("accompanying_guests", None) or []

        if not guest_data:
            raise serializers.ValidationError({"guest": "Ana misafir bilgileri eksiksiz girilmelidir."})

        # GuestIdentityConflict yakalanmaz; atomic tüm yazımları geri alır, API 409 döner.
        main_guest, main_guest_matched = GuestService.resolve_guest(guest_data)
        self.guest_matched = main_guest_matched
        validated_data["guest"] = main_guest
        validated_data["guest_snapshot"] = build_snapshot(main_guest, guest_data)

        reservation = super().create(validated_data)

        if accompanying_data:
            resolved_accompanying, accompanying_matched = self._resolve_accompanying_guests(
                accompanying_data, main_guest.id
            )
            self.accompanying_guests_matched = accompanying_matched
            ReservationGuestSnapshotService.replace_accompanying(
                reservation, resolved_accompanying
            )

        return reservation

    @transaction.atomic
    def update(self, instance: Reservation, validated_data: dict[str, Any]) -> Reservation:
        self.accompanying_guests_matched = False
        guest_data = validated_data.pop("guest", None)
        # None: alan gönderilmedi (dokunma). []: tüm ek misafirleri temizle.
        accompanying_data = validated_data.pop("accompanying_guests", None)

        if guest_data:
            main_guest, _ = GuestService.resolve_guest(guest_data)
            same_profile = main_guest.id == instance.guest_id
            validated_data["guest"] = main_guest
            validated_data["guest_snapshot"] = build_snapshot(
                main_guest,
                guest_data,
                base=(instance.guest_snapshot or None) if same_profile else None,
            )
        else:
            main_guest = instance.guest

        reservation = super().update(instance, validated_data)

        if accompanying_data is not None:
            resolved_accompanying, accompanying_matched = self._resolve_accompanying_guests(
                accompanying_data, main_guest.id
            )
            self.accompanying_guests_matched = accompanying_matched
            ReservationGuestSnapshotService.replace_accompanying(
                reservation, resolved_accompanying
            )

        return reservation

    def to_representation(self, instance: Reservation) -> dict[str, Any]:
        """Yanıtta da profil değil, rezervasyona özel (snapshot'lı) misafir verisi döner."""
        data = super().to_representation(instance)
        data["guest"] = merged_view(instance.guest, instance.guest_snapshot)
        data["accompanying_guests"] = [
            merged_view(link.guest, link.snapshot)
            for link in instance.accompanying_links.select_related("guest").order_by("id")
        ]
        data["agency_display"] = instance.agency.name
        data["guest_matched"] = bool(getattr(self, "guest_matched", False))
        data["accompanying_guests_matched"] = bool(
            getattr(self, "accompanying_guests_matched", False)
        )
        return data
