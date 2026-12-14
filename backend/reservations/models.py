"""
ARCHITECTURE NOTE:
- This model represents the Reservation table.
- Composite indexes (e.g. (status, check_in_date)) are defined under Meta.indexes for performance.
- Overbooking protection on the PostgreSQL side is guaranteed by an ExclusionConstraint.
- GUEST SNAPSHOT ARCHITECTURE: The shared Guest record (repeat guest profile) is the identity record.
  Reservation-specific guest data is stored in the Reservation.guest_snapshot (main guest) and
  ReservationAccompanyingGuest.snapshot (accompanying guests) fields. This way, a change in one
  reservation does not affect the same guest's other reservations.
- AGENCY: A dynamic Agency table is used instead of a fixed enum. Instead of deletion, agencies are
  deactivated via is_active; reservations are protected with PROTECT.
"""

from datetime import date, timedelta
from typing import TYPE_CHECKING, Any, Callable, Optional
from django.contrib.postgres.constraints import ExclusionConstraint
from django.core.exceptions import FieldError, ValidationError
from django.core.validators import MinValueValidator
from django.db import models, transaction
from django.db.models import Func, Q
from django.db.models.functions import Lower
from django.utils import timezone
from guests.models import Guest
from rooms.models import Room, RoomType


class ReservationStatus(models.TextChoices):
    RESERVED = "RESERVED", "Reserved"
    IN_HOUSE = "IN_HOUSE", "In-House"
    CHECKED_OUT = "CHECKED_OUT", "Checked-Out"
    CANCELLED = "CANCELLED", "Cancelled"
    NO_SHOW = "NO_SHOW", "No-Show"


class Agency(models.Model):
    """
    Dynamic agency / sales channel record.
    - name: Whitespace is normalized (leading/trailing and consecutive spaces); unique regardless of letter case.
    - is_active: Deactivate instead of delete. Inactive agencies cannot be selected for new reservations; old records are kept.
    """

    WALK_IN_NAME = "Münferit (Walk-in)"

    name = models.CharField(max_length=100, verbose_name="Agency Name")
    is_active = models.BooleanField(default=True, verbose_name="Active?")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="Created At")

    class Meta:
        verbose_name = "Agency"
        verbose_name_plural = "Agencies"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(Lower("name"), name="uniq_agency_name_ci"),
        ]

    def __str__(self) -> str:
        return self.name

    @staticmethod
    def normalize_name(raw: Optional[str]) -> str:
        """Collapses leading/trailing and consecutive whitespace into a single space."""
        return " ".join((raw or "").split())

    def save(self, *args, **kwargs):
        self.name = self.normalize_name(self.name)
        super().save(*args, **kwargs)

    @classmethod
    def get_default(cls) -> Optional["Agency"]:
        """Default agency: the active 'Münferit (Walk-in)'; otherwise the first active agency."""
        default = cls.objects.filter(name__iexact=cls.WALK_IN_NAME, is_active=True).first()
        return default or cls.objects.filter(is_active=True).order_by("id").first()


