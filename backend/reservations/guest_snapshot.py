"""
Pure helper functions for the reservation-specific guest data (snapshot).

Why a separate module?
- The snapshot field list, creation and merge rules are kept in one place (DRY).
- The service and serializer layers use the same rules; since these are pure functions
  that do not touch the DB, they are easy to test.

Rules:
- Identity fields (tc_no, passport_no) are present in the snapshot but are not edited directly;
  an identity change is done by resolving a different Guest profile (GuestService.resolve_guest).
- During creation, empty values from the form (None, "", default gender 'U') are treated as
  "not entered" and filled from the profile value.
- During explicit editing, keys sent (including null) are written to the snapshot; this lets
  the user deliberately clear the email or phone.
"""

from datetime import date, datetime
from typing import Any, Mapping, Optional

from guests.models import Gender

SNAPSHOT_FIELDS: tuple[str, ...] = (
    "first_name",
    "last_name",
    "tc_no",
    "passport_no",
    "birth_date",
    "gender",
    "email",
    "phone",
)
IDENTITY_FIELDS: tuple[str, ...] = ("tc_no", "passport_no")
EDITABLE_FIELDS: tuple[str, ...] = ("first_name", "last_name", "birth_date", "gender", "email", "phone")
REQUIRED_TEXT_FIELDS: tuple[str, ...] = ("first_name", "last_name")


def _to_json_value(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    return value


def _clean_value(key: str, value: Any) -> Any:
    """Cleaning that is consistent with the profile rules (Guest.clean)."""
    value = _to_json_value(value)
    if isinstance(value, str):
        value = value.strip()
        if key == "email":
            value = value.lower()
        if value == "" and key not in REQUIRED_TEXT_FIELDS:
            return None
    return value


def snapshot_from_guest(guest: Any) -> dict[str, Any]:
    """Builds a full snapshot from the Guest profile."""
    return {key: _to_json_value(getattr(guest, key, None)) for key in SNAPSHOT_FIELDS}


def build_snapshot(
    guest: Any,
    data: Optional[Mapping[str, Any]] = None,
    base: Optional[Mapping[str, Any]] = None,
) -> dict[str, Any]:
    """
    Builds a snapshot for creation / re-linking.
    Starting value: base (if any), otherwise the profile. Only values that arrive FILLED overwrite it.
    Identity fields always come from the resolved profile.
    """
    snapshot = dict(base) if base else snapshot_from_guest(guest)
    for key in IDENTITY_FIELDS:
        snapshot[key] = _to_json_value(getattr(guest, key, None))

    for key in EDITABLE_FIELDS:
        value = (data or {}).get(key)
        if value is None or value == "":
            continue
        if key == "gender" and value == Gender.UNSPECIFIED:
            continue
        snapshot[key] = _clean_value(key, value)
    return snapshot


def apply_edit(current: Mapping[str, Any], data: Mapping[str, Any]) -> dict[str, Any]:
    """
    Explicit user edit: editable keys present in data (including null) are written to the snapshot.
    First/last name cannot be empty; if gender is null it becomes 'U'.
    """
    snapshot = dict(current)
    for key in EDITABLE_FIELDS:
        if key not in data:
            continue
        value = _clean_value(key, data[key])
        if key in REQUIRED_TEXT_FIELDS and not value:
            continue
        if key == "gender" and not value:
            value = Gender.UNSPECIFIED
        snapshot[key] = value
    return snapshot


def merged_view(guest: Any, snapshot: Optional[Mapping[str, Any]]) -> dict[str, Any]:
    """
    Read side: the guest data to display on the reservation.
    Keys in the snapshot take precedence over the profile; if the snapshot is empty/missing, the profile value is shown.
    'id' is always the id of the shared profile record (for the repeat guest link).
    """
    view = snapshot_from_guest(guest)
    for key in SNAPSHOT_FIELDS:
        if snapshot and key in snapshot:
            view[key] = snapshot[key]
    view["id"] = guest.id
    return view
