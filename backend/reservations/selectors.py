"""
Reservation Read-Only Query Layer (Selector Pattern / CQRS-lite)

What does it do?
- Produces the tab-based reservation lists for the operations dashboard, the server-side 8-column
  search filters, the safe dynamic sorting, and the live counters of the 4-day operations tabs.

What problem does it solve?
- Prevents the 'services.py' file (the write/business-rule layer) from being bloated with read queries (SRP).
- Eliminates the incorrect results that client-side search produces during 100-row pagination and
  infinite scroll, and removes the N+1 query problem entirely.
- Prevents duplicate/missing rows caused by PostgreSQL OFFSET/LIMIT drift on dense same-date records,
  using a deterministic 'id' secondary key.
- Guest search runs on both the shared profile and the reservation-specific snapshot fields.
- The agency filter and sorting work through the dynamic Agency table.
"""

from datetime import date, datetime
from enum import StrEnum
from typing import Mapping, Optional

from django.db.models import CharField, Count, Prefetch, Q, QuerySet, TextChoices
from django.db.models.functions import Cast  # DRF helper that converts a data type to another type.
from django.utils.dateparse import parse_date

from rooms.models import RoomStatus
from .models import (
    HotelSettings,
    Reservation,
    ReservationAccompanyingGuest,
    ReservationStatus,
)


class DashboardTab(StrEnum):
    """ Valid tab keys of the operations dashboard """
    ARRIVALS = "arrivals"
    ARRIVED_TODAY = "arrived_today"
    IN_HOUSE = "in_house"
    DEPARTURES = "departures"
    RESERVATIONS = "reservations"
    CHECKED_OUT = "checked_out"
    CANCELLED = "cancelled"
    ALL_RECORDS = "all_records"


# Python's standard .lower() turns 'İ' into two characters (i + combining dot), so an explicit
# translation table is used for matching the Turkish TextChoices labels.
_TR_LOWER_TABLE = str.maketrans("İIĞÜŞÖÇ", "iığüşöç")


def _normalize_tr(text: str) -> str:
    return text.translate(_TR_LOWER_TABLE).lower()

