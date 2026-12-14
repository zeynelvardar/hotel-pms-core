import random
from datetime import timedelta
from django.core.management.base import BaseCommand
from reservations.models import Agency, Reservation, ReservationStatus, HotelSettings
from rooms.models import Room, RoomType
from guests.models import Guest

class Command(BaseCommand):
    help = 'Generates random reservations to test the system.'

    def add_arguments(self, parser):
        parser.add_argument(
            '--count',
            type=int,
            default=300,
            help='Number of reservations to create (between 200 and 400)'
        )

    def handle(self, *args, **options):
        count = options['count']

        rooms = list(Room.objects.all())
        room_types = list(RoomType.objects.all())
        guests = list(Guest.objects.all())
        # Active agencies from the database are used instead of a fixed enum
        agencies = list(Agency.objects.filter(is_active=True))

        if not room_types or not guests:
            self.stdout.write(self.style.ERROR('Error: No Room Type (RoomType) or Guest records found in the database! Add them first.'))
            return

        if not agencies:
            self.stdout.write(self.style.ERROR('Error: No active agency (Agency) found! Add an agency first.'))
            return

        # Fetch the hotel's current system date (to avoid hitting the past-date rule)
        current_date = HotelSettings.get_current_date()

        created_count = 0
        self.stdout.write(f'🚀 Creating {count} test reservations...')

        for _ in range(count):
            room_type = random.choice(room_types)
            guest = random.choice(guests)

            # If rooms exist, we can pick a random one (or leave it empty/unblocked)
            room = random.choice(rooms) if rooms and random.choice([True, False]) else None

            # Random dates forward from the system date (0 to 60 days ahead)
            check_in_offset = random.randint(0, 60)
            stay_duration = random.randint(1, 7)

            check_in_date = current_date + timedelta(days=check_in_offset)
            check_out_date = check_in_date + timedelta(days=stay_duration)

            try:
                Reservation.objects.create(
                    guest=guest,
                    booked_room_type=room_type,
                    room=room,
                    agency=random.choice(agencies),
                    check_in_date=check_in_date,
                    check_out_date=check_out_date,
                    status=ReservationStatus.RESERVED,
                    total_price=random.randint(2000, 25000),
                    notes="Automated test reservation"
                )
                created_count += 1
            except Exception:
                # Silently skip records that hit the PostgreSQL ExclusionConstraint (room overlap) or clean() validation
                continue

        self.stdout.write(self.style.SUCCESS(f'✨ Successfully loaded {created_count} test reservations into the system!'))
