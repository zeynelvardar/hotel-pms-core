"""
Database model that manages hotel guest profiles, identity/passport
validation rules and government reporting (KBS) fields.
"""

from django.db import models # Django ORM import
from .validators import validate_tckn, validate_past_date


class Gender(models.TextChoices):
    MALE = "M", "Male"
    FEMALE = "F", "Female"
    UNSPECIFIED = "U", "Unspecified"


class Guest(models.Model): # Model = maps a class to a database table.
    first_name = models.CharField(max_length=100, verbose_name="First Name")
    last_name = models.CharField(max_length=100, verbose_name="Last Name")

    tc_no = models.CharField(
        max_length=11,
        blank=True,
        null=True,
        unique=True,
        validators=[validate_tckn],
        verbose_name="National ID No (TCKN)"
    )
    
    passport_no = models.CharField(
        max_length=50,
        blank=True,
        null=True,
        unique=True,
        verbose_name="Passport No"
    )

    birth_date = models.DateField(
        validators=[validate_past_date],
        verbose_name="Date of Birth",
        null=True,
        blank=True
    )

    gender = models.CharField(
        max_length=1,
        choices=Gender.choices,
        default=Gender.UNSPECIFIED,
        verbose_name="Gender"
    )

    email = models.EmailField(blank=True, null=True, verbose_name="Email")
    phone = models.CharField(max_length=20, blank=True, null=True, verbose_name="Phone")

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Guest"
        verbose_name_plural = "Guests"
        ordering = ["-created_at"]

    def __str__(self) -> str: # Returns the guest's first and last name as the displayed object label.
        return f"{self.first_name} {self.last_name}"

    def clean(self) -> None:
        # Clean text fields; convert empty strings to NULL (None).
        self.tc_no = self.tc_no.strip() if self.tc_no and self.tc_no.strip() else None
        self.passport_no = self.passport_no.strip().upper() if self.passport_no and self.passport_no.strip() else None
        self.first_name = self.first_name.strip() if self.first_name else ""
        self.last_name = self.last_name.strip() if self.last_name else ""
        self.email = self.email.strip().lower() if self.email and self.email.strip() else None
        self.phone = self.phone.strip() if self.phone and self.phone.strip() else None

        super().clean() # We override clean() in this class, so we must still call the models.Model implementation.


    def save(self, *args, **kwargs):
        # Enforce all validations regardless of whether the save comes from admin or the ORM.
        self.full_clean()
        super().save(*args, **kwargs)