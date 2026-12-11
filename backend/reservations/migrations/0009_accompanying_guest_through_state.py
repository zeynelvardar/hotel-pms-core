"""
Otomatik M2M tablosunu (reservations_reservation_accompanying_guests) veri kaybı olmadan
'through' modeline devreder.

Django, M2M alanına through= eklemeyi AlterField ile desteklemez. Bu yüzden resmî yöntem
kullanılır: yalnızca migration STATE'i güncellenir (database_operations boş), mevcut tablo
aynen kalır. Sonraki migration (0010) bu tabloya snapshot kolonunu ekler.

NOT: 'id' alanı mevcut tablonun id tipiyle uyumlu olmalıdır. Projede DEFAULT_AUTO_FIELD
AutoField ise aşağıdaki BigAutoField'ı AutoField yapın.
Migration sonrası 'python manage.py makemigrations --check' çıktısı boş olmalıdır.
"""

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("guests", "0004_remove_guest_is_main_guest"),
        ("reservations", "0008_add_status_date_indexes"),
    ]

    operations = [
        migrations.SeparateDatabaseAndState(
            state_operations=[
                migrations.CreateModel(
                    name="ReservationAccompanyingGuest",
                    fields=[
                        (
                            "id",
                            models.BigAutoField(
                                auto_created=True,
                                primary_key=True,
                                serialize=False,
                                verbose_name="ID",
                            ),
                        ),
                        (
                            "guest",
                            models.ForeignKey(
                                on_delete=django.db.models.deletion.PROTECT,
                                related_name="accompanying_links",
                                to="guests.guest",
                            ),
                        ),
                        (
                            "reservation",
                            models.ForeignKey(
                                on_delete=django.db.models.deletion.CASCADE,
                                related_name="accompanying_links",
                                to="reservations.reservation",
                            ),
                        ),
                    ],
                    options={
                        "verbose_name": "Rezervasyon Ek Misafiri",
                        "verbose_name_plural": "Rezervasyon Ek Misafirleri",
                        "db_table": "reservations_reservation_accompanying_guests",
                    },
                ),
                migrations.AlterField(
                    model_name="reservation",
                    name="accompanying_guests",
                    field=models.ManyToManyField(
                        blank=True,
                        related_name="accompanying_reservations",
                        through="reservations.ReservationAccompanyingGuest",
                        to="guests.guest",
                        verbose_name="Ek Misafirler",
                    ),
                ),
            ],
            database_operations=[],
        ),
    ]
