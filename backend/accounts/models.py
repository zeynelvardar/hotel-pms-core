# In Django, accounts/models.py is where the database tables
# (models) for users, authentication and profile management are defined.

from django.contrib.auth.models import AbstractUser, UserManager
from django.db import models


class UserRole(models.TextChoices):
    ADMIN = "ADMIN", "Administrator"
    RECEPTION = "RECEPTION", "Receptionist"
    HOUSEKEEPING = "HOUSEKEEPING", "Housekeeping"


class User(AbstractUser):
    """
    Custom user model for the hotel PMS.
    Email is required and unique. Provides role-based authorization.
    """
    email = models.EmailField(unique=True, verbose_name="Email Address")
    role = models.CharField(
        max_length=20,
        choices=UserRole.choices,
        default=UserRole.RECEPTION,
        verbose_name="User Role",
        db_index=True,
    )
    phone_number = models.CharField(
        max_length=20,
        blank=True,
        null=True,
        verbose_name="Phone Number",
    )

    objects = UserManager()

    USERNAME_FIELD = "username"
    EMAIL_FIELD = "email"
    REQUIRED_FIELDS = ["email", "role"]

    class Meta:
        verbose_name = "User"
        verbose_name_plural = "Users"
        ordering = ["-date_joined"]

    def __str__(self) -> str:
        return f"{self.username} ({self.get_role_display()})" # type: ignore
    
    @property
    def is_hotel_admin(self) -> bool:
        return self.role == UserRole.ADMIN or self.is_superuser

    @property
    def is_receptionist(self) -> bool:
        return self.role == UserRole.RECEPTION

    @property
    def is_housekeeper(self) -> bool:
        return self.role == UserRole.HOUSEKEEPING