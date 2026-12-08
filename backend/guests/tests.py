from datetime import timedelta
from django.utils import timezone
from django.test import TestCase
from django.core.exceptions import ValidationError
from .models import Guest


class GuestModelTests(TestCase):
    def setUp(self):
        self.valid_tckn = "10000000146"  # Geçerli Mod10 üreten örnek bir test numarası
        self.adult_dob = timezone.localdate() - timedelta(days=365 * 25)  # 25 yaşında
        self.child_dob = timezone.localdate() - timedelta(days=365 * 10)  # 10 yaşında
        self.future_dob = timezone.localdate() + timedelta(days=1)

    def test_guest_without_tc_or_passport_is_valid(self):
        # TC ve pasaport alanları opsiyonel olduğu için boş kayıt doğrulamadan geçmeli.
        guest = Guest(first_name="Test", last_name="User", birth_date=self.adult_dob)
        guest.full_clean()
        self.assertIsNone(guest.tc_no)
        self.assertIsNone(guest.passport_no)

    def test_child_guest_with_past_birth_date_is_valid(self):
        # Ana misafir/yetişkin kuralı modelden çıkarıldığı için çocuk misafir kaydı geçerli olmalı.
        guest = Guest(
            first_name="Test",
            last_name="Child",
            tc_no=self.valid_tckn,
            birth_date=self.child_dob,
        )
        guest.full_clean()
        self.assertEqual(guest.birth_date, self.child_dob)

    def test_future_birth_date_raises_validation_error(self):
        guest = Guest(
            first_name="Future",
            last_name="Guest",
            birth_date=self.future_dob,
        )
        with self.assertRaises(ValidationError):
            guest.full_clean()

    def test_valid_guest_creation_and_save(self):
        guest = Guest(
            first_name="Valid",
            last_name="Adult",
            tc_no=self.valid_tckn,
            birth_date=self.adult_dob,
        )
        guest.save()
        self.assertIsNotNone(guest.pk)