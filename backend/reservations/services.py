"""
Reservation Write and Business Logic Layer (Service Pattern / Business Logic Layer)

What does it do?
1. Status Transitions and Housekeeping Automation (ReservationActionService):
   - Validates check-in, check-out and cancellation operations against front-desk business rules.
   - Automatically updates the linked room's status based on the outcome (Check-in -> OC, Check-out -> VD).
2. Night Audit Operation (NightAuditService):
   - Bulk-sets past-dated records that did not check in on the hotel's system date to NO_SHOW status.
   - Advances the hotel's active system date (HotelSettings.system_date) by 1 day.
3. Occupancy Forecast (OccupancyForecastService):
   - Calculates the daily active capacity, occupied room count and occupancy percentage
     for the selected date range and room type.
4. Accompanying Guest Management (ReservationGuestService):
   - Adds accompanying guests to a reservation; each accompanying guest carries its own
     reservation-specific snapshot.
5. Reservation-Specific Guest Data (ReservationGuestSnapshotService):
   - Creates / updates the snapshots of the main and accompanying guests. It NEVER writes to the
     shared Guest profile; it only resolves the new/existing profile when the identity changes.

What problem does it solve?
- Prevents the HTTP layer 'views.py' from being bloated with business rules (SRP - Single Responsibility).
- Prevents two receptionists from corrupting the same record during concurrent operations (race condition),
  using row-level database locks (select_for_update) and atomic transactions (transaction.atomic).
- For occupancy estimation, instead of issuing a separate SQL query for each day (N+1 problem), it issues
  only 2 queries to the database and completes the rest of the calculation in RAM in O(N) time.
- Prevents edits to one reservation's guest data from leaking into the same guest's other reservations.
"""

from datetime import timedelta
from typing import Any, Mapping, Optional

from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_date

from rest_framework.exceptions import ValidationError, NotFound

from rooms.models import RoomStatus, Room
from guests.models import Guest
from .models import (
    Reservation,
    ReservationAccompanyingGuest,
    ReservationStatus,
    HotelSettings,
)
from guests.services import GuestService
from .guest_snapshot import apply_edit, build_snapshot, merged_view
from .selectors import ReservationDashboardSelector

# ==============================================================================
# 1. RESERVATION STATUS TRANSITIONS AND ROOM STATUS AUTOMATION
# ==============================================================================
class ReservationActionService:
    """
    Service layer that manages reservation operations and their side effects on room statuses.
    """

    # @staticmethod: can be called directly without creating an instance of the class (self).
    # @transaction.atomic: the reservation record and the room status update run in a single database
    # transaction; if any step fails, all changes are rolled back.
    @staticmethod
    @transaction.atomic
    def process_state_transition(
        reservation_id: int, current_expected_status: str, new_status: str
    ) -> Reservation:
        # 1. Find and Lock the Record
        # Pessimistic Locking (select_for_update): blocks other requests from writing to this row until the transaction ends.
        # Because the room field is nullable (LEFT OUTER JOIN), PostgreSQL only allows locking the main table (self).
        reservation = (
            Reservation.objects.select_for_update(of=("self",))
            .select_related("room")
            .filter(pk=reservation_id)
            .first()
        )

        # 2. Validations
        if not reservation:
            raise ValueError("Reservation not found.")

        # Expected starting status check (e.g. only a RESERVED record can be checked in)
        if reservation.status != current_expected_status:
            raise ValueError(
                f"This action can only be performed on records with status '{current_expected_status}'."
            )

        # Floating Reservation protection: a reservation without a block cannot be checked in directly
        if new_status == ReservationStatus.IN_HOUSE and not reservation.room:
            raise ValueError("A room block must be assigned before check-in.")

        if new_status == ReservationStatus.IN_HOUSE and reservation.room:
            room = reservation.room

            # Statuses that prohibit or are unsuitable for check-in
            # (OC: Occupied-Clean, OD: Occupied-Dirty, OOO: Out of Order, VD: Vacant-Dirty)
            invalid_statuses_for_checkin = [
                RoomStatus.OC,
                RoomStatus.OD,
                RoomStatus.OOO,
                RoomStatus.VD
            ]

            if room.status in invalid_statuses_for_checkin or room.status != RoomStatus.VC:
                raise ValueError(
                    f"Room ({room.room_number}) is not available for check-in at the moment. "
                    f"Current room status: {room.status}. "
                    f"Check-in is only possible for Vacant-Clean (VC) rooms!"
                )

        # 3. Update the Reservation Status (State Machine clean() rules run)
        reservation.status = new_status
        reservation.save()

        # 4. Room Status Side Effects (Housekeeping Automation)
        room = reservation.room
        room_status_changed = False

        if room:
            if new_status == ReservationStatus.IN_HOUSE:
                room.status = RoomStatus.OC  # Guest entered the room -> Occupied Clean
                room_status_changed = True
            elif new_status == ReservationStatus.CHECKED_OUT:
                room.status = RoomStatus.VD  # Guest checked out -> Vacant Dirty
                room_status_changed = True

            # update_fields: includes only the 2 changed fields in the SQL UPDATE, not all room columns.
            if room_status_changed:
                room.save(update_fields=["status", "updated_at"])

        return reservation


