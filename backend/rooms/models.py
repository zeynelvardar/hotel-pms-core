"""
Database models that manage hotel room types, physical room entities,
housekeeping statuses and floor layout.
"""

from django.db import models
from django.core.validators import MinValueValidator
from django.core.exceptions import ValidationError


class RoomStatus(models.TextChoices):
    VC = "VC", "Vacant Clean"
    VD = "VD", "Vacant Dirty"
    OC = "OC", "Occupied Clean"
    OD = "OD", "Occupied Dirty"
    OOO = "OOO", "Out of Order"


class RoomType(models.Model):
    """
    Hotel room types and base capacity/price definitions.
    (The reservation system's "booked_room_type" field is populated from here.)
    """
    name = models.CharField(max_length=100, unique=True, verbose_name="Room Type Name")
    code = models.CharField(max_length=10, unique=True, verbose_name="Room Type Code", db_index=True)
    base_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)],
        verbose_name="Nightly Rate",
    )
    max_adults = models.PositiveSmallIntegerField(default=2, verbose_name="Maximum Adults")
    max_children = models.PositiveSmallIntegerField(default=1, verbose_name="Maximum Children")
    description = models.TextField(blank=True, null=True, verbose_name="Description")
    is_active = models.BooleanField(default=True, verbose_name="Active?")

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Room Type"
        verbose_name_plural = "Room Types"
        ordering = ["name"]

    def __str__(self) -> str:
        return f"{self.name} ({self.code})"

    def clean(self) -> None:
        super().clean()
        if self.max_adults < 1:
            raise ValidationError({"max_adults": "A room type must have a capacity of at least 1 adult."})

    def save(self, *args, **kwargs):
        self.full_clean()
        super().save(*args, **kwargs)


class Room(models.Model):
    """
    Physical room entity. Includes status management and floor placement.
    (The pool object that room-blocked reservations are linked to.)
    """
    room_number = models.CharField(
        max_length=20,
        unique=True,
        db_index=True,
        verbose_name="Room Number",
    )
    room_type = models.ForeignKey(
        RoomType,
        on_delete=models.PROTECT,
        related_name="rooms",
        verbose_name="Room Type",
    )
    floor = models.IntegerField(default=1, verbose_name="Floor")
    status = models.CharField(
        max_length=5,
        choices=RoomStatus.choices,
        default=RoomStatus.VC,
        db_index=True,
        verbose_name="Room Status",
    )
    is_active = models.BooleanField(default=True, verbose_name="In Use?")
    notes = models.TextField(blank=True, null=True, verbose_name="Room Notes")

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Room"
        verbose_name_plural = "Rooms"
        ordering = ["room_number"]

    def __str__(self) -> str:
        status_label = self.get_status_display() if hasattr(self, "get_status_display") else self.status
        return f"Room {self.room_number} - {self.room_type.code} [{status_label}]"

    def clean(self) -> None:
        super().clean()
        if self.room_number:
            self.room_number = self.room_number.strip().upper()
            if not self.room_number:
                raise ValidationError({"room_number": "Room number cannot be empty."})

    def save(self, *args, **kwargs):
        self.full_clean()
        super().save(*args, **kwargs)