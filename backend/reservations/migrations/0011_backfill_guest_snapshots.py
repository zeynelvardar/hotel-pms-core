"""
Veri migration'ı: Mevcut tüm rezervasyonların ana ve ek misafir snapshot'larını, o anki
Guest profilinden doldurur (batch'li, idempotent: yalnızca boş snapshot'lar işlenir).

UYARI: Bu bug nedeniyle ortak profil daha önce ezilmişse, eski rezervasyonların orijinal
verisi geri getirilemez; snapshot o anki profil değerlerini alır. Bu migration'dan sonra
yapılan değişiklikler rezervasyonlar arasında artık sızmaz.

Migration dosyaları uygulama kodundan bağımsız kalmalıdır; bu yüzden snapshot alan listesi
burada bilinçli olarak yinelenmiştir (guest_snapshot.SNAPSHOT_FIELDS ile aynı).
"""

from django.db import migrations

SNAPSHOT_FIELDS = (
    "first_name",
    "last_name",
    "tc_no",
    "passport_no",
    "birth_date",
    "gender",
    "email",
    "phone",
)
BATCH_SIZE = 500


def _snapshot_from_guest(guest):
    snapshot = {}
    for field in SNAPSHOT_FIELDS:
        value = getattr(guest, field, None)
        if hasattr(value, "isoformat"):
            value = value.isoformat()
        snapshot[field] = value
    return snapshot


def backfill_snapshots(apps, schema_editor):
    Reservation = apps.get_model("reservations", "Reservation")
    Link = apps.get_model("reservations", "ReservationAccompanyingGuest")

    # Ana misafirler
    batch = []
    for reservation in (
        Reservation.objects.filter(guest_snapshot={}).select_related("guest").iterator(chunk_size=BATCH_SIZE)
    ):
        reservation.guest_snapshot = _snapshot_from_guest(reservation.guest)
        batch.append(reservation)
        if len(batch) >= BATCH_SIZE:
            Reservation.objects.bulk_update(batch, ["guest_snapshot"])
            batch = []
    if batch:
        Reservation.objects.bulk_update(batch, ["guest_snapshot"])

    # Ek misafirler
    batch = []
    for link in Link.objects.filter(snapshot={}).select_related("guest").iterator(chunk_size=BATCH_SIZE):
        link.snapshot = _snapshot_from_guest(link.guest)
        batch.append(link)
        if len(batch) >= BATCH_SIZE:
            Link.objects.bulk_update(batch, ["snapshot"])
            batch = []
    if batch:
        Link.objects.bulk_update(batch, ["snapshot"])


class Migration(migrations.Migration):

    dependencies = [
        ("reservations", "0010_guest_snapshot_fields"),
    ]

    operations = [
        migrations.RunPython(backfill_snapshots, migrations.RunPython.noop),
    ]