# ==============================================================================
# 2. NIGHT AUDIT OPERATION
# ==============================================================================
class NightAuditService:
    """
    Day-end operation (Night Audit) triggered by the Night Audit.
    1. Sets past-dated, not-checked-in (RESERVED) records to NO_SHOW.
    2. Advances the system date by 1 day.
    """

    # Atomic operation: if the no-show update succeeds but the date advance fails, the whole
    # operation is rolled back so the system does not end up in an inconsistent state.
    @staticmethod
    @transaction.atomic
    def execute_end_of_day() -> dict:
        settings, _ = HotelSettings.objects.get_or_create(pk=1)
        current_date = settings.system_date

        # 0. Check-out check
        # If there is a guest still in-house whose check-out date is today, the night audit is not run.
        # This check happens before any data is changed.
        pending_checkouts = Reservation.objects.filter(
            status=ReservationStatus.IN_HOUSE,
            check_out_date=current_date,
        ).exists() # fetches the first match only; does not scan the whole table, so it is fast.

        if pending_checkouts:
            raise ValidationError(
                "There are rooms that have not been checked out! Night audit cannot be run. Please review."
            )

        # 1. Update the No-Show reservations
        no_show_counts = Reservation.objects.filter(
            status=ReservationStatus.RESERVED,
            check_in_date__lt=current_date,
        ).update(status=ReservationStatus.NO_SHOW)

        # 2. Advance the System Date
        settings.system_date = current_date + timedelta(days=1)
        settings.save()

        return {
            "new_system_date": settings.system_date,
            "no_shows_processed": no_show_counts,
        }


