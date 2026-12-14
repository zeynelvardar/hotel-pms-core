from datetime import timedelta
from django.utils import timezone
from django.test import TestCase
from django.core.exceptions import ValidationError
from .models import Guest


class GuestModelTests(TestCase):
    def setUp(self):
        self.valid_tckn = "10000000146"  # Sample test number that passes the Mod10 check
        self.adult_dob = timezone.localdate() - timedelta(days=365 * 25)  # 25 years old
        self.child_dob = timezone.localdate() - timedelta(days=365 * 10)  # 10 years old
        self.future_dob = timezone.localdate() + timedelta(days=1)

    def test_guest_without_tc_or_passport_is_valid(self):
        # TCKN and passport fields are optional, so a record without them should pass validation.
        guest = Guest(first_name="Test", last_name="User", birth_date=self.adult_dob)
        guest.full_clean()
        self.assertIsNone(guest.tc_no)
        self.assertIsNone(guest.passport_no)

    def test_child_guest_with_past_birth_date_is_valid(self):
        # The main guest/adult rule was removed from the model, so a child guest record should be valid.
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