from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction

from rooms.models import Room, RoomType

# Her oda tipi için: (ad, kod, fiyat, ilk kat, son kat)
ROOM_TYPES = [
    ("Standard Land View", "STD-LV", Decimal("100.00"), 1, 5),
    ("Standard Sea View", "STD-SV", Decimal("130.00"), 6, 10),
]
ROOMS_PER_FLOOR = 10


class Command(BaseCommand):
    help = "Creates 2 mock room types and 100 rooms (50 land view, 50 sea view)."

    @transaction.atomic
    def handle(self, *args, **options):
        created_rooms = 0

        for name, code, price, first_floor, last_floor in ROOM_TYPES:
            room_type, _ = RoomType.objects.update_or_create(
                code=code,
                defaults={
                    "name": name,
                    "base_price": price,
                    "max_adults": 2,
                    "max_children": 1,
                    "is_active": True,
                },
            )

            for floor in range(first_floor, last_floor + 1):
                for number in range(1, ROOMS_PER_FLOOR + 1):
                    room_number = str(floor * 100 + number)  # 101, 102 ... 1010
                    _, created = Room.objects.get_or_create(
                        room_number=room_number,
                        defaults={
                            "room_type": room_type,
                            "floor": floor,
                            "status": "VC",
                            "is_active": True,
                        },
                    )
                    if created:
                        created_rooms += 1

        self.stdout.write(self.style.SUCCESS(f"Done. {created_rooms} new rooms created."))