# ==============================================================================
# 3. OCCUPANCY FORECAST CALCULATION ENGINE
# ==============================================================================
class OccupancyForecastService:
    """
    Service that calculates the hotel's future or past occupancy report.
    To avoid the N+1 problem it issues only 2 queries to the database (Rooms and Reservations).
    All remaining matching (in-memory aggregation) is done at the Python level in O(N) time.
    """

    @staticmethod
    def generate_forecast(
        start_date_str: str, end_date_str: str, room_type_id: str | None = None) -> list[dict]:
        # 1. Date Validation
        start_date = parse_date(start_date_str)
        end_date = parse_date(end_date_str)

        if not start_date or not end_date or start_date > end_date:
            raise ValueError(
                "A valid date range (start_date, end_date) must be specified."
            )

        # 2. Database Query: Total Room Capacity
        # PMS rule: all active rooms (including Out of Order) are counted in the capacity.
        room_qs = Room.objects.filter(is_active=True)
        if room_type_id:
            room_qs = room_qs.filter(room_type_id=room_type_id)

        total_rooms_count = room_qs.count()
        if total_rooms_count == 0:
            return []  # returns empty if there are no rooms of the selected type or in the hotel.

        # 3. Database Query: Reservations in the Relevant Date Range
        # Date Overlap (Interval Overlap) formula:
        # A single query captures all stays whose check-out date is after the report start date and whose
        # check-in date is before or equal to the report end, even if they started before the report range.
        # PMS rule: CANCELLED and NO_SHOW records are not counted as occupancy.
        res_qs = Reservation.objects.filter(
            status__in=[
                ReservationStatus.RESERVED,
                ReservationStatus.IN_HOUSE,
                ReservationStatus.CHECKED_OUT,
            ],
            check_out_date__gt=start_date,
            check_in_date__lte=end_date,
        )

        if room_type_id:
            res_qs = res_qs.filter(booked_room_type_id=room_type_id)

        # For performance we fetch only the date columns into RAM.
        # values_list: returns lightweight tuples without creating heavy Django model objects.
        reservations = res_qs.values_list("check_in_date", "check_out_date")

        # 4. In-Memory Optimization (In-Memory Aggregation)
        # An empty per-day "calendar dictionary" is created. O(D) complexity.
        forecast_dict = {}  # holds the date ranges.
        current_day = start_date
        while current_day <= end_date:
            forecast_dict[current_day] = 0  # initial value so that empty days show 0.
            current_day += timedelta(days=1)  # the date advances by 1 day on each loop step.

        # Each reservation's stay days are incremented by +1 on the matching calendar day. O(N * Stay Length)
        for check_in, check_out in reservations:
            # Clamp the boundaries so that only the days in the requested range are counted.
            res_start = max(check_in, start_date)  # drops days before the report start.
            res_end = min(check_out, end_date + timedelta(days=1))  # the check-out day is NOT counted as occupied (PMS rule)

            curr = res_start  # the reservation's start date within the report
            while curr < res_end:
                if curr in forecast_dict:  # is the date present in forecast_dict?
                    forecast_dict[curr] += 1  # if so, add +1 to the count for that date.
                curr += timedelta(days=1)  # advance one day so the loop does not get stuck on the same day.

        # 5. Output (Serialization)
        result_list = []

        # The while loop is used instead of dict.items() to guarantee date order.
        current_day = start_date
        while current_day <= end_date:  # the loop continues while start is less than or equal to end.
            occupied_count = forecast_dict[current_day]  # look up the calendar dictionary for the room count on current_day.

            # % calculation: (Occupied / Total) * 100 (0% safeguard if there are no rooms)
            occupancy_rate = (
                round((occupied_count / total_rooms_count) * 100, 2)
                if total_rooms_count > 0
                else 0.0
            )

            result_list.append(
                {
                    "date": current_day.isoformat(),
                    "total_rooms": total_rooms_count,
                    "occupied_rooms": occupied_count,
                    "occupancy_rate": occupancy_rate,
                }
            )
            current_day += timedelta(days=1)

        return result_list