class Reservation(models.Model):
    if TYPE_CHECKING:
        id: int
        pk: Any
        guest_id: int
        room_id: Optional[int]
        booked_room_type_id: int
        agency_id: int
        get_status_display: Callable[[], str]

    CLOSED_STATUSES = [
        ReservationStatus.CHECKED_OUT,
        ReservationStatus.CANCELLED,
        ReservationStatus.NO_SHOW,
    ]

    # --- RELATIONS --- #
    guest = models.ForeignKey(
        Guest, on_delete=models.PROTECT, related_name="reservations", verbose_name="Main Guest"
    )
    # The main guest's RESERVATION-SPECIFIC data (name, contact info, etc.). Independent of the shared Guest profile.
    # Keys: see reservations/guest_snapshot.py (SNAPSHOT_FIELDS)
    guest_snapshot = models.JSONField(
        default=dict, blank=True, verbose_name="Main Guest Snapshot (Reservation-Specific)"
    )
    # Accompanying guests are linked via the through model; each link carries its own snapshot.
    accompanying_guests = models.ManyToManyField(
        Guest,
        through="ReservationAccompanyingGuest",
        blank=True,
        related_name="accompanying_reservations",
        verbose_name="Accompanying Guests",
    )

    # --- ROOM AND BLOCK (FLOATING RESERVATION ARCHITECTURE) ---
    # Booked room type (even if the physical room stays empty, inventory and price are read from here.)
    booked_room_type = models.ForeignKey(
        RoomType,
        on_delete=models.PROTECT,
        related_name="booked_reservations",
        verbose_name="Booked Room Type",
    )

    # Physical room (block) can be Null (for pool/unblocked reservations)
    room = models.ForeignKey(
        Room,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="reservations",
        verbose_name="Physical Room Block",
    )

    # --- SALES & STATUS --- #
    agency = models.ForeignKey(
        Agency,
        on_delete=models.PROTECT,
        related_name="reservations",
        verbose_name="Agency / Sales Channel",
    )
    check_in_date = models.DateField(verbose_name="Check-in Date")
    check_out_date = models.DateField(verbose_name="Check-out Date")

    # Singular db_index removed; the (status, check_in_date) B-tree prefix in Meta.indexes also serves status queries.
    status = models.CharField(
        max_length=15,
        choices=ReservationStatus.choices,
        default=ReservationStatus.RESERVED,
        verbose_name="Reservation Status",
    )
    total_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default="0.00",
        blank=True,
        validators=[MinValueValidator(0)],
        verbose_name="Total Price",
    )
    notes = models.TextField(blank=True, null=True, verbose_name="Notes")

    created_at = models.DateField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Reservation"
        verbose_name_plural = "Reservations"

        # A secondary id key is added so OFFSET/LIMIT does not drift for records with the same date.
        ordering = ["check_in_date", "id"]
        indexes = [
            # For dashboard tabs (arrivals, reservations), date filters, and Forecast
            models.Index(fields=["status", "check_in_date"], name="res_status_check_in_idx"),
            # For the departures tab, checkout filters, and Forecast range queries
            models.Index(fields=["status", "check_out_date"], name="res_status_check_out_idx"),
        ]

        constraints = [
            # PostgreSQL shield: prevents double booking (overlapping date ranges) on active reservations
            # that have a physical room assigned (room__isnull=False).
            ExclusionConstraint(
                name="exclude_overlapping_reservations",
                expressions=[
                    ("room", "="),  # if the room values of two records are equal, run the overlap test.
                    (Func("check_in_date", "check_out_date", function="daterange"), "&&"),
                ],
                condition=Q(  # the conditions under which the conflict rules apply.
                    status__in=[ReservationStatus.RESERVED, ReservationStatus.IN_HOUSE],
                    room__isnull=False,
                ),
            )
        ]

    def validate_constraints(self, exclude=None):
        # While full_clean() runs, Django's Python-side validator cannot resolve the PostgreSQL-specific
        # 'daterange' function and raises FieldError. We swallow that error and delegate the actual overlap
        # check directly to the PostgreSQL ExclusionConstraint.
        # (exclude=exclude: passes on to the parent class the fields that are not asked of the user in
        # forms/APIs and are assigned automatically in the backend, e.g. 'reservation_code', 'created_by'.)
        try:
            super().validate_constraints(exclude=exclude)
        except FieldError:
            pass

    def __str__(self) -> str:
        status_label = self.get_status_display() if hasattr(self, "get_status_display") else self.status
        room_label = f"Room ID: {self.room_id}" if self.room_id else "Unassigned (Floating)"
        return f"#{self.pk} | Guest ID: {self.guest_id} -> {room_label} ({status_label})"

    def clean(self) -> None:
        super().clean()
        current_date = HotelSettings.get_current_date()

        # 1. BASIC DATE CHECK
        if self.check_in_date and self.check_out_date:
            # PMS rule: a stay must be at least 1 night (Day Use is out of scope)
            if self.check_out_date <= self.check_in_date:
                raise ValidationError(
                    {"check_out_date": "Check-out date must be at least one day after the check-in date."}
                )

            # PMS rule: a newly created reservation cannot be opened before the system date.
            if not self.pk and self.check_in_date < current_date:
                raise ValidationError(
                    {
                        "check_in_date": (
                            f"Reservations cannot be backdated. "
                            f"The check-in date cannot be before the system date ({current_date})."
                        )
                    }
                )

            # APPLICATION-LEVEL ROOM OVERLAP CHECK (only runs for rooms with a block.)
            if self.room:
                active_qs = Reservation.objects.filter(
                    room=self.room,
                    status__in=[ReservationStatus.RESERVED, ReservationStatus.IN_HOUSE],
                )
                if self.pk:
                    active_qs = active_qs.exclude(pk=self.pk)  # do not include own record in the check.

                for res in active_qs:
                    self_eff_out = (  # use check-out if it is later than check-in; otherwise add 1 day to check-in
                        self.check_out_date
                        if self.check_out_date > self.check_in_date
                        else self.check_in_date + timedelta(days=1)
                    )
                    res_eff_out = (
                        res.check_out_date  # check-out date of the existing reservation in the database being checked.
                        if res.check_out_date > res.check_in_date
                        else res.check_in_date + timedelta(days=1)
                    )

                    if self.check_in_date < res_eff_out and self_eff_out > res.check_in_date:  # Date overlap: the new reservation's check-in (checked against the room number) cannot be later than the existing one's check-out. / The check-out cannot be later than the existing one's check-in either!
                        raise ValidationError(
                            {
                                "check_in_date": (
                                    f"Room {self.room.room_number} already has an existing "
                                    f"reservation (Res: #{res.id}) on these dates."
                                )
                            }
                        )

        # 3. BUSINESS LOGIC AND SHIELDS (STAY CARD)
        if self.pk:
            old_instance = (
                Reservation.objects.filter(pk=self.pk)
                .only("status", "check_in_date", "check_out_date", "room_id", "total_price", "agency_id")
                .first()
            )
            if old_instance:
                # 3.1 Closed records are read-only.
                if old_instance.status in self.CLOSED_STATUSES:
                    if (
                        self.status != old_instance.status
                        or self.check_in_date != old_instance.check_in_date
                        or self.check_out_date != old_instance.check_out_date
                        or self.room_id != old_instance.room_id
                        or self.total_price != old_instance.total_price
                        or self.agency_id != old_instance.agency_id
                    ):
                        raise ValidationError(
                            "Completed, cancelled, or no-show reservations are read-only; "
                            "stay data cannot be changed."
                        )

                # 3.2 IN_HOUSE (staying guest) protection (cannot be left without a room block)
                if self.status == ReservationStatus.IN_HOUSE and not self.room:
                    raise ValidationError(
                        {"room": "An in-house (IN_HOUSE) guest cannot be left without a room block (physical room)."}
                    )

                # 3.2.1 Rule: the check-in date of an IN_HOUSE guest cannot be changed.
                if old_instance.status == ReservationStatus.IN_HOUSE and self.status == ReservationStatus.IN_HOUSE:
                    if self.check_in_date != old_instance.check_in_date:
                        raise ValidationError(
                            {"check_in_date": "The check-in date of an in-house guest cannot be changed."}
                        )
                    # 3.2.2 Rule: the check-out date cannot be earlier than the system date.
                    if self.check_out_date != old_instance.check_out_date and self.check_out_date < current_date:
                        raise ValidationError(
                            {
                                "check_out_date": (
                                    f"The check-out date cannot be moved to a date earlier than "
                                    f"the hotel's system date ({current_date})."
                                )
                            }
                        )

                # 3.3 RESERVED (pending) protection
                if old_instance.status == ReservationStatus.RESERVED and self.status == ReservationStatus.RESERVED:
                    if self.check_in_date != old_instance.check_in_date and self.check_in_date < current_date:
                        raise ValidationError(
                            {
                                "check_in_date": (
                                    f"The reservation check-in date cannot be earlier than "
                                    f"the system date ({current_date})."
                                )
                            }
                        )

                # 3.4 Status transition (check-in / check-out) time locks
                if old_instance.status == ReservationStatus.RESERVED and self.status == ReservationStatus.IN_HOUSE:
                    if current_date < self.check_in_date:
                        raise ValidationError(
                            {"status": "A reservation whose check-in date has not arrived cannot be set to 'IN_HOUSE'."}
                        )

                # 3.4.1 Check-out date cannot be before the system date.
                if old_instance.status == ReservationStatus.IN_HOUSE and self.status == ReservationStatus.CHECKED_OUT:
                    if current_date < self.check_out_date:
                        raise ValidationError(
                            {"status": "A reservation whose check-out date has not arrived cannot be set to 'CHECKED_OUT'."}
                        )

    def save(self, *args, **kwargs):
        with transaction.atomic():
            # Apply a row-level lock (select_for_update) only if a physical room is assigned
            if self.room_id:
                Room.objects.select_for_update().get(pk=self.room_id)
            self.full_clean()
            super().save(*args, **kwargs)


