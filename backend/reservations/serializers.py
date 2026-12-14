"""
Serializer layer for the reservation module: read (Dashboard) and write (Create/Update).

Guest data architecture:
- The shared Guest profile is an identity record only (resolved with GuestService.resolve_guest, not updated).
- The guest data shown on a reservation is the merge of the reservation-specific snapshot and the profile
  (guest_snapshot.merged_view). This way a change on one reservation does not leak into others.

Agency:
- The agency is carried as a PK (Agency). If no agency is given for a new record, the default agency is assigned.
- AgencySerializer validates case-insensitive uniqueness on the agency creation endpoint.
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
    # Uses the Prefetch cache from selectors.py (no extra query).
    return [merged_view(link.guest, link.snapshot) for link in obj.accompanying_links.all()]


class AgencySerializer(serializers.ModelSerializer):
    """
    Serializer for listing and creating dynamic agencies.
    If the same name is entered again (regardless of whitespace and letter case), a 400 is returned.
    """

    class Meta:
        model = Agency
        fields = ["id", "name", "is_active", "created_at"]
        read_only_fields = ["id", "is_active", "created_at"]

    def validate_name(self, value: str) -> str:
        normalized = Agency.normalize_name(value)
        if len(normalized) < 2:
            raise serializers.ValidationError("Agency name must be at least 2 characters long.")

        duplicate_qs = Agency.objects.filter(name__iexact=normalized)
        if self.instance is not None:
            duplicate_qs = duplicate_qs.exclude(pk=self.instance.pk)
        if duplicate_qs.exists():
            raise serializers.ValidationError(f"An agency named '{normalized}' is already registered.")

        return normalized


class ReservationGuestEditSerializer(serializers.Serializer):
    """
    Input for guest edits from within a reservation (PATCH .../guest/ and .../accompanying-guests/{id}/).
    All fields are optional; only the keys sent are processed (including null).
    The shared Guest model's unique validators are intentionally NOT applied: this input is not written to the profile.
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
    Read-only serializer optimized for the front-desk dashboard.
    Flattens related data so it is ready for the frontend.
    Supports floating (unblocked) reservations.
    """

    guest = serializers.SerializerMethodField()
    guest_full_name = serializers.SerializerMethodField()
    guest_phone = serializers.SerializerMethodField()

    # Block (physical room) and its status (housekeeping status) - null for floating reservations
    room_number = serializers.CharField(source="room.room_number", read_only=True, allow_null=True)
    room_status = serializers.CharField(source="room.status", read_only=True, allow_null=True)

    # Booked room type - required for inventory and capacity
    booked_room_type_code = serializers.CharField(source="booked_room_type.code", read_only=True)
    booked_room_type_name = serializers.CharField(source="booked_room_type.name", read_only=True)

    status_display = serializers.CharField(source="get_status_display", read_only=True)

    # Agency: agency = PK (for filter/form), agency_display = display name (for the table)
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
        # Uses the Prefetch cache to avoid an extra COUNT(*) query
        return 1 + len(obj.accompanying_links.all())


class ReservationCreateUpdateSerializer(serializers.ModelSerializer):
    """
    Write serializer for creating and updating reservations.
    Supports floating (unblocked) pool reservations and partial (PATCH) updates.
    Guest data is written to the reservation's snapshot fields, NOT to the shared profile.
    """
    guest_matched: bool = False
    accompanying_guests_matched: bool = False
    guest = GuestSummarySerializer(required=False)
    accompanying_guests = GuestSummarySerializer(many=True, required=False)

    # Booked room type (required for a new record; preserved from the instance on PATCH)
    booked_room_type_id = serializers.PrimaryKeyRelatedField(
        queryset=RoomType.objects.all(), source="booked_room_type", required=False
    )

    # Physical room (optional: the reservation may remain in the pool)
    room_id = serializers.PrimaryKeyRelatedField(
        queryset=Room.objects.all(), source="room", required=False, allow_null=True
    )

    # Agency (PK). If left empty for a new record, Agency.get_default() is assigned.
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
        """PMS Business Logic Validations"""
        current_date = HotelSettings.get_current_date()
        formatted_sys_date = current_date.strftime("%d.%m.%Y")
        check_in_date = attrs.get("check_in_date", getattr(self.instance, "check_in_date", None))

        # RULE 0: A new reservation cannot be opened before the system date.
        if not self.instance and check_in_date and check_in_date < current_date:
            raise serializers.ValidationError({
                "check_in_date": (
                    f"Reservations cannot be created in the past. "
                    f"The check-in date cannot be before the hotel's system date ({formatted_sys_date})."
                )
            })

        # Agency: if not sent for a new record, assign the default agency (Walk-in / first active)
        if not self.instance and "agency" not in attrs:
            default_agency = Agency.get_default()
            if not default_agency:
                raise serializers.ValidationError({"agency": "No active agency found."})
            attrs["agency"] = default_agency

        booked_room_type = attrs.get("booked_room_type", getattr(self.instance, "booked_room_type", None))
        if not booked_room_type:
            raise serializers.ValidationError({
                "booked_room_type_id": "The booked room type must be specified."
            })

        status = attrs.get("status", getattr(self.instance, "status", ReservationStatus.RESERVED))
        room: Optional[Room] = attrs.get("room", getattr(self.instance, "room", None))

        # RULE 1: An in-house (IN_HOUSE) guest cannot be left in the pool (without a block).
        if status == ReservationStatus.IN_HOUSE and not room:
            raise serializers.ValidationError({
                "room_id": "The room block of an in-house (IN_HOUSE) guest cannot be removed."
            })

        # RULE 2: A block cannot be assigned directly to an out-of-order (OOO) or inactive room.
        if room and (room.status == RoomStatus.OOO or not room.is_active):
            raise serializers.ValidationError({
                "room_id": (
                    f"A block cannot be assigned to room {room.room_number} because it is "
                    f"out of order (OOO) or out of service."
                )
            })

        return attrs

    # ------------------------------------------------------------------
    # Guest resolution (shared by create and update)
    # ------------------------------------------------------------------

    def _resolve_accompanying_guests(
        self, accompanying_data: list[dict[str, Any]], main_guest_id: int
    ) -> tuple[list[tuple[Guest, dict[str, Any]]], bool]:
        """
        Resolves accompanying guests with GuestService.resolve_guest (does not write to the profile); drops
        records identical to the main guest and duplicates within the list. On conflict, adds the index
        information and re-raises; the transaction is rolled back by the calling @transaction.atomic method.
        Returns: (profile, form data) pairs; the snapshot is produced in the service layer.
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
            # Keep the flag active if at least one accompanying guest matched an existing profile
            if matched:
                accompanying_matched = True

            # Records identical to the main guest and duplicates in the list are silently skipped
            if guest.id == main_guest_id or guest.id in unique:
                continue
            unique[guest.id] = (guest, dict(acc_data))

        return list(unique.values()), accompanying_matched

    # ------------------------------------------------------------------
    # Write operations
    # ------------------------------------------------------------------

    @transaction.atomic
    def create(self, validated_data: dict[str, Any]) -> Reservation:
        self.accompanying_guests_matched = False
        guest_data = validated_data.pop("guest", None)
        accompanying_data = validated_data.pop("accompanying_guests", None) or []

        if not guest_data:
            raise serializers.ValidationError({"guest": "Main guest details must be entered completely."})

        # GuestIdentityConflict is not caught here; atomic rolls back all writes and the API returns 409.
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
        # None: field not sent (leave untouched). []: clear all accompanying guests.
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
        """The response also returns the reservation-specific (snapshot-based) guest data, not the profile."""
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