# ==============================================================================
# 4. RESERVATION ACCOMPANYING GUEST MANAGEMENT
# ==============================================================================
class ReservationGuestService:
    """
    Service that handles adding accompanying guests to reservations, with business rules,
    atomic operations and concurrency safety.
    """

    @staticmethod
    @transaction.atomic
    def add_accompanying_guest(reservation_id: int, guest_data: dict) -> Reservation:
        """
        Safe accompanying guest addition flow:
        1. Input validation that does not touch the DB is done before the lock, so the lock is not taken needlessly.
        2. Locks the reservation at row level (select_for_update).
        3. Performs the closed-status and existence checks.
        4. Resolves the profile with the shared GuestService logic (never updates an existing profile).
        5. Prevents main guest and duplicate accompanying guest conflicts.
        6. Creates the link with the RESERVATION-SPECIFIC snapshot.
        7. Returns the fresh reservation object with its relations.
        """
        # 1. Input Validation (does not touch the DB; done first so the lock is not taken needlessly)
        if not guest_data:
            raise ValidationError("Accompanying guest details cannot be empty.")

        # 2. Lock and Find the Reservation (Pessimistic Locking)
        reservation = (
            Reservation.objects.select_for_update(of=("self",))
            .filter(pk=reservation_id)
            .first()
        )

        if not reservation:
            raise NotFound("Reservation not found.")

        # 3. Status Validation (M2M changes are not allowed on closed reservations)
        if reservation.status in Reservation.CLOSED_STATUSES:
            raise ValidationError(
                "Accompanying guests cannot be added to cancelled, checked-out, or no-show reservations."
            )

        # 4. Resolve the Guest with the Shared Service (is_main_guest=False)
        guest, _ = GuestService.resolve_guest(guest_data)

        # 5. Business Rule Validations
        # NOTE: If any of the checks below raises an error, @transaction.atomic also rolls back
        # the new profile created in step 4.
        # Rule A: The main guest cannot be added as an accompanying guest.
        if guest.id == reservation.guest_id:
            raise ValidationError("The main guest cannot be added to the accompanying guests list.")

        # Rule B: Duplicate accompanying guest check (is the guest already on the list?)
        if ReservationAccompanyingGuest.objects.filter(reservation=reservation, guest=guest).exists():
            raise ValidationError(f"This guest ({guest}) is already on this reservation's accompanying guest list.")

        # 6. Create the Link with the Reservation-Specific Snapshot
        ReservationAccompanyingGuest.objects.create(
            reservation=reservation,
            guest=guest,
            snapshot=build_snapshot(guest, guest_data),
        )

        # 7. Stale Data Protection: fetch the record fresh with the shared query the Dashboard serializer expects.
        return ReservationDashboardSelector.get_base_queryset().get(pk=reservation_id)


