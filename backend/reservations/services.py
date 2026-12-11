"""
Rezervasyon Yazma ve İş Mantığı Katmanı (Service Pattern / Business Logic Layer)

Ne Yapar?
1. Durum Geçişleri ve Housekeeping Otomasyonu (ReservationActionService):
   - Check-in, Check-out ve İptal işlemlerini ön büro iş kurallarına göre doğrular.
   - İşlem sonucuna göre bağlı odanın statüsünü otomatik günceller (Check-in -> OC, Check-out -> VD).
2. Gün Sonu Operasyonu (NightAuditService):
   - Otel sistem gününde giriş yapmamış geçmiş tarihli kayıtları topluca NO_SHOW statüsüne çeker.
   - Otelin aktif sistem tarihini (HotelSettings.system_date) 1 gün ileri sarar.
3. Doluluk Oranı Tahmini (OccupancyForecastService):
   - Seçilen tarih aralığı ve oda tipine göre günlük aktif kapasiteyi, dolu oda sayısını ve
     doluluk yüzdesini hesaplar.
4. Ek Misafir Yönetimi (ReservationGuestService):
   - Rezervasyona ek misafir ekler; her ek misafir kendi rezervasyona özel snapshot'ını taşır.
5. Rezervasyona Özel Misafir Verisi (ReservationGuestSnapshotService):
   - Ana ve ek misafirlerin snapshot'larını oluşturur / günceller. Ortak Guest profiline
     ASLA yazmaz; yalnızca kimlik değişiminde yeni/mevcut profili çözümler.

Neyi Çözer?
- HTTP katmanı olan 'views.py' dosyasının iş kurallarıyla şişmesini önler (SRP - Tek Sorumluluk).
- Eşzamanlı işlemlerde (Race Condition) iki resepsiyonistin aynı kaydı bozmasını satır bazlı
  veritabanı kilidi (select_for_update) ve atomik işlemlerle (transaction.atomic) engeller.
- Doluluk tahminində her gün için ayrı SQL sorgusu atmak (N+1 problemi) yerine, veritabanına
  yalnızca 2 sorgu atıp kalan hesaplamayı RAM üzerinde O(N) hızında tamamlar.
- Bir rezervasyondaki misafir düzenlemesinin aynı misafirin diğer rezervasyonlarına sızmasını önler.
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
# 1. REZERVASYON DURUM GEÇİŞLERİ VE ODA STATÜSÜ OTOMASYONU
# ==============================================================================
class ReservationActionService:
    """
    Rezervasyon operasyonlarını ve bu operasyonların oda statülerine
    olan yan etkilerini (side-effects) yöneten servis katmanı.
    """

    # @staticmethod: Sınıfın bir örneğini (self) oluşturmaya gerek kalmadan doğrudan çağrılabilir.
    # @transaction.atomic: Rezervasyon kaydı ve oda statüsü güncellemesi tek bir veritabanı
    # paketinde çalışır; adımlardan biri hata verirse tüm değişiklikler geri alınır (Rollback).
    @staticmethod
    @transaction.atomic
    def process_state_transition(
        reservation_id: int, current_expected_status: str, new_status: str
    ) -> Reservation:
        # 1. Kaydı Bul ve Kilitle
        # Pessimistic Locking (select_for_update): İşlem bitene kadar bu satıra başka bir isteğin yazmasını engeller.
        # room alanı nullable (LEFT OUTER JOIN) olduğu için PostgreSQL yalnızca ana tabloyu (self) kilitlemeye izin verir.
        reservation = (
            Reservation.objects.select_for_update(of=("self",))
            .select_related("room")
            .filter(pk=reservation_id)
            .first()
        )

        # 2. Doğrulamalar (Validations)
        if not reservation:
            raise ValueError("Rezervasyon bulunamadı.")

        # Beklenen başlangıç statüsü kontrolü (Örn: Sadece RESERVED olan kayıt Check-in olabilir)
        if reservation.status != current_expected_status:
            raise ValueError(
                f"Bu işlem sadece '{current_expected_status}' statüsündeki kayıtlar için yapılabilir."
            )

        # Floating Reservation Koruması: Blokajsız kayıt doğrudan check-in yapılamaz
        if new_status == ReservationStatus.IN_HOUSE and not reservation.room:
            raise ValueError("Check-in işlemi için önce odaya blokaj atılmalıdır.")

        if new_status == ReservationStatus.IN_HOUSE and reservation.room:
            room = reservation.room
            
            # Check-in yapılamayacak yasaklı veya uygunsuz statüler
            # (OC: Dolu-Temiz, OD: Dolu-Kirli, OOO: Arızalı, VD: Boş-Kirli)
            invalid_statuses_for_checkin = [
                RoomStatus.OC, 
                RoomStatus.OD, 
                RoomStatus.OOO, 
                RoomStatus.VD
            ]

            if room.status in invalid_statuses_for_checkin or room.status != RoomStatus.VC:
                raise ValueError(
                    f"Oda ({room.room_number}) şu an check-in için uygun değil. "
                    f"Mevcut Oda Durumu: {room.status}. "
                    f"Yalnızca Boş-Temiz (VC) odalara check-in yapılabilir!"
                )

        # 3. Rezervasyon Statüsünü Güncelle (State Machine clean() kuralları çalışır)
        reservation.status = new_status
        reservation.save()

        # 4. Oda Statüsü Yan Etkileri (Housekeeping Otomasyonu)
        room = reservation.room
        room_status_changed = False

        if room:
            if new_status == ReservationStatus.IN_HOUSE:
                room.status = RoomStatus.OC  # Misafir odaya girdi -> Occupied Clean (Dolu-Temiz)
                room_status_changed = True
            elif new_status == ReservationStatus.CHECKED_OUT:
                room.status = RoomStatus.VD  # Misafir çıkış yaptı -> Vacant Dirty (Boş-Kirli)
                room_status_changed = True

            # update_fields: Tüm oda sütunlarını değil, yalnızca değişen 2 alanı SQL UPDATE sorgusuna dahil eder.
            if room_status_changed:
                room.save(update_fields=["status", "updated_at"])

        return reservation


# ==============================================================================
# 2. NIGHT AUDIT (GÜN SONU) OPERASYONU
# ==============================================================================
class NightAuditService:
    """
    Night Audit tarafından tetiklenen Gün Sonu İşlemi.
    1. Tarihi geçmiş ve giriş yapmamış (RESERVED) kayıtları NO_SHOW yapar.
    2. Sistem gününü 1 gün ileri alır.
    """

    # Atomik işlem: No-show güncellemesi başarılı olup tarih ilerlemesi başarısız olursa
    # sistemin tutarsız kalmaması için tüm işlem geri alınır.
    @staticmethod
    @transaction.atomic
    def execute_end_of_day() -> dict:
        settings, _ = HotelSettings.objects.get_or_create(pk=1)
        current_date = settings.system_date

        # 0. Check-out kontrolü
        # Çıkış günü bugün olup hala odada (IN-HOUSE) olan rezervasyon
        # varsa gün sonu yapılmaz. Bu kontrol hiçbir veri değişmeden önce yapılır.
        pending_checkouts = Reservation.objects.filter(
            status=ReservationStatus.IN_HOUSE,
            check_out_date=current_date,
        ).exists() # ilk bulduğunu getir, tüm tabloyu taramaz, hızlıdır.

        if pending_checkouts:
            raise ValidationError(
                "Check-out edilmemiş odalar var! Gün sonu yapılamaz! Lütfen kontrol edin."
            )

        # 1. Gelmeyen Rezervasyonları (No-Show) güncelle
        no_show_counts = Reservation.objects.filter(
            status=ReservationStatus.RESERVED,
            check_in_date__lt=current_date,
        ).update(status=ReservationStatus.NO_SHOW)

        # 2. Sistem Tarihini İleri Sar
        settings.system_date = current_date + timedelta(days=1)
        settings.save()

        return {
            "new_system_date": settings.system_date,
            "no_shows_processed": no_show_counts,
        }


# ==============================================================================
# 3. OCCUPANCY FORECAST (DOLULUK ORANI TAHMİNİ) HESAPLAMA MOTORU
# ==============================================================================
class OccupancyForecastService:
    """
    Otelin ileri veya geriye dönük doluluk raporunu hesaplayan servis.
    N+1 probleminden kaçınmak için veritabanına sadece 2 sorgu atar (Odalar ve Rezervasyonlar).
    Kalan tüm eşleştirme (In-memory aggregation) Python seviyesinde O(N) hızında yapılır.
    """

    @staticmethod
    def generate_forecast(
        start_date_str: str, end_date_str: str, room_type_id: str | None = None) -> list[dict]:
        # 1. Tarih Doğrulama
        start_date = parse_date(start_date_str)
        end_date = parse_date(end_date_str)

        if not start_date or not end_date or start_date > end_date:
            raise ValueError(
                "Geçerli bir tarih aralığı (start_date, end_date) belirtilmelidir."
            )

        # 2. Veritabanı Sorgusu: Toplam Oda Kapasitesi
        # PMS Kuralı: Kapasiteye aktif olan tüm odalar (Arızalı/OOO dahil) eklenir.
        room_qs = Room.objects.filter(is_active=True)
        if room_type_id:
            room_qs = room_qs.filter(room_type_id=room_type_id)

        total_rooms_count = room_qs.count()
        if total_rooms_count == 0:
            return []  # Seçili tipte veya otelde oda yoksa boş döner.

        # 3. Veritabanı Sorgusu: İlgili Tarih Aralığındaki Rezervasyonlar
        # Tarih Kesişimi (Interval Overlap) Formülü:
        # Rapor aralığından önce giriş yapmış olsa bile çıkış tarihi rapor başlangıcından büyük olan
        # ve giriş tarihi rapor bitişinden küçük/eşit olan tüm konaklamaları tek sorguda yakalar.
        # PMS Kuralı: İptal (CANCELLED) ve Gelmeyen (NO_SHOW) kayıtlar doluluktan sayılmaz.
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

        # Performans için yalnızca tarih sütunlarını çekip RAM'e alıyoruz
        # values_list: Ağır Django Model nesneleri oluşturmadan hafif tuple listesi döner.
        reservations = res_qs.values_list("check_in_date", "check_out_date")

        # 4. Bellek İçi Optimizasyon (In-Memory Aggregation)
        # Gün bazlı boş bir "Takvim Sözlüğü" oluşturulur. O(D) Karmaşıklık
        forecast_dict = {}  # tarih aralıklarını tutar.
        current_day = start_date
        while current_day <= end_date:
            forecast_dict[current_day] = 0  # boş günler 0 değerini alsın diye başlangıç değeri atandı.
            current_day += timedelta(days=1)  # tarih döngünün her adımında +1 gün artar.

        # Her rezervasyonun konaklama günleri ilgili takvim gününe +1 eklenir. O(N * Kalış Süresi)
        for check_in, check_out in reservations:
            # Sadece aradığımız aralıktaki günleri saymak için sınırları (clamp) belirliyoruz
            res_start = max(check_in, start_date)  # rapor başlangıcından önceki günleri eler.
            res_end = min(check_out, end_date + timedelta(days=1))  # Check-out günü dolu SAYILMAZ (PMS Kuralı)

            curr = res_start  # rezervasyonun rapordaki başlangıç tarihi
            while curr < res_end:
                if curr in forecast_dict:  # forecast_dict içinde seçilen tarih var mı?
                    forecast_dict[curr] += 1  # var ise tarih karşısındaki sayıya +1 eklenir.
                curr += timedelta(days=1)  # döngü aynı günde takılmasın diye tarihi 1 gün ileri sarar.

        # 5. Sonuç Çıktısı (Serialization)
        result_list = []

        # dict.items() yerine while döngüsüyle tarih sırasını garanti ediyoruz.
        current_day = start_date
        while current_day <= end_date:  # başlangıç, bitişten küçük veya eşitse döngü devam eder.
            occupied_count = forecast_dict[current_day]  # takvim sözlüğüne git, current_day sayfasındaki oda sayısını getir.

            # % hesaplama: (Dolu / Toplam) * 100 (Oda yoksa %0 güvenliği)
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
# 4. REZERVASYON EK MİSAFİR YÖNETİM SERİSİ
# ==============================================================================
class ReservationGuestService:
    """
    Rezervasyonlara ek misafir ekleme operasyonlarının iş kuralları,
    atomik işlemler ve eşzamanlılık (concurrency) güvenliğiyle yöneten servis.
    """

    @staticmethod
    @transaction.atomic
    def add_accompanying_guest(reservation_id: int, guest_data: dict) -> Reservation:
        """
        Güvenli ek misafir ekleme akışı:
        1. Veritabanına dokunmayan girdi kontrolünü kilitten önce yapar.
        2. Rezervasyonu row-level kilitler (select_for_update).
        3. Kapalı statü ve varlık kontrollerini yapar.
        4. Ortak GuestService mantığıyla profili çözer (mevcut profili ASLA güncellemez).
        5. Ana misafir ve mükerrer ek misafir çakışmalarını engeller.
        6. Bağlantıyı REZERVASYONA ÖZEL snapshot ile oluşturur.
        7. Güncel rezervasyon nesnesini ilişkileriyle birlikte taze olarak döner.
        """
        # 1. Girdi Kontrolü (DB'ye dokunmaz, kilidi boşuna almamak için en başta)
        if not guest_data:
            raise ValidationError("Ek misafir bilgileri boş olamaz.")

        # 2. Rezervasyonu Kilitle ve Bul (Pessimistic Locking)
        reservation = (
            Reservation.objects.select_for_update(of=("self",))
            .filter(pk=reservation_id)
            .first()
        )

        if not reservation:
            raise NotFound("Rezervasyon bulunamadı.")

        # 3. Statü Doğrulaması (Kapalı Rezervasyonlara M2M değişiklik yapılamaz)
        if reservation.status in Reservation.CLOSED_STATUSES:
            raise ValidationError(
                "İptal edilmiş, çıkış yapılmış veya no-show statüsündeki rezervasyonlara ek misafir eklenemez."
            )

        # 4. Misafiri Ortak Servis ile Çöz (is_main_guest=False)
        guest, _ = GuestService.resolve_guest(guest_data)

        # 5. İş Kuralı Validasyonları
        # NOT: Aşağıdaki kontrollerden biri hata fırlatırsa @transaction.atomic sayesinde
        # 4. adımda oluşan yeni profil de geri alınır.
        # Kural A: Ana misafir, ek misafir olarak eklenemez.
        if guest.id == reservation.guest_id:
            raise ValidationError("Ana misafir, ek misafir listesine eklenemez.")

        # Kural B: Mükerrer ek misafir kontrolü (Zaten listede var mı?)
        if ReservationAccompanyingGuest.objects.filter(reservation=reservation, guest=guest).exists():
            raise ValidationError(f"Bu misafir ({guest}) zaten bu rezervasyonun ek misafir listesinde kayıtlı.")

        # 6. İlişkiyi Rezervasyona Özel Snapshot ile Kur
        ReservationAccompanyingGuest.objects.create(
            reservation=reservation,
            guest=guest,
            snapshot=build_snapshot(guest, guest_data),
        )

        # 7. Bayat Veri Koruması: Kaydı, Dashboard serializer'ının beklediği ortak sorguyla taze çekip dönüyoruz.
        return ReservationDashboardSelector.get_base_queryset().get(pk=reservation_id)


# ==============================================================================
# 5. REZERVASYONA ÖZEL MİSAFİR VERİSİ (SNAPSHOT) SERVİSİ
# ==============================================================================
class ReservationGuestSnapshotService:
    """
    Rezervasyon içinden yapılan misafir düzenlemelerini yönetir.

    Temel ilke: Ortak Guest profili (repeat guest kaydı) bu servis tarafından ASLA güncellenmez.
    - Kimlik (TCKN/pasaport) aynı kalıyorsa: yalnızca bu rezervasyonun snapshot'ı değişir.
    - Kimlik değişiyorsa: GuestService.resolve_guest ile mevcut profil bulunur veya yeni profil
      açılır (isim uyuşmazlığında 409 GuestIdentityConflict), bağlantı o profile taşınır.
    """

    # ---------- Yardımcılar ----------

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
        """(bağlanacak profil, yeni snapshot) döner."""
        clean_data = {key: value for key, value in data.items() if key != "id"}

        if cls._identity_changed(current_guest, clean_data):
            if is_closed:
                raise ValidationError(
                    "Kapalı rezervasyonlarda misafir kimliği değiştirilemez; yalnızca ad ve iletişim bilgileri düzeltilebilir."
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
            raise NotFound("Rezervasyon bulunamadı.")
        return reservation

    # ---------- Oluşturma / toplu yazım (serializer tarafından kullanılır) ----------

    @staticmethod
    def build_main_snapshot(guest: Guest, data: Mapping[str, Any]) -> dict:
        return build_snapshot(guest, data)

    @staticmethod
    def replace_accompanying(
        reservation: Reservation, resolved: list[tuple[Guest, Mapping[str, Any]]]
    ) -> None:
        """
        Ek misafir listesini verilen listeyle eşitler (eski .set() davranışı):
        - Listede olmayan bağlantılar silinir.
        - Mevcut bağlantıların snapshot'ı korunur, gelen dolu değerlerle güncellenir.
        - Yeni misafirler kendi snapshot'ıyla eklenir.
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

    # ---------- Misafir kartından düzenleme ----------

    @classmethod
    @transaction.atomic
    def update_main_guest(cls, reservation_id: int, guest_data: Mapping[str, Any]) -> Reservation:
        """PATCH /reservations/{id}/guest/ : yalnızca bu rezervasyonun ana misafir verisi."""
        if not guest_data:
            raise ValidationError("Misafir bilgileri boş olamaz.")

        reservation = cls._lock_reservation(reservation_id)
        is_closed = reservation.status in Reservation.CLOSED_STATUSES

        new_guest, snapshot = cls._resolve_edit(
            reservation.guest, reservation.guest_snapshot, guest_data, is_closed
        )

        if new_guest.id != reservation.guest_id:
            if ReservationAccompanyingGuest.objects.filter(
                reservation=reservation, guest=new_guest
            ).exists():
                raise ValidationError("Bu misafir zaten bu rezervasyonun ek misafir listesinde kayıtlı.")

        # Reservation.save() / full_clean() konaklama kurallarını (tarih, oda) tekrar çalıştırır;
        # burada konaklama verisi değişmediği için doğrudan UPDATE kullanılır.
        Reservation.objects.filter(pk=reservation.pk).update(
            guest=new_guest, guest_snapshot=snapshot, updated_at=timezone.now()
        )
        return cls._fresh(reservation_id)

    @classmethod
    @transaction.atomic
    def update_accompanying_guest(
        cls, reservation_id: int, guest_id: int, guest_data: Mapping[str, Any]
    ) -> Reservation:
        """PATCH /reservations/{id}/accompanying-guests/{guest_id}/ : yalnızca bu bağlantının snapshot'ı."""
        if not guest_data:
            raise ValidationError("Misafir bilgileri boş olamaz.")

        reservation = cls._lock_reservation(reservation_id)
        is_closed = reservation.status in Reservation.CLOSED_STATUSES

        link = (
            ReservationAccompanyingGuest.objects.select_for_update(of=("self",))
            .select_related("guest")
            .filter(reservation=reservation, guest_id=guest_id)
            .first()
        )
        if not link:
            raise NotFound("Bu rezervasyonda belirtilen ek misafir bulunamadı.")

        new_guest, snapshot = cls._resolve_edit(link.guest, link.snapshot, guest_data, is_closed)

        if new_guest.id != link.guest_id:
            if new_guest.id == reservation.guest_id:
                raise ValidationError("Ana misafir, ek misafir listesine eklenemez.")
            if ReservationAccompanyingGuest.objects.filter(
                reservation=reservation, guest=new_guest
            ).exists():
                raise ValidationError("Bu misafir zaten bu rezervasyonun ek misafir listesinde kayıtlı.")
            link.guest = new_guest

        link.snapshot = snapshot
        link.save(update_fields=["guest", "snapshot"])
        Reservation.objects.filter(pk=reservation.pk).update(updated_at=timezone.now())
        return cls._fresh(reservation_id)
