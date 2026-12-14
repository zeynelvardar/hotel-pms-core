from rest_framework import serializers
from .models import Guest, Gender
from reservations.models import Reservation
from .validators import validate_tckn
from core.exceptions import GuestIdentityConflict

class GuestReservationHistorySerializer(serializers.ModelSerializer):
    """Lightweight past stay summary displayed within a guest profile."""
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
    Lightweight guest profile serializer with N+1 protection, used for reservation
    listing (Dashboard) and nested CRUD operations. Does not trigger a past stays query.
    """
    gender_display = serializers.CharField(source="get_gender_display", read_only=True)
    tc_no = serializers.CharField(
        max_length=11,
        required=False,
        allow_blank=True,
        allow_null=True,
        validators=[validate_tckn]
    )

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
        # Handles DRF's ID and default unique validator requirements during nested updates.
        extra_kwargs = {
            "id": {"read_only": False, "required": False},
            "tc_no": {
                "required": False,
                "allow_blank": True,
                "allow_null": True,
                "validators": [],  
            },
            "passport_no": {"required": False, "allow_blank": True, "allow_null": True, "validators": [],},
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
        
        return cleaned

    def validate_passport_no(self, value: str | None) -> str | None:
        if not value:
            return value
    
        return value.strip().upper()

    def to_internal_value(self, data):
        if isinstance(data, dict):
            mutable_data = data.copy()
            # Safely convert empty-string optional fields to None
            for field in ["birth_date", "tc_no", "passport_no", "phone", "email"]:
                if mutable_data.get(field) == "":
                    mutable_data[field] = None
            data = mutable_data
        return super().to_internal_value(data)


class GuestSerializer(GuestSummarySerializer):
    """
    Guest CRM detail and list serializer (/api/guests/).
    - total_stays: Total stay count calculated in the database with Count().
    - reservations: Past stays fetched via Prefetch on GuestViewSet.
    """
    total_stays = serializers.IntegerField(read_only=True, default=0)
    reservations = GuestReservationHistorySerializer(many=True, read_only=True)

    class Meta(GuestSummarySerializer.Meta):
        fields = [
            *GuestSummarySerializer.Meta.fields,
            "total_stays",
            "reservations",
        ]