"""
Adım 1/2: Dinamik Agency tablosunu oluşturur ve mevcut sabit acenta kodlarını Agency satırlarına taşır.

Bu migration yalnızca yeni alanı (agency_fk, geçici, nullable) doldurur; eski CharField 'agency'
alanına dokunmaz. Şema değişikliği (eski alanın kaldırılması, FK'nın yeniden adlandırılması) 0013'tedir.
İki adım ayrı transaction'larda çalışır; böylece PostgreSQL'in "pending trigger events" hatası önlenir.

Migration dosyaları uygulama kodundan bağımsız olmalıdır; bu yüzden acenta etiketleri burada
bilinçli olarak yinelenmiştir.
"""

from django.db import migrations, models
import django.db.models.deletion
from django.db.models.functions import Lower

WALK_IN_NAME = "Münferit (Walk-in)"
LEGACY_DEFAULT_CODE = "DIRECT"

LEGACY_AGENCY_LABELS = {
    "DIRECT": "Münferit (Walk-in)",
    "BOOKING": "Booking.com",
    "EXPEDIA": "Expedia",
    "ETS": "ETS Tur",
    "TATILBUDUR": "TatilBudur",
    "ODAMAX": "Odamax",
    "CORAL": "Coral Travel / Odeon",
    "ANEX": "Anex Tour",
    "CORPORATE": "Kurumsal Şirket",
}


def _get_or_create_agency(Agency, name):
    existing = Agency.objects.filter(name__iexact=name).first()
    if existing:
        return existing
    return Agency.objects.create(name=name, is_active=True)


def forwards(apps, schema_editor):
    Agency = apps.get_model("reservations", "Agency")
    Reservation = apps.get_model("reservations", "Reservation")

    # Münferit (Walk-in) her durumda mevcut olmalı (varsayılan acenta olarak kullanılır).
    walk_in = _get_or_create_agency(Agency, WALK_IN_NAME)

    legacy_codes = set(Reservation.objects.values_list("agency", flat=True).distinct())
    for code in legacy_codes:
        if code:
            label = LEGACY_AGENCY_LABELS.get(code, code)  # bilinmeyen ham değer de kaybolmaz
        else:
            label = WALK_IN_NAME
        agency = _get_or_create_agency(Agency, label)
        Reservation.objects.filter(agency=code).update(agency_fk=agency)

    # Güvenlik ağı: hiçbir rezervasyon FK'sız kalmasın (0013 NOT NULL uygular).
    Reservation.objects.filter(agency_fk__isnull=True).update(agency_fk=walk_in)


def backwards(apps, schema_editor):
    Agency = apps.get_model("reservations", "Agency")
    Reservation = apps.get_model("reservations", "Reservation")

    reverse_map = {label: code for code, label in LEGACY_AGENCY_LABELS.items()}
    for agency in Agency.objects.all():
        # Eski CharField(max_length=20) alanına geri yazılır; bilinmeyen adlar kırpılır.
        code = reverse_map.get(agency.name) or agency.name[:20] or LEGACY_DEFAULT_CODE
        Reservation.objects.filter(agency_fk=agency).update(agency=code)


class Migration(migrations.Migration):

    dependencies = [
        ("reservations", "0011_backfill_guest_snapshots"),
    ]

    operations = [
        migrations.CreateModel(
            name="Agency",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("name", models.CharField(max_length=100, verbose_name="Acenta Adı")),
                ("is_active", models.BooleanField(default=True, verbose_name="Aktif mi?")),
                ("created_at", models.DateTimeField(auto_now_add=True, verbose_name="Oluşturulma Tarihi")),
            ],
            options={
                "verbose_name": "Acenta",
                "verbose_name_plural": "Acentalar",
                "ordering": ["name"],
            },
        ),
        migrations.AddConstraint(
            model_name="agency",
            constraint=models.UniqueConstraint(Lower("name"), name="uniq_agency_name_ci"),
        ),
        migrations.AddField(
            model_name="reservation",
            name="agency_fk",
            field=models.ForeignKey(
                null=True,
                on_delete=django.db.models.deletion.PROTECT,
                related_name="reservations",
                to="reservations.agency",
            ),
        ),
        migrations.RunPython(forwards, backwards),
    ]
