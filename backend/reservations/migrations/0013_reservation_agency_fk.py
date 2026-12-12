"""
Adım 2/2: Eski CharField 'agency' alanını kaldırır, FK alanını 'agency' adına taşır
ve NOT NULL + PROTECT kısıtlarını uygular. Veri taşıma 0012'de tamamlanmıştır.
"""

from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):

    dependencies = [
        ("reservations", "0012_agency_model_and_data"),
    ]

    operations = [
        migrations.RemoveField(
            model_name="reservation",
            name="agency",
        ),
        migrations.RenameField(
            model_name="reservation",
            old_name="agency_fk",
            new_name="agency",
        ),
        migrations.AlterField(
            model_name="reservation",
            name="agency",
            field=models.ForeignKey(
                on_delete=django.db.models.deletion.PROTECT,
                related_name="reservations",
                to="reservations.agency",
                verbose_name="Acenta / Satış Kanalı",
            ),
        ),
    ]
