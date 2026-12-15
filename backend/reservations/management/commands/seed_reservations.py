import random
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from django.core.management.base import BaseCommand
from django.db import models, transaction

from guests.models import Guest
from reservations.models import Agency, HotelSettings, Reservation, ReservationStatus
from rooms.models import Room, RoomType


class Command(BaseCommand):
    help = "Generates random reservations to test the system."

    def add_arguments(self, parser) -> None:
        parser.add_argument(
            "--count",
            type=int,
            default=300,
            help="Number of reservations to create (between 200 and 400)",
        )

    def _build_required_defaults(
        self, model_cls: type[models.Model], overrides: dict[str, Any]
    ) -> dict[str, Any]:
        """Populates any extra required model fields with safe fallback values."""
        data: dict[str, Any] = dict(overrides)

        for field in model_cls._meta.concrete_fields:
            if (
                field.primary_key
                or field.name in data
                or field.null
                or field.blank
                or field.has_default()
            ):
                continue

            if isinstance(field, models.EmailField):
                data[field.name] = f"guest_{random.randint(1000, 9999)}@example.com"
            elif isinstance(field, models.BooleanField):
                data[field.name] = True
            elif isinstance(field, models.DecimalField):
                data[field.name] = Decimal("0.00")
            elif isinstance(field, (models.IntegerField, models.FloatField)):
                data[field.name] = 0
            elif isinstance(field, models.DateField):
                data[field.name] = date.today()
            elif isinstance(field, (models.CharField, models.TextField)):
                if field.choices:
                    data[field.name] = field.choices[0][0]
                else:
                    max_len = getattr(field, "max_length", None) or 20
                    data[field.name] = "TEST"[:max_len]

        return data

    def _ensure_sample_guests(self, min_count: int = 20) -> list[Guest]:
        existing_guests = list(Guest.objects.all())
        needed = max(0, min_count - len(existing_guests))

        if needed > 0:
            self.stdout.write(
                self.style.WARNING(
                    f"⚠️ No sufficient Guest records found. Creating {needed} sample guests..."
                )
            )
            for idx in range(1, needed + 1):
                overrides = {
                    "first_name": f"Guest{idx}",
                    "last_name": "Sample",
                    "email": f"sample.guest{idx}@example.com",
                    "phone": f"+90555000{idx:04d}",
                }
                valid_field_names = {f.name for f in Guest._meta.concrete_fields}
                filtered_overrides = {
                    k: v for k, v in overrides.items() if k in valid_field_names
                }
                payload = self._build_required_defaults(Guest, filtered_overrides)
                Guest.objects.create(**payload)

        return list(Guest.objects.all())

    def _ensure_active_agencies(self) -> list[Agency]:
        agencies = list(Agency.objects.filter(is_active=True))
        if agencies:
            return agencies

        self.stdout.write(
            self.style.WARNING(
                "⚠️ No active Agency found. Creating default sample agencies..."
            )
        )
        default_agencies = [
            ("Direct / Walk-In", "DIRECT"),
            ("Booking.com", "BOOKING"),
            ("Expedia", "EXPEDIA"),
        ]
        valid_field_names = {f.name for f in Agency._meta.concrete_fields}

        for name, code in default_agencies:
            overrides = {
                "name": name,
                "code": code,
                "is_active": True,
            }
            filtered_overrides = {
                k: v for k, v in overrides.items() if k in valid_field_names
            }
            payload = self._build_required_defaults(Agency, filtered_overrides)
            Agency.objects.create(**payload)

        return list(Agency.objects.filter(is_active=True))

    def handle(self, *args: Any, **options: Any) -> None:
        count: int = options["count"]

        rooms = list(Room.objects.all())
        room_types = list(RoomType.objects.all())

        if not room_types:
            self.stdout.write(
                self.style.ERROR(
                    "Error: No RoomType records found in the database! Run 'python manage.py seed_rooms' first."
                )
            )
            return

        guests = self._ensure_sample_guests()
        agencies = self._ensure_active_agencies()

        # Fetch the hotel's current system date (to avoid hitting the past-date rule)
        current_date = HotelSettings.get_current_date()

        created_count = 0
        self.stdout.write(f"🚀 Creating {count} test reservations...")

        for _ in range(count):
            room_type = random.choice(room_types)
            guest = random.choice(guests)

            # Pick a random room or leave unblocked
            room = (
                random.choice(rooms)
                if rooms and random.choice([True, False])
                else None
            )

            # Random dates forward from the system date (0 to 60 days ahead)
            check_in_offset = random.randint(0, 60)
            stay_duration = random.randint(1, 7)

            check_in_date = current_date + timedelta(days=check_in_offset)
            check_out_date = check_in_date + timedelta(days=stay_duration)

            try:
                # Savepoint isolates PostgreSQL ExclusionConstraint errors per iteration
                with transaction.atomic():
                    Reservation.objects.create(
                        guest=guest,
                        booked_room_type=room_type,
                        room=room,
                        agency=random.choice(agencies),
                        check_in_date=check_in_date,
                        check_out_date=check_out_date,
                        status=ReservationStatus.RESERVED,
                        total_price=random.randint(2000, 25000),
                        notes="Automated test reservation",
                    )
                created_count += 1
            except Exception:
                # Silently skip records that hit ExclusionConstraint (room overlap) or clean() validation
                continue

        self.stdout.write(
            self.style.SUCCESS(
                f"✨ Successfully loaded {created_count} test reservations into the system!"
            )
        )
