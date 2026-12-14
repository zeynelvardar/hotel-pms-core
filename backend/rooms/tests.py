"""
Integration tests for the Rooms and RoomType API endpoints, validating role-based
access control (RBAC), the Room Rack (BFF) and CRUD operations.
"""

from datetime import date, timedelta
from decimal import Decimal
from typing import Any, cast

from django.urls import reverse
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response
from rest_framework.test import APIClient, APITestCase

from accounts.models import User, UserRole
from guests.models import Guest
from reservations.models import Agency, Reservation, ReservationStatus
from rooms.models import Room, RoomStatus, RoomType


class RoomsApiTestCase(APITestCase):
    client: APIClient

    def setUp(self) -> None:
        self.client = APIClient()

        # Admin and Receptionist users
        self.admin_user = User.objects.create_user(
            username="admin_user",
            email="admin_test@hotel.com",
            password="Password123!",
            role=UserRole.ADMIN,
        )
        self.reception_user = User.objects.create_user(
            username="reception_user",
            email="rec_test@hotel.com",
            password="Password123!",
            role=UserRole.RECEPTION,
        )

        # Base room type and sample room
        self.standard_type = RoomType.objects.create(
            name="Standart Oda",
            code="STD",
            base_price=Decimal("1500.00"),
            max_adults=2,
            max_children=1,
        )
        self.room_101 = Room.objects.create(
            room_number="101",
            room_type=self.standard_type,
            floor=1,
            status=RoomStatus.VC,
        )

    def test_receptionist_can_list_rooms_but_cannot_create_room_type(self) -> None:
        """Receptionists should be able to read rooms but cannot add new room types."""
        self.client.force_authenticate(user=self.reception_user)

        # Read succeeds (200)
        list_res = cast(Response, self.client.get(reverse("rooms:room-list")))
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        self.assertIsInstance(list_res.data, list)
        self.assertEqual(len(cast(list, list_res.data)), 1)

        # Creating a room type should return a permission error (403)
        create_res = cast(
            Response,
            self.client.post(
                reverse("rooms:room-type-list"),
                {
                    "name": "Deluxe Oda",
                    "code": "DLX",
                    "base_price": "2500.00",
                    "max_adults": 3,
                    "max_children": 1,
                },
                format="json",
            ),
        )
        self.assertEqual(create_res.status_code, status.HTTP_403_FORBIDDEN)

    def test_admin_can_create_room_and_room_type(self) -> None:
        """Admin should be able to add new room types and rooms."""
        self.client.force_authenticate(user=self.admin_user)

        res = cast(
            Response,
            self.client.post(
                reverse("rooms:room-list"),
                {
                    "room_number": "102",
                    "room_type": self.standard_type.pk,
                    "floor": 1,
                    "status": RoomStatus.VC,
                },
                format="json",
            ),
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Room.objects.count(), 2)

    def test_housekeeping_can_change_room_status(self) -> None:
        """Housekeeping staff should be able to successfully update a room's status."""
        hk_user = User.objects.create_user(
            username="hk_user",
            email="hk@hotel.com",
            password="Password123!",
            role=UserRole.HOUSEKEEPING,
        )
        self.client.force_authenticate(user=hk_user)

        url = reverse("rooms:room-change-status", args=[self.room_101.pk])
        res = cast(
            Response,
            self.client.patch(url, {"status": RoomStatus.VD}, format="json"),
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.room_101.refresh_from_db()
        self.assertEqual(self.room_101.status, RoomStatus.VD)

    def test_housekeeping_cannot_change_room_type(self) -> None:
        """Housekeeping permissions cover status only; they cannot change the room type or number."""
        hk_user = User.objects.create_user(
            username="hk_user2",
            email="hk2@hotel.com",
            password="Password123!",
            role=UserRole.HOUSEKEEPING,
        )
        self.client.force_authenticate(user=hk_user)

        url = reverse("rooms:room-detail", args=[self.room_101.pk])
        res = cast(
            Response,
            self.client.patch(url, {"room_number": "999"}, format="json"),
        )

        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_room_rack_api_returns_grouped_data_without_n_plus_one(self) -> None:
        """Verifies that the Room Rack API groups data by floor and issues at most 2 SQL queries."""
        today = timezone.localdate()
        agency, _ = Agency.objects.get_or_create(name=Agency.WALK_IN_NAME)
        guest = Guest.objects.create(
            first_name="Rack",
            last_name="Tester",
            passport_no="RACK1",
            birth_date=date(1990, 1, 1),
        )
        Reservation.objects.create(
            guest=guest,
            room=self.room_101,
            booked_room_type=self.room_101.room_type,
            check_in_date=today,
            check_out_date=today + timedelta(days=1),
            total_price=Decimal("100.00"),
            status=ReservationStatus.IN_HOUSE,
            agency=agency,
        )

        self.client.force_authenticate(user=self.reception_user)
        url = reverse("rooms:room-rack")

        # N+1 check: 1 Room query + 1 Reservation/Guest prefetch query = 2 queries
        with self.assertNumQueries(2):
            raw_res = self.client.get(url)

        res = cast(Response, raw_res)
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        data = cast(dict[str, list[dict[str, Any]]], res.data)

        # 1. Floor data validation
        self.assertIn("1", data)
        rooms_on_floor_1 = data["1"]
        room_101_data = next(
            (r for r in rooms_on_floor_1 if r.get("room_number") == self.room_101.room_number),
            None,
        )

        self.assertIsNotNone(room_101_data)
        assert room_101_data is not None  # Static type guard for Pylance

        active_res = room_101_data.get("active_reservation")
        self.assertIsNotNone(active_res)
        assert active_res is not None

        self.assertEqual(active_res["guest_name"], "Rack Tester")
        self.assertEqual(active_res["status"], ReservationStatus.IN_HOUSE)