# ==============================================================================
# 5. RESERVATION-SPECIFIC GUEST DATA (SNAPSHOT) SERVICE
# ==============================================================================
class ReservationGuestSnapshotService:
    """
    Manages guest edits made from within a reservation.

    Core principle: the shared Guest profile (repeat guest record) is NEVER updated by this service.
    - If the identity (TCKN/passport) stays the same: only this reservation's snapshot changes.
    - If the identity changes: an existing profile is found or a new one is opened via
      GuestService.resolve_guest (a name mismatch yields 409 GuestIdentityConflict), and the link moves to that profile.
    """

    # ---------- Helpers ----------

    @staticmethod
    def _identity_changed(guest: Guest, data: Mapping[str, Any]) -> bool:
        tc_no = GuestService.normalize_identifier(data.get("tc_no"))
        passport_no = GuestService.normalize_identifier(data.get("passport_no"))
        if tc_no:
            return tc_no != (guest.tc_no or None)
        if passport_no:
            return passport_no != (guest.passport_no or None)
        return False

    @classmethod
    def _resolve_edit(
        cls,
        current_guest: Guest,
        current_snapshot: Optional[Mapping[str, Any]],
        data: Mapping[str, Any],
        is_closed: bool,
    ) -> tuple[Guest, dict]:
        """Returns (profile to link, new snapshot)."""
        clean_data = {key: value for key, value in data.items() if key != "id"}

        if cls._identity_changed(current_guest, clean_data):
            if is_closed:
                raise ValidationError(
                    "Guest identity cannot be changed on closed reservations; only name and contact details can be corrected."
                )
            new_guest, _ = GuestService.resolve_guest(clean_data)
            return new_guest, build_snapshot(new_guest, clean_data)

        base = merged_view(current_guest, current_snapshot)
        base.pop("id", None)
        return current_guest, apply_edit(base, clean_data)

    @staticmethod
    def _fresh(reservation_id: int) -> Reservation:
        return ReservationDashboardSelector.get_base_queryset().get(pk=reservation_id)

    @staticmethod
    def _lock_reservation(reservation_id: int) -> Reservation:
        reservation = (
            Reservation.objects.select_for_update(of=("self",))
            .select_related("guest")
            .filter(pk=reservation_id)
            .first()
        )
        if not reservation:
            raise NotFound("Reservation not found.")
        return reservation

    # ---------- Creation / bulk writes (used by the serializer) ----------

    @staticmethod
    def build_main_snapshot(guest: Guest, data: Mapping[str, Any]) -> dict:
        return build_snapshot(guest, data)

    @staticmethod
    def replace_accompanying(
        reservation: Reservation, resolved: list[tuple[Guest, Mapping[str, Any]]]
    ) -> None:
        """
        Makes the accompanying guest list equal the given list (old .set() behavior):
        - Links not in the list are deleted.
        - Existing links keep their snapshot, updated with incoming filled values.
        - New guests are added with their own snapshot.
        """
        existing = {
            link.guest_id: link
            for link in ReservationAccompanyingGuest.objects.filter(reservation=reservation)
        }
        wanted_ids = {guest.id for guest, _ in resolved}

        stale_ids = [guest_id for guest_id in existing if guest_id not in wanted_ids]
        if stale_ids:
            ReservationAccompanyingGuest.objects.filter(
                reservation=reservation, guest_id__in=stale_ids
            ).delete()

        new_links = []
        for guest, data in resolved:
            link = existing.get(guest.id)
            if link:
                link.snapshot = build_snapshot(guest, data, base=link.snapshot or None)
                link.save(update_fields=["snapshot"])
            else:
                new_links.append(
                    ReservationAccompanyingGuest(
                        reservation=reservation, guest=guest, snapshot=build_snapshot(guest, data)
                    )
                )
        if new_links:
            ReservationAccompanyingGuest.objects.bulk_create(new_links)

    # ---------- Editing from the guest card ----------

    @classmethod
    @transaction.atomic
    def update_main_guest(cls, reservation_id: int, guest_data: Mapping[str, Any]) -> Reservation:
        """PATCH /reservations/{id}/guest/ : only this reservation's main guest data."""
        if not guest_data:
            raise ValidationError("Guest details cannot be empty.")

        reservation = cls._lock_reservation(reservation_id)
        is_closed = reservation.status in Reservation.CLOSED_STATUSES

        new_guest, snapshot = cls._resolve_edit(
            reservation.guest, reservation.guest_snapshot, guest_data, is_closed
        )

        if new_guest.id != reservation.guest_id:
            if ReservationAccompanyingGuest.objects.filter(
                reservation=reservation, guest=new_guest
            ).exists():
                raise ValidationError("This guest is already on this reservation's accompanying guest list.")

        # Reservation.save() / full_clean() re-runs the stay rules (dates, room);
        # since the stay data does not change here, a direct UPDATE is used.
        Reservation.objects.filter(pk=reservation.pk).update(
            guest=new_guest, guest_snapshot=snapshot, updated_at=timezone.now()
        )
        return cls._fresh(reservation_id)

    @classmethod
    @transaction.atomic
    def update_accompanying_guest(
        cls, reservation_id: int, guest_id: int, guest_data: Mapping[str, Any]
    ) -> Reservation:
        """PATCH /reservations/{id}/accompanying-guests/{guest_id}/ : only this link's snapshot."""
        if not guest_data:
            raise ValidationError("Guest details cannot be empty.")

        reservation = cls._lock_reservation(reservation_id)
        is_closed = reservation.status in Reservation.CLOSED_STATUSES

        link = (
            ReservationAccompanyingGuest.objects.select_for_update(of=("self",))
            .select_related("guest")
            .filter(reservation=reservation, guest_id=guest_id)
            .first()
        )
        if not link:
            raise NotFound("The specified accompanying guest was not found on this reservation.")

        new_guest, snapshot = cls._resolve_edit(link.guest, link.snapshot, guest_data, is_closed)

        if new_guest.id != link.guest_id:
            if new_guest.id == reservation.guest_id:
                raise ValidationError("The main guest cannot be added to the accompanying guests list.")
            if ReservationAccompanyingGuest.objects.filter(
                reservation=reservation, guest=new_guest
            ).exists():
                raise ValidationError("This guest is already on this reservation's accompanying guest list.")
            link.guest = new_guest

        link.snapshot = snapshot
        link.save(update_fields=["guest", "snapshot"])
        Reservation.objects.filter(pk=reservation.pk).update(updated_at=timezone.now())
        return cls._fresh(reservation_id)