def _parse_safe_date(raw_value: Optional[str]) -> Optional[date]:
    """
    Safely parses ISO (YYYY-MM-DD) or Turkish (DD.MM.YYYY / DD-MM-YYYY) dates.
    For partial/invalid values entered while the user is typing, returns None instead of raising an error.
    """
    if not raw_value:
        return None

    cleaned = raw_value.strip()
    if not cleaned:
        return None

    parsed_iso = parse_date(cleaned)
    if parsed_iso:
        return parsed_iso

    for fmt in ("%d.%m.%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(cleaned, fmt).date()
        except ValueError:
            continue
    return None

def _normalize_balance_query(raw_value: str) -> str:
    """
    Converts Turkish money inputs such as '₺1.500,50', '1.500' or '1500,5' into the format
    that matches PostgreSQL's Decimal -> VARCHAR output ('1500.50').
    """
    cleaned = (
        raw_value.replace("₺", "")
        .replace("TL", "")
        .replace("tl", "")
        .replace(" ", "")
        .strip()
    )
    if not cleaned:
        return ""

    if "." in cleaned and "," in cleaned:
        return cleaned.replace(".", "").replace(",", ".")

    if "," in cleaned:
        return cleaned.replace(",", ".")

    if "." in cleaned:
        parts = cleaned.split(".")
        # If all parts after the dot are 3-digit numbers (e.g. 1.500 or 1.250.000), the dots are thousands separators.
        if len(parts) > 1 and all(len(part) == 3 and part.isdigit() for part in parts[1:]):
            return "".join(parts)

    return cleaned

def _build_choices_search_q( # PURPOSE: BUILD A FLEXIBLE SEARCH FILTER THAT CAN MATCH THE WORD TYPED IN THE SEARCH BOX AGAINST BOTH THE ENGLISH CODES AND THE LABELS.
        field_name: str, # 1. Which database column is searched? (e.g. "status")
        choices_cls: type[TextChoices], # 2. Which choices class is inspected? (a Django TextChoices class holding English codes and labels)
        raw_term: str, # 3. The raw text typed into the search box by the user.
) -> Q: # Returns a Q object that Django can use for filtering.
    """
    For fields where the database stores an English code (IN_HOUSE, VC) but the screen shows a
    label, builds a hybrid code + label search Q object.
    """
    term = raw_term.strip() # cleans the raw text.
    normalized_term = _normalize_tr(term) # lowercases, including Turkish letters.

    matched_values = [ # the codes whose English code or label matches the (normalized) input.
        value
        for value, label in choices_cls.choices
        if normalized_term in _normalize_tr(str(value))
        or normalized_term in _normalize_tr(str(label))
    ]

    query = Q(**{f"{field_name}__icontains": term})
    if matched_values:
        query |= Q(**{f"{field_name}__in": matched_values})

    return query

def _get_tab_filters(current_date: date) -> dict[DashboardTab, Q]:
    """
    Single source of truth (DRY):
    Both the list query and the 4-tab operations counter query read the tab rules from here.
    """
    return {
        DashboardTab.ARRIVALS: Q(
            status=ReservationStatus.RESERVED,
            check_in_date=current_date,
        ),
        DashboardTab.ARRIVED_TODAY: Q(
            status=ReservationStatus.IN_HOUSE,
            check_in_date=current_date,
        ),
        DashboardTab.IN_HOUSE: Q(
            status=ReservationStatus.IN_HOUSE,
        ),
        DashboardTab.DEPARTURES: Q(
            status=ReservationStatus.IN_HOUSE,
            check_out_date=current_date,
        ),
        DashboardTab.RESERVATIONS: Q(
            status=ReservationStatus.RESERVED,
            check_in_date__gte=current_date,
        ),
        DashboardTab.CHECKED_OUT: Q(
            status=ReservationStatus.CHECKED_OUT,
        ),
        DashboardTab.CANCELLED: Q(
            status__in=[ReservationStatus.CANCELLED, ReservationStatus.NO_SHOW],
        ),
        DashboardTab.ALL_RECORDS: Q(),
    }

class ReservationDashboardSelector:
    """
    Query class for the single Dashboard endpoint: provides tab routing, 8-column dynamic
    filtering, and whitelist-protected deterministic sorting.
    """

    # Default ordering per tab (each includes a unique 'id' tie-breaker.)
    DEFAULT_TAB_ORDERING: dict[DashboardTab, tuple[str, ...]] = {
        DashboardTab.CHECKED_OUT: ("-check_out_date", "-id"),
        DashboardTab.CANCELLED: ("-updated_at", "-id"),
        DashboardTab.ALL_RECORDS: ("-id",),
    }
    FALLBACK_ORDERING: tuple[str, ...] = ("check_in_date", "id")

    ALLOWED_ORDERING_MAP: dict[str, tuple[str, ...]] = {
        "guest": ("guest__first_name", "guest__last_name"),
        "room_number": ("room__room_number",),
        "room_status": ("room__status",),
        "check_in": ("check_in_date",),
        "check_in_date": ("check_in_date",),
        "check_out": ("check_out_date",),
        "check_out_date": ("check_out_date",),
        "balance": ("total_price",),
        "total_price": ("total_price",),
        "status": ("status",),
        "agency": ("agency__name",),
        "updated_at": ("updated_at",),
        "id": ("id",),
    }

    @classmethod
    def get_base_queryset(cls) -> QuerySet[Reservation]:
        """
        N+1-protected base query:
        Even on 100-row pages, all related objects are fetched with a single JOIN and a single prefetch.
        Accompanying guests come through the link records (accompanying_links) that carry the snapshots.
        """
        return Reservation.objects.select_related(
            "guest",
            "room",
            "room__room_type",
            "booked_room_type",
            "agency",
        ).prefetch_related(
            Prefetch(
                "accompanying_links",
                queryset=ReservationAccompanyingGuest.objects.select_related("guest").order_by("id"),
            )
        )

    @classmethod
    def _resolve_tab(cls, raw_tab: Optional[str]) -> DashboardTab:
        cleaned = (raw_tab or DashboardTab.ALL_RECORDS).strip().lower()
        try:
            return DashboardTab(cleaned)
        except ValueError as exc:
            valid_tabs = ", ".join(tab.value for tab in DashboardTab)
            raise ValueError(
                f"Invalid tab parameter: '{raw_tab}'. Valid values: {valid_tabs}"
            ) from exc

    @classmethod
    def _apply_column_filters(
        cls,
        qs: QuerySet[Reservation], # data pool of the active tab
        filters: Mapping[str, str] # raw incoming filter data
    ) -> QuerySet[Reservation]:
        # 1. GUEST (multi-word AND chain: first name + last name + TC + passport)
        # Since the snapshot value is what is shown on screen, both the profile and the reservation snapshot are searched.
        guest_query = (filters.get("guest") or "").strip()
        if guest_query:
            for token in guest_query.split():
                qs = qs.filter(
                    Q(guest__first_name__icontains=token)
                    | Q(guest__last_name__icontains=token)
                    | Q(guest__tc_no__icontains=token)
                    | Q(guest__passport_no__icontains=token)
                    | Q(guest_snapshot__first_name__icontains=token)
                    | Q(guest_snapshot__last_name__icontains=token)
                    | Q(guest_snapshot__tc_no__icontains=token)
                    | Q(guest_snapshot__passport_no__icontains=token)
                )

        # 2. ROOM NUMBER
        room_number = (filters.get("room_number") or filters.get("room") or "").strip()
        if room_number:
            qs = qs.filter(room__room_number__icontains=room_number)

        # 3. ROOM STATUS (hybrid code + Turkish/English label search)
        room_status = (filters.get("room_status") or "").strip()
        if room_status:
            qs = qs.filter(_build_choices_search_q("room__status", RoomStatus, room_status))

        # 4. CHECK-IN DATE (ISO and DD.MM.YYYY supported; invalid input is silently ignored)
        check_in_raw = filters.get("check_in") or filters.get("check_in_date")
        check_in_date = _parse_safe_date(check_in_raw)
        if check_in_date:
            qs = qs.filter(check_in_date=check_in_date)

        # 5. CHECK-OUT DATE
        check_out_raw = filters.get("check_out") or filters.get("check_out_date")
        check_out_date = _parse_safe_date(check_out_raw)
        if check_out_date:
            qs = qs.filter(check_out_date=check_out_date)

        # 6. BALANCE (Cast is applied only when the parameter is filled; normal queries are not burdened.)
        balance_raw = (filters.get("balance") or filters.get("total_price") or "").strip()
        if balance_raw:
            normalized_balance = _normalize_balance_query(balance_raw)
            if normalized_balance:
                qs = qs.annotate(
                    total_price_str=Cast("total_price", output_field=CharField())
                ).filter(total_price_str__icontains=normalized_balance)

        # 7. RESERVATION STATUS (hybrid code + label search)
        status_query = (filters.get("status") or "").strip()
        if status_query:
            qs = qs.filter(_build_choices_search_q("status", ReservationStatus, status_query))

        # 8. AGENCY / SALES CHANNEL (case-insensitive search on the dynamic Agency name)
        agency_query = (filters.get("agency") or "").strip()
        if agency_query:
            qs = qs.filter(agency__name__icontains=agency_query)

        return qs

    @classmethod
    def _resolve_ordering( # converts the raw sort request into a Django ordering tuple.
        cls,
        tab: DashboardTab,
        raw_ordering: Optional[str],
    ) -> tuple[str, ...]:
        cleaned = (raw_ordering or "").strip()
        if not cleaned:
            return cls.DEFAULT_TAB_ORDERING.get(tab, cls.FALLBACK_ORDERING)

        is_desc = cleaned.startswith("-")
        field_key = cleaned[1:] if is_desc else cleaned
        mapped_fields = cls.ALLOWED_ORDERING_MAP.get(field_key)

        if not mapped_fields:
            return cls.DEFAULT_TAB_ORDERING.get(tab, cls.FALLBACK_ORDERING)

        order_fields = [f"-{field}" if is_desc else field for field in mapped_fields]

        # A unique 'id' tie-breaker is mandatory for deterministic OFFSET/LIMIT pagination.
        if "id" not in mapped_fields:
            order_fields.append("-id" if is_desc else "id")

        return tuple(order_fields)

    @classmethod
    def get_queryset(
        cls,
        tab: Optional[str] = None,
        filters: Optional[Mapping[str, str]] = None,
        ordering: Optional[str] = None,
    ) -> QuerySet[Reservation]:
        """
        Returns a lazy QuerySet based on the given tab, column filters, and sort criteria.
        Pagination (LIMIT/OFFSET and COUNT) is applied by the DRF pagination in the upper layer.
        """
        resolved_tab = cls._resolve_tab(tab)
        current_date = HotelSettings.get_current_date()
        tab_q = _get_tab_filters(current_date)[resolved_tab]

        qs = cls.get_base_queryset()
        if tab_q:
            qs = qs.filter(tab_q)

        if filters:
            qs = cls._apply_column_filters(qs, filters)

        order_by_fields = cls._resolve_ordering(resolved_tab, ordering)
        return qs.order_by(*order_by_fields)


class DashboardCountSelector:
    """
    Counts the records of only the 4 daily front-desk operational tabs in a single SQL query
    using PostgreSQL Conditional Aggregation (zero JOINs).
    """

    @staticmethod
    def get_operational_counts() -> dict[str, int]:
        current_date = HotelSettings.get_current_date()
        tab_filters = _get_tab_filters(current_date)

        aggregated = Reservation.objects.aggregate(
            arrivals=Count("id", filter=tab_filters[DashboardTab.ARRIVALS]),
            arrived_today=Count("id", filter=tab_filters[DashboardTab.ARRIVED_TODAY]),
            in_house=Count("id", filter=tab_filters[DashboardTab.IN_HOUSE]),
            departures=Count("id", filter=tab_filters[DashboardTab.DEPARTURES]),
        )

        # Dictionary format matching the frontend tab keys exactly
        return {
            DashboardTab.ARRIVALS.value: aggregated["arrivals"] or 0,
            DashboardTab.ARRIVED_TODAY.value: aggregated["arrived_today"] or 0,
            DashboardTab.IN_HOUSE.value: aggregated["in_house"] or 0,
            DashboardTab.DEPARTURES.value: aggregated["departures"] or 0,
        }
