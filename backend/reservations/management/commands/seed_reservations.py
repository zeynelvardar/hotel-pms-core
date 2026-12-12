import random
from datetime import timedelta
from django.core.management.base import BaseCommand
from reservations.models import Agency, Reservation, ReservationStatus, HotelSettings
from rooms.models import Room, RoomType
from guests.models import Guest

class Command(BaseCommand):
    help = 'Sistemi test etmek için rastgele rezervasyonlar üretir.'

    def add_arguments(self, parser):
        parser.add_argument(
            '--count',
            type=int,
            default=300,
            help='Oluşturulacak rezervasyon sayısı (200-400 arası)'
        )

    def handle(self, *args, **options):
        count = options['count']

        rooms = list(Room.objects.all())
        room_types = list(RoomType.objects.all())
        guests = list(Guest.objects.all())
        # Sabit enum yerine veritabanındaki aktif acentalar kullanılır
        agencies = list(Agency.objects.filter(is_active=True))

        if not room_types or not guests:
            self.stdout.write(self.style.ERROR('Hata: Veritabanında Oda Tipi (RoomType) veya Misafir (Guest) bulunamadı! Önce onları eklemelisin.'))
            return

        if not agencies:
            self.stdout.write(self.style.ERROR('Hata: Aktif acenta (Agency) bulunamadı! Önce acenta eklemelisin.'))
            return

        # Otelin güncel sistem tarihini alıyoruz (Geçmiş tarih kuralına takılmamak için)
        current_date = HotelSettings.get_current_date()

        created_count = 0
        self.stdout.write(f'🚀 {count} adet test rezervasyonu oluşturuluyor...')

        for _ in range(count):
            room_type = random.choice(room_types)
            guest = random.choice(guests)

            # Eğer odalar varsa rastgele bir oda seçebiliriz (veya boş/blokajsız bırakabiliriz)
            room = random.choice(rooms) if rooms and random.choice([True, False]) else None

            # Sistem gününden ileriye doğru rastgele tarihler (0 ile 60 gün sonrasına)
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
                    notes="Test otomatik rezervasyon"
                )
                created_count += 1
            except Exception:
                # PostgreSQL ExclusionConstraint (oda çakışması) veya clean validasyonuna takılanları sessizce geç
                continue

        self.stdout.write(self.style.SUCCESS(f'✨ Başarıyla {created_count} adet test rezervasyonu sisteme yüklendi!'))
