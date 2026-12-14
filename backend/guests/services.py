from typing import Optional, Dict, Any
from django.db import transaction
from django.db.utils import IntegrityError
from .models import Guest, Gender
from core.exceptions import GuestIdentityConflict


class GuestService:

    @staticmethod  # Standardizes the incoming TCKN/passport value.
    def normalize_identifier(value: Optional[str]) -> Optional[str]:
        if not value:
            return None
        cleaned = value.strip()
        return cleaned.upper() if cleaned else None

    @staticmethod
    def mask_identifier(value: Optional[str]) -> Optional[str]:
        if not value or len(value) <= 3:
            return "***"
        return "***" + value[-3:]

    @staticmethod
    def check_name_match(db_value: str, incoming_value: str) -> bool:
        """Simple first/last name matching that accounts for Turkish characters"""
        if not db_value or not incoming_value:
            return True

        def normalize(text: str) -> str:
            return (
                text.strip().lower()
                .replace('İ', 'i').replace('ı', 'i')
                .replace('Ş', 's').replace('ş', 's')
                .replace('Ğ', 'g').replace('ğ', 'g')
                .replace('Ü', 'u').replace('ü', 'u')
                .replace('Ö', 'o').replace('ö', 'o')
                .replace('Ç', 'c').replace('ç', 'c')
            )

        return normalize(db_value) == normalize(incoming_value)

    @classmethod
    def _find_by_identity(
        cls, tc_no: Optional[str], passport_no: Optional[str], lock: bool = False
    ) -> Optional[Guest]:
        """Looks up by TCKN first, otherwise by passport. lock=True locks the row."""
        queryset = Guest.objects.select_for_update() if lock else Guest.objects
        if tc_no:
            return queryset.filter(tc_no=tc_no).first()
        if passport_no:
            return queryset.filter(passport_no=passport_no).first()
        return None

    @classmethod
    def _assert_identity_match(cls, existing_guest: Guest, guest_data: Dict[str, Any]) -> None:
        """Raises 409 if the found record's name does not match the incoming data."""
        name_matches = (
            cls.check_name_match(existing_guest.first_name, guest_data.get("first_name"))
            and cls.check_name_match(existing_guest.last_name, guest_data.get("last_name"))
        )
        if name_matches:
            return

        masked_tc = cls.mask_identifier(existing_guest.tc_no or existing_guest.passport_no)
        raise GuestIdentityConflict(
            detail="This identity number belongs to another guest.",
            existing_guest={
                "id": existing_guest.id,
                "first_name": existing_guest.first_name,
                "last_name": existing_guest.last_name,
                "tc_no": masked_tc,
            },
        )

    @classmethod
    @transaction.atomic
    def resolve_guest(cls, guest_data: Dict[str, Any]) -> tuple[Guest, bool]:
        """
        Resolves a guest (never updates an existing record):
        - If id is given and the identity (TCKN/passport) matches, returns that record.
        - If found by TCKN / passport, checks the name; raises 409 on mismatch.
        - Otherwise creates a new record with race-condition protection.
        """
        if not guest_data:
            raise ValueError("Guest data cannot be empty.")

        guest_id = guest_data.get("id")
        tc_no = cls.normalize_identifier(guest_data.get("tc_no"))
        passport_no = cls.normalize_identifier(guest_data.get("passport_no"))

        # 1. Lookup by ID: return directly if the identity also matches
        if guest_id:
            by_id = Guest.objects.select_for_update().filter(id=guest_id).first()
            if by_id:
                conflicting_tc = tc_no and by_id.tc_no and by_id.tc_no != tc_no
                conflicting_passport = (
                    passport_no and by_id.passport_no and by_id.passport_no != passport_no
                )
                if not conflicting_tc and not conflicting_passport:
                    return by_id, True

        # 2. Lookup by identity (row lock for race-condition protection)
        existing_guest = cls._find_by_identity(tc_no, passport_no, lock=True)
        if existing_guest:
            cls._assert_identity_match(existing_guest, guest_data)
            return existing_guest, True

        # 3. No record found: create a new one; if a concurrent insert conflicts, retry lookup of the existing record
        try:
            with transaction.atomic():
                created_guest = Guest.objects.create(
                    first_name=guest_data.get("first_name"),
                    last_name=guest_data.get("last_name"),
                    tc_no=tc_no,
                    passport_no=passport_no,
                    birth_date=guest_data.get("birth_date"),
                    gender=guest_data.get("gender") or Gender.UNSPECIFIED,
                    email=guest_data.get("email"),
                    phone=guest_data.get("phone"),
                )
                return created_guest, False
        except IntegrityError:
            # Another request may have created a record with the same identity; the same name rule applies.
            existing_guest = cls._find_by_identity(tc_no, passport_no)
            if existing_guest:
                cls._assert_identity_match(existing_guest, guest_data)
                return existing_guest, True
            raise