class ReservationAccompanyingGuest(models.Model):
    """
    Reservation - accompanying guest link (through model).
    'guest' points to the shared profile record; 'snapshot' is the guest data specific to this reservation.
    Even if the profile changes, the data of past reservations stays fixed.

    db_table: The name of the previous auto-generated M2M table. Migration 0009 hands the table over
    to this model without recreating it (no data loss).
    """

    reservation = models.ForeignKey(
        Reservation, on_delete=models.CASCADE, related_name="accompanying_links"
    )
    guest = models.ForeignKey(
        Guest, on_delete=models.PROTECT, related_name="accompanying_links"
    )
    snapshot = models.JSONField(default=dict, blank=True, verbose_name="Accompanying Guest Snapshot")

    class Meta:
        db_table = "reservations_reservation_accompanying_guests"
        verbose_name = "Reservation Accompanying Guest"
        verbose_name_plural = "Reservation Accompanying Guests"
        constraints = [
            models.UniqueConstraint(
                fields=["reservation", "guest"], name="uniq_reservation_accompanying_guest"
            )
        ]

    def __str__(self) -> str:
        return f"Res #{self.reservation_id} -> Accompanying Guest ID: {self.guest_id}"


class HotelSettings(models.Model):
    system_date = models.DateField(default=timezone.localdate, verbose_name="System (Operations) Date")
    last_night_audit = models.DateTimeField(auto_now=True, verbose_name="Last Night Audit")

    class Meta:
        verbose_name = "Hotel Setting"
        verbose_name_plural = "Hotel Settings"

    def save(self, *args, **kwargs):
        self.pk = 1
        super(HotelSettings, self).save(*args, **kwargs)

    @classmethod
    def get_current_date(cls) -> date:
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj.system_date
