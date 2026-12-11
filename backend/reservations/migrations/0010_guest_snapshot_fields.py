"""
Snapshot kolonlarını ekler ve through tablosuna (reservation, guest) tekilliğini
Django seviyesinde tanıtır. Mevcut satırlar boş snapshot ({}) ile başlar; 0011 doldurur.
"""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("reservations", "0009_accompanying_guest_through_state"),
    ]

    operations = [
        migrations.AddField(
            model_name="reservation",
            name="guest_snapshot",
            field=models.JSONField(
                blank=True, default=dict, verbose_name="Ana Misafir Snapshot (Rezervasyona Özel)"
            ),
        ),
        migrations.AddField(
            model_name="reservationaccompanyingguest",
            name="snapshot",
            field=models.JSONField(blank=True, default=dict, verbose_name="Ek Misafir Snapshot"),
        ),
        migrations.AddConstraint(
            model_name="reservationaccompanyingguest",
            constraint=models.UniqueConstraint(
                fields=("reservation", "guest"), name="uniq_reservation_accompanying_guest"
            ),
        ),
    ]
