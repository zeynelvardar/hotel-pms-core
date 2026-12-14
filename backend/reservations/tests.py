from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, timedelta
from typing import Any, cast

from django.core.exceptions import ValidationError
from django.db import IntegrityError, close_old_connections, transaction
from django.test import TestCase, TransactionTestCase
from django.urls import reverse
from rest_framework import status
from rest_framework.response import Response
from rest_framework.test import APIClient, APITestCase

from accounts.models import User, UserRole
from guests.models import Guest
from rooms.models import Room, RoomStatus, RoomType
from .models import Agency, HotelSettings, Reservation, ReservationStatus

# Helper constants that generate valid TCKN (Turkish national ID) checksums (validated 10th and 11th digits)
VALID_TCKN_PRIMARY = "13579246816"
VALID_TCKN_SECONDARY = "10000000146"
VALID_TCKN_THIRD = "24681357994"
INVALID_TCKN = "12345678901"


class ReservationConcurrencyTests(TestCase):
    def setUp(self) -> None:
        self.guest1 = Guest.objects.create(
            first_name="Zeynel",
            last_name="Test",
            tc_no=VALID_TCKN_PRIMARY,
            birth_date=date(1990, 1, 1),
        )
        self.guest2 = Guest.objects.create(
            first_name="John",
            last_name="Doe",
            passport_no="U987654321",
            birth_date=date(1985, 5, 15),
        )
        self.room_type = RoomType.objects.create(
            name="Standard Room",
            code="STD",
            base_price=1500,
            max_adults=2,
            max_children=1,
        )
        self.room = Room.objects.create(
            room_number="101",
            room_type=self.room_type,
            floor=1,
        )
        self.agency, _ = Agency.objects.get_or_create(name="Münferit (Walk-in)")
        self.system_date = HotelSettings.get_current_date()

    def test_floating_reservation_creation(self) -> None:
        """Unassigned (Floating / room=None) reservations must be creatable without hitting the GiST overlap constraint."""
        res1 = Reservation.objects.create(
            guest=self.guest1,
            booked_room_type=self.room_type,
            room=None,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=3),
            total_price=4500,
            status=ReservationStatus.RESERVED,
        )
        res2 = Reservation.objects.create(
            guest=self.guest2,
            booked_room_type=self.room_type,
            room=None,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=3),
            total_price=4500,
            status=ReservationStatus.RESERVED,
        )
        self.assertIsNotNone(res1.id)
        self.assertIsNotNone(res2.id)
        self.assertIsNone(res1.room)

    def test_overlapping_reservations_are_blocked(self) -> None:
        """Reservations with overlapping dates assigned to the same physical room must be blocked."""
        Reservation.objects.create(
            guest=self.guest1,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=3),
            total_price=4500,
            status=ReservationStatus.RESERVED,
        )

        overlapping_res = Reservation(
            guest=self.guest2,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date + timedelta(days=1),
            check_out_date=self.system_date + timedelta(days=4),
            total_price=4500,
            status=ReservationStatus.RESERVED,
        )

        with self.assertRaises(ValidationError) as context:
            overlapping_res.save()

        self.assertIn(
            "existing reservation",
            context.exception.message_dict.get("check_in_date", [""])[0],
        )

    def test_day_use_overlap_is_blocked(self) -> None:
        """A second one-night stay overlapping on the same day must be blocked."""
        Reservation.objects.create(
            guest=self.guest1,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=1),
            total_price=1000,
            status=ReservationStatus.RESERVED,
        )

        day_use_overlap = Reservation(
            guest=self.guest2,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=1),
            total_price=1000,
            status=ReservationStatus.RESERVED,
        )

        with self.assertRaises(ValidationError):
            day_use_overlap.save()

    def test_back_to_back_reservations_are_allowed(self) -> None:
        """A guest's check-out day must allow another guest to check in on that same day."""
        Reservation.objects.create(
            guest=self.guest1,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=3000,
            status=ReservationStatus.RESERVED,
        )

        back_to_back_res = Reservation(
            guest=self.guest2,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date + timedelta(days=2),
            check_out_date=self.system_date + timedelta(days=4),
            total_price=3000,
            status=ReservationStatus.RESERVED,
        )

        back_to_back_res.save()
        self.assertIsNotNone(back_to_back_res.id)


class ReservationDashBoardApiTests(APITestCase):
    client: APIClient

    def setUp(self) -> None:
        self.receptionist = User.objects.create_user(
            username="recep",
            email="rec@hotel.com",
            password="Pass123!",
            role=UserRole.RECEPTION,
        )
        self.guest = Guest.objects.create(
            first_name="API",
            last_name="Test",
            passport_no="P123",
            birth_date=date(1990, 1, 1),
        )
        self.room_type = RoomType.objects.create(name="Std", code="STD", base_price=100)
        self.room = Room.objects.create(room_number="101", room_type=self.room_type, floor=1)
        self.agency, _ = Agency.objects.get_or_create(name="Münferit (Walk-in)")
        self.system_date = HotelSettings.get_current_date()

        Reservation.objects.create(
            guest=self.guest,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=200,
            status=ReservationStatus.RESERVED,
        )
        in_house_res = Reservation.objects.create(
            guest=self.guest,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date + timedelta(days=2),
            check_out_date=self.system_date + timedelta(days=4),
            total_price=200,
            status=ReservationStatus.IN_HOUSE,
        )
        HotelSettings.objects.update_or_create(
            pk=1, defaults={"system_date": self.system_date + timedelta(days=4)}
        )
        in_house_res.check_in_date = self.system_date + timedelta(days=2)
        Reservation.objects.filter(status=ReservationStatus.RESERVED).update(
            check_in_date=self.system_date + timedelta(days=4),
            check_out_date=self.system_date + timedelta(days=6),
        )

    def test_dashboard_endpoints_and_n_plus_one(self) -> None:
        """Dashboard API endpoints must return correct data and stay within a fixed query budget."""
        self.client.force_authenticate(user=self.receptionist)

        with self.assertNumQueries(4):
            raw_arrivals = self.client.get(
                reverse("reservations:reservation-dashboard"), {"tab": "arrivals"}
            )
            res_arrivals: Response = cast(Response, raw_arrivals)
            data_arrivals: dict[str, Any] = cast(dict[str, Any], res_arrivals.data)

            self.assertEqual(res_arrivals.status_code, status.HTTP_200_OK)
            self.assertEqual(len(data_arrivals["results"]), 1)
            self.assertEqual(data_arrivals["results"][0]["status"], "RESERVED")

        with self.assertNumQueries(4):
            raw_departures = self.client.get(
                reverse("reservations:reservation-dashboard"), {"tab": "departures"}
            )
            res_departures: Response = cast(Response, raw_departures)
            data_departures: dict[str, Any] = cast(dict[str, Any], res_departures.data)

            self.assertEqual(res_departures.status_code, status.HTTP_200_OK)
            self.assertEqual(len(data_departures["results"]), 1)
            self.assertEqual(data_departures["results"][0]["status"], "IN_HOUSE")


class ReservationActionApiTests(APITestCase):
    client: APIClient

    def setUp(self) -> None:
        self.receptionist = User.objects.create_user(
            username="recep_action",
            email="rec2@hotel.com",
            password="Pass123!",
            role=UserRole.RECEPTION,
        )
        self.guest = Guest.objects.create(
            first_name="Action",
            last_name="Test",
            passport_no="ACT123",
            birth_date=date(1990, 1, 1),
        )
        self.room_type = RoomType.objects.create(name="Suite", code="SUT", base_price=2000)
        self.room = Room.objects.create(room_number="201", room_type=self.room_type, floor=2)
        self.room_alt = Room.objects.create(room_number="202", room_type=self.room_type, floor=2)
        self.agency, _ = Agency.objects.get_or_create(name="Münferit (Walk-in)")
        self.system_date = HotelSettings.get_current_date()

        self.client.force_authenticate(user=self.receptionist)

    def test_cannot_checkin_floating_reservation(self) -> None:
        """A pool (unblocked) reservation must not be checked in directly."""
        res = Reservation.objects.create(
            guest=self.guest,
            booked_room_type=self.room_type,
            room=None,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=4000,
            status=ReservationStatus.RESERVED,
        )

        checkin_url = reverse("reservations:reservation-check-in", args=[res.pk])
        raw_response = self.client.post(checkin_url)
        response: Response = cast(Response, raw_response)

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("A room block must be assigned before check-in", str(response.data))

    def test_room_assignment_and_unassignment_rules(self) -> None:
        """A block can be removed in RESERVED status; in IN_HOUSE status the room can be changed but not removed."""
        res = Reservation.objects.create(
            guest=self.guest,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=4000,
            status=ReservationStatus.RESERVED,
        )
        detail_url = reverse("reservations:reservation-detail", args=[res.pk])

        raw_unassign = self.client.patch(detail_url, {"room_id": None}, format="json")
        res_unassign: Response = cast(Response, raw_unassign)
        self.assertEqual(res_unassign.status_code, status.HTTP_200_OK)
        res.refresh_from_db()
        self.assertIsNone(res.room)

        self.client.patch(detail_url, {"room_id": self.room.pk}, format="json")
        self.client.post(reverse("reservations:reservation-check-in", args=[res.pk]))

        raw_blocked = self.client.patch(detail_url, {"room_id": None}, format="json")
        res_blocked: Response = cast(Response, raw_blocked)
        self.assertEqual(res_blocked.status_code, status.HTTP_400_BAD_REQUEST)

        raw_move = self.client.patch(detail_url, {"room_id": self.room_alt.pk}, format="json")
        res_move: Response = cast(Response, raw_move)
        self.assertEqual(res_move.status_code, status.HTTP_200_OK)
        res.refresh_from_db()
        self.assertEqual(res.room_id, self.room_alt.pk)

    def test_successful_check_in_and_check_out(self) -> None:
        """Verifies that check-in and check-out update both the reservation and the ROOM status (OC/VD)."""
        res = Reservation.objects.create(
            guest=self.guest,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=4000,
            status=ReservationStatus.RESERVED,
        )

        checkin_url = reverse("reservations:reservation-check-in", args=[res.pk])
        raw_response_in = self.client.post(checkin_url)
        response_in: Response = cast(Response, raw_response_in)
        self.assertEqual(response_in.status_code, status.HTTP_200_OK)
        data_in: dict[str, Any] = cast(dict[str, Any], response_in.data)
        self.assertEqual(data_in["status"], ReservationStatus.IN_HOUSE)

        self.room.refresh_from_db()
        self.assertEqual(self.room.status, RoomStatus.OC)

        HotelSettings.objects.update_or_create(
            pk=1, defaults={"system_date": self.system_date + timedelta(days=2)}
        )

        checkout_url = reverse("reservations:reservation-check-out", args=[res.pk])
        raw_response_out = self.client.post(checkout_url)
        response_out: Response = cast(Response, raw_response_out)
        self.assertEqual(response_out.status_code, status.HTTP_200_OK)
        data_out: dict[str, Any] = cast(dict[str, Any], response_out.data)
        self.assertEqual(data_out["status"], ReservationStatus.CHECKED_OUT)

        self.room.refresh_from_db()
        self.assertEqual(self.room.status, RoomStatus.VD)

    def test_cannot_checkout_reserved_booking(self) -> None:
        res = Reservation.objects.create(
            guest=self.guest,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=4000,
            status=ReservationStatus.RESERVED,
        )

        checkout_url = reverse("reservations:reservation-check-out", args=[res.pk])
        raw_response = self.client.post(checkout_url)
        response: Response = cast(Response, raw_response)
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("IN_HOUSE", str(response.data))

    def test_cancel_reservation(self) -> None:
        """Verifies the cancellation of a pending reservation."""
        res = Reservation.objects.create(
            guest=self.guest,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=4000,
            status=ReservationStatus.RESERVED,
        )

        cancel_url = reverse("reservations:reservation-cancel", args=[res.pk])
        raw_response = self.client.post(cancel_url)
        response: Response = cast(Response, raw_response)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        data_cancel: dict[str, Any] = cast(dict[str, Any], response.data)
        self.assertEqual(data_cancel["status"], ReservationStatus.CANCELLED)


class ReservationGuestApiTests(APITestCase):
    client: APIClient

    def setUp(self) -> None:
        self.receptionist = User.objects.create_user(
            username="recep_guest",
            email="rec_guest@hotel.com",
            password="Pass123!",
            role=UserRole.RECEPTION,
        )
        self.main_guest = Guest.objects.create(
            first_name="Ali",
            last_name="Yücel",
            tc_no=VALID_TCKN_PRIMARY,
            birth_date=date(1988, 8, 8),
        )
        self.room_type = RoomType.objects.create(name="Standard", code="STD", base_price=1000)
        self.room = Room.objects.create(room_number="301", room_type=self.room_type, floor=3)
        self.agency, _ = Agency.objects.get_or_create(name="Münferit (Walk-in)")
        self.system_date = HotelSettings.get_current_date()

        self.client.force_authenticate(user=self.receptionist)

    def _reservation_payload(
        self,
        guest_payload: dict[str, Any],
        day_offset: int = 0,
        accompanying_guests: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        start_date = self.system_date + timedelta(days=day_offset)
        payload: dict[str, Any] = {
            "guest": guest_payload,
            "booked_room_type_id": self.room_type.pk,
            "room_id": None,
            "agency": self.agency.pk,
            "check_in_date": start_date.isoformat(),
            "check_out_date": (start_date + timedelta(days=2)).isoformat(),
            "total_price": "2000.00",
            "status": ReservationStatus.RESERVED,
        }
        if accompanying_guests is not None:
            payload["accompanying_guests"] = accompanying_guests
        return payload

    def test_same_tckn_different_name_returns_409_and_does_not_mutate_guest(self) -> None:
        """Same TCKN + different name -> 409 is returned; the existing Guest record and reservation creation are unchanged."""
        initial_guest_count = Guest.objects.count()
        initial_res_count = Reservation.objects.count()
        create_url = reverse("reservations:reservation-list")

        payload = self._reservation_payload(
            {
                "first_name": "Veli",
                "last_name": "Kaya",
                "tc_no": VALID_TCKN_PRIMARY,
            }
        )
        response = cast(Response, self.client.post(create_url, payload, format="json"))
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(Guest.objects.count(), initial_guest_count)
        self.assertEqual(Reservation.objects.count(), initial_res_count)

        self.main_guest.refresh_from_db()
        self.assertEqual(self.main_guest.first_name, "Ali")
        self.assertEqual(self.main_guest.last_name, "Yücel")

        # Privacy (KVKK): the full TCKN must not appear in the response; it must be returned masked
        existing_guest = cast(dict[str, Any], response.data).get("existing_guest", {})
        self.assertNotIn(VALID_TCKN_PRIMARY, str(response.data))
        if isinstance(existing_guest, dict) and "tc_no" in existing_guest:
            self.assertTrue(str(existing_guest["tc_no"]).startswith("***"))

    def test_same_tckn_same_name_links_existing_guest_without_creating_new(self) -> None:
        """Same TCKN + same name -> linked to the existing Guest record; no new Guest row is created."""
        initial_guest_count = Guest.objects.count()
        create_url = reverse("reservations:reservation-list")

        payload = self._reservation_payload(
            {
                "first_name": "ali",
                "last_name": "YÜCEL",
                "tc_no": VALID_TCKN_PRIMARY,
            },
            day_offset=3,
        )
        response = cast(Response, self.client.post(create_url, payload, format="json"))

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Guest.objects.count(), initial_guest_count)

        created_res = Reservation.objects.get(pk=cast(dict[str, Any], response.data)["id"])
        self.assertEqual(created_res.guest_id, self.main_guest.pk)

    def test_link_by_guest_id_ignores_name_and_does_not_mutate_record(self) -> None:
        """Linking by guest.id -> record is not updated; the different name in the payload is ignored."""
        initial_guest_count = Guest.objects.count()
        create_url = reverse("reservations:reservation-list")

        payload = self._reservation_payload(
            {
                "id": self.main_guest.pk,
                "first_name": "Farklıİsim",
                "last_name": "FarklıSoyisim",
                "tc_no": VALID_TCKN_PRIMARY,
            },
            day_offset=6,
        )
        response = cast(Response, self.client.post(create_url, payload, format="json"))

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Guest.objects.count(), initial_guest_count)

        self.main_guest.refresh_from_db()
        self.assertEqual(self.main_guest.first_name, "Ali")
        self.assertEqual(self.main_guest.last_name, "Yücel")

        created_res = Reservation.objects.get(pk=cast(dict[str, Any], response.data)["id"])
        self.assertEqual(created_res.guest_id, self.main_guest.pk)

    def test_new_guest_with_unique_tckn_is_created_normally(self) -> None:
        """A new guest and reservation with a unique valid TCKN are created normally."""
        initial_guest_count = Guest.objects.count()
        create_url = reverse("reservations:reservation-list")

        payload = self._reservation_payload(
            {
                "first_name": "Ayşe",
                "last_name": "Demir",
                "tc_no": VALID_TCKN_SECONDARY,
            },
            day_offset=9,
        )
        response = cast(Response, self.client.post(create_url, payload, format="json"))

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Guest.objects.count(), initial_guest_count + 1)

        new_guest = Guest.objects.get(tc_no=VALID_TCKN_SECONDARY)
        self.assertEqual(new_guest.first_name, "Ayşe")
        self.assertEqual(new_guest.last_name, "Demir")

    def test_previous_reservations_guest_name_unchanged_after_new_reservation(self) -> None:
        """Regression: after a new reservation is created, the guest name on old reservations does not change."""
        old_reservation = Reservation.objects.create(
            guest=self.main_guest,
            booked_room_type=self.room_type,
            room=self.room,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=2000,
            status=ReservationStatus.RESERVED,
        )

        create_url = reverse("reservations:reservation-list")
        new_payload = self._reservation_payload(
            {
                "first_name": "Ali",
                "last_name": "Yücel",
                "tc_no": VALID_TCKN_PRIMARY,
            },
            day_offset=5,
        )
        response = cast(Response, self.client.post(create_url, new_payload, format="json"))
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

        old_reservation.refresh_from_db()
        self.assertEqual(old_reservation.guest.first_name, "Ali")
        self.assertEqual(old_reservation.guest.last_name, "Yücel")

    def test_invalid_tckn_algorithm_returns_400_not_500(self) -> None:
        """An invalid TCKN checksum must return 400, not fall through to a 500 server error."""
        initial_guest_count = Guest.objects.count()
        create_url = reverse("reservations:reservation-list")

        payload = self._reservation_payload(
            {
                "first_name": "Hatalı",
                "last_name": "TC",
                "tc_no": INVALID_TCKN,
            }
        )
        response = cast(Response, self.client.post(create_url, payload, format="json"))

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertNotEqual(response.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.assertEqual(Guest.objects.count(), initial_guest_count)

    def test_add_accompanying_guest_reserved_and_in_house(self) -> None:
        """Adding an accompanying guest to RESERVED and IN_HOUSE reservations must succeed."""
        for res_status in [ReservationStatus.RESERVED, ReservationStatus.IN_HOUSE]:
            res = Reservation.objects.create(
                guest=self.main_guest,
                booked_room_type=self.room_type,
                room=self.room if res_status == ReservationStatus.IN_HOUSE else None,
                agency=self.agency,
                check_in_date=self.system_date,
                check_out_date=self.system_date + timedelta(days=2),
                total_price=2000,
                status=res_status,
            )
            url = reverse("reservations:reservation-accompanying-guests", args=[res.pk])
            payload = {
                "first_name": f"Guest-{res_status}",
                "last_name": "Test",
                "passport_no": f"PAS-{res_status}",
                "birth_date": "1995-05-05",
            }
            response = cast(Response, self.client.post(url, payload, format="json"))
            self.assertEqual(response.status_code, status.HTTP_201_CREATED)
            res.refresh_from_db()
            self.assertEqual(res.accompanying_guests.count(), 1)

    def test_add_accompanying_guest_to_closed_statuses_fails(self) -> None:
        """Adding an accompanying guest to CHECKED_OUT, CANCELLED, or NO_SHOW must return 400 and leave the list unchanged."""
        for closed_st in [
            ReservationStatus.CHECKED_OUT,
            ReservationStatus.CANCELLED,
            ReservationStatus.NO_SHOW,
        ]:
            res = Reservation.objects.create(
                guest=self.main_guest,
                booked_room_type=self.room_type,
                room=None,
                agency=self.agency,
                check_in_date=self.system_date,
                check_out_date=self.system_date + timedelta(days=2),
                total_price=2000,
                status=closed_st,
            )
            url = reverse("reservations:reservation-accompanying-guests", args=[res.pk])
            payload = {
                "first_name": "Closed",
                "last_name": "Test",
                "passport_no": f"PAS-{closed_st}",
                "birth_date": "1995-05-05",
            }
            response = cast(Response, self.client.post(url, payload, format="json"))
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
            res.refresh_from_db()
            self.assertEqual(res.accompanying_guests.count(), 0)

    def test_add_guest_with_empty_id_creates_new_guest(self) -> None:
        """Adding a guest with no ID number must succeed and create a new Guest row."""
        res = Reservation.objects.create(
            guest=self.main_guest,
            booked_room_type=self.room_type,
            room=None,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=2000,
            status=ReservationStatus.RESERVED,
        )
        initial_count = Guest.objects.count()
        url = reverse("reservations:reservation-accompanying-guests", args=[res.pk])
        payload = {
            "first_name": "EmptyId",
            "last_name": "Guest",
            "birth_date": "1996-06-06",
        }
        response = cast(Response, self.client.post(url, payload, format="json"))
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Guest.objects.count(), initial_count + 1)

    def test_add_existing_guest_by_tc_links_existing_profile(self) -> None:
        """Adding a guest with an existing TC -> no new Guest row is created; the existing profile is linked."""
        existing_guest = Guest.objects.create(
            first_name="Existing",
            last_name="Person",
            tc_no=VALID_TCKN_SECONDARY,
            birth_date=date(1991, 1, 1),
        )
        initial_count = Guest.objects.count()
        res = Reservation.objects.create(
            guest=self.main_guest,
            booked_room_type=self.room_type,
            room=None,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=2000,
            status=ReservationStatus.RESERVED,
        )
        url = reverse("reservations:reservation-accompanying-guests", args=[res.pk])
        payload = {
            "first_name": "Existing",
            "last_name": "Person",
            "tc_no": VALID_TCKN_SECONDARY,
            "birth_date": "1991-01-01",
        }
        response = cast(Response, self.client.post(url, payload, format="json"))
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Guest.objects.count(), initial_count)
        res.refresh_from_db()
        self.assertIn(existing_guest, res.accompanying_guests.all())

    def test_cannot_add_main_guest_as_accompanying_guest(self) -> None:
        """Adding with the main guest's TC -> 400/409; the accompanying guest list is unchanged."""
        res = Reservation.objects.create(
            guest=self.main_guest,
            booked_room_type=self.room_type,
            room=None,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=2000,
            status=ReservationStatus.RESERVED,
        )
        url = reverse("reservations:reservation-accompanying-guests", args=[res.pk])
        payload = {
            "first_name": "Ali",
            "last_name": "Yücel",
            "tc_no": self.main_guest.tc_no,
            "birth_date": "1988-08-08",
        }
        response = cast(Response, self.client.post(url, payload, format="json"))
        self.assertIn(
            response.status_code,
            [status.HTTP_400_BAD_REQUEST, status.HTTP_409_CONFLICT],
        )
        res.refresh_from_db()
        self.assertEqual(res.accompanying_guests.count(), 0)

    def test_cannot_add_duplicate_accompanying_guest(self) -> None:
        """Adding the same guest a second time -> 400/409."""
        res = Reservation.objects.create(
            guest=self.main_guest,
            booked_room_type=self.room_type,
            room=None,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=2000,
            status=ReservationStatus.RESERVED,
        )
        url = reverse("reservations:reservation-accompanying-guests", args=[res.pk])
        payload = {
            "first_name": "Dup",
            "last_name": "Guest",
            "passport_no": "DUP999",
            "birth_date": "1994-04-04",
        }
        res1 = self.client.post(url, payload, format="json")
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED)

        res2 = cast(Response, self.client.post(url, payload, format="json"))
        self.assertIn(
            res2.status_code,
            [status.HTTP_400_BAD_REQUEST, status.HTTP_409_CONFLICT],
        )

    def test_invalid_tckn_returns_400_and_no_new_guest(self) -> None:
        """Invalid TCKN -> 400; no new Guest is created in the database."""
        res = Reservation.objects.create(
            guest=self.main_guest,
            booked_room_type=self.room_type,
            room=None,
            agency=self.agency,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=2000,
            status=ReservationStatus.RESERVED,
        )
        initial_count = Guest.objects.count()
        url = reverse("reservations:reservation-accompanying-guests", args=[res.pk])
        payload = {
            "first_name": "Invalid",
            "last_name": "TCKN",
            "tc_no": INVALID_TCKN,
            "birth_date": "1990-01-01",
        }
        response = cast(Response, self.client.post(url, payload, format="json"))
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(Guest.objects.count(), initial_count)


class ConcurrentGuestCreationTests(TransactionTestCase):
    """Verifies that concurrent requests with the same TCKN produce only one Guest record."""

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username="concurrent_recep",
            email="concurrent@hotel.com",
            password="Pass123!",
            role=UserRole.RECEPTION,
        )
        self.room_type = RoomType.objects.create(name="Concurrent Room", code="CNK", base_price=1200)
        self.agency, _ = Agency.objects.get_or_create(name="Münferit (Walk-in)")
        self.system_date = HotelSettings.get_current_date()

    def _send_create_request(self, offset: int) -> int:
        close_old_connections()
        client = APIClient()
        client.force_authenticate(user=self.user)
        start_date = self.system_date + timedelta(days=offset)
        payload = {
            "guest": {
                "first_name": "Eşzamanlı",
                "last_name": "Misafir",
                "tc_no": VALID_TCKN_THIRD,
            },
            "booked_room_type_id": self.room_type.pk,
            "room_id": None,
            "agency": self.agency.pk,
            "check_in_date": start_date.isoformat(),
            "check_out_date": (start_date + timedelta(days=1)).isoformat(),
            "total_price": "1200.00",
            "status": ReservationStatus.RESERVED,
        }
        response = cast(
            Response,
            client.post(reverse("reservations:reservation-list"), payload, format="json"),
        )
        close_old_connections()
        return response.status_code

    def test_two_concurrent_requests_with_same_tckn_create_single_guest(self) -> None:
        """Two concurrent requests with the same TCKN must leave only one Guest record in the database."""
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [
                executor.submit(self._send_create_request, 1),
                executor.submit(self._send_create_request, 4),
            ]
            statuses = [fut.result() for fut in as_completed(futures)]

        # Check that at least one request succeeded and that no 500 was returned
        self.assertNotIn(status.HTTP_500_INTERNAL_SERVER_ERROR, statuses)
        self.assertIn(status.HTTP_201_CREATED, statuses)
        self.assertEqual(Guest.objects.filter(tc_no=VALID_TCKN_THIRD).count(), 1)


# ==========================================
# AGENCY TESTS
# ==========================================

class AgencyModelTests(TestCase):
    def test_name_is_normalized_on_save(self) -> None:
        """Leading, trailing and consecutive whitespace must be cleaned up before saving."""
        agency = Agency.objects.create(name="  Coral   Travel  ")
        self.assertEqual(agency.name, "Coral Travel")

    def test_duplicate_name_case_insensitive_is_rejected(self) -> None:
        """Two agencies with the same name must not be creatable, even with different letter case."""
        Agency.objects.create(name="Booking.com")
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                Agency.objects.create(name="BOOKING.COM")

    def test_get_default_prefers_active_walk_in(self) -> None:
        """The default agency is the active 'Münferit (Walk-in)' record."""
        Agency.objects.create(name="Expedia")
        walk_in, _ = Agency.objects.get_or_create(name=Agency.WALK_IN_NAME)
        self.assertEqual(Agency.get_default(), walk_in)

    def test_get_default_falls_back_to_first_active_when_walk_in_missing(self) -> None:
        """If Walk-in is missing, the first active agency becomes the default; inactive agencies are never selected."""
        Agency.objects.filter(name__iexact=Agency.WALK_IN_NAME).delete()
        Agency.objects.create(name="Inactive Agency", is_active=False)
        first_active = Agency.objects.create(name="Expedia")
        self.assertEqual(Agency.get_default(), first_active)


class AgencyApiTests(APITestCase):
    client: APIClient

    def setUp(self) -> None:
        self.receptionist = User.objects.create_user(
            username="recep_agency",
            email="rec_agency@hotel.com",
            password="Pass123!",
            role=UserRole.RECEPTION,
        )
        self.client.force_authenticate(user=self.receptionist)
        self.list_url = reverse("reservations:agency-list")

    def test_list_returns_only_active_agencies(self) -> None:
        """GET must return only active agencies."""
        Agency.objects.create(name="Expedia")
        Agency.objects.create(name="Old Agency", is_active=False)

        response = cast(Response, self.client.get(self.list_url))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        names = [item["name"] for item in response.data]
        self.assertIn("Expedia", names)
        self.assertNotIn("Old Agency", names)

    def test_create_agency_returns_201(self) -> None:
        """POST must create a new agency."""
        response = cast(Response, self.client.post(self.list_url, {"name": "Odamax"}, format="json"))
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertTrue(Agency.objects.filter(name="Odamax", is_active=True).exists())

    def test_duplicate_name_ignoring_case_and_spaces_returns_400(self) -> None:
        """The same name (ignoring letter case and whitespace differences) must return 400."""
        Agency.objects.create(name="Booking.com")
        response = cast(
            Response,
            self.client.post(self.list_url, {"name": "  booking.COM "}, format="json"),
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("already registered", str(response.data))
        self.assertEqual(Agency.objects.filter(name__iexact="booking.com").count(), 1)

    def test_too_short_name_returns_400(self) -> None:
        """A single-character agency name must not be accepted."""
        response = cast(Response, self.client.post(self.list_url, {"name": "A"}, format="json"))
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_reservation_without_agency_gets_default(self) -> None:
        """If no agency is given on a reservation, the default agency must be assigned."""
        room_type = RoomType.objects.create(name="Default", code="DEF", base_price=500)
        walk_in, _ = Agency.objects.get_or_create(name=Agency.WALK_IN_NAME)
        guest = Guest.objects.create(first_name="Varsayılan", last_name="Acenta", passport_no="DEFAG1")
        payload = {
            "guest": {"first_name": "Varsayılan", "last_name": "Acenta", "passport_no": "DEFAG1"},
            "booked_room_type_id": room_type.pk,
            "room_id": None,
            "check_in_date": HotelSettings.get_current_date().isoformat(),
            "check_out_date": (HotelSettings.get_current_date() + timedelta(days=1)).isoformat(),
            "total_price": "500.00",
            "status": ReservationStatus.RESERVED,
        }
        response = cast(
            Response,
            self.client.post(reverse("reservations:reservation-list"), payload, format="json"),
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        created = Reservation.objects.get(pk=cast(dict[str, Any], response.data)["id"])
        self.assertEqual(created.agency_id, walk_in.pk)
        self.assertEqual(cast(dict[str, Any], response.data)["agency_display"], walk_in.name)
        self.assertEqual(guest.pk, created.guest_id)


class ReservationAgencyFilterTests(APITestCase):
    client: APIClient

    def setUp(self) -> None:
        self.receptionist = User.objects.create_user(
            username="recep_filter",
            email="rec_filter@hotel.com",
            password="Pass123!",
            role=UserRole.RECEPTION,
        )
        self.room_type = RoomType.objects.create(name="Filter", code="FLT", base_price=900)
        self.booking = Agency.objects.create(name="Booking.com")
        self.expedia = Agency.objects.create(name="Expedia")
        self.system_date = HotelSettings.get_current_date()

        self.guest_a = Guest.objects.create(first_name="Ahmet", last_name="Filtre", passport_no="FLTA1")
        self.guest_b = Guest.objects.create(first_name="Berna", last_name="Filtre", passport_no="FLTB1")

        self.res_booking = Reservation.objects.create(
            guest=self.guest_a,
            booked_room_type=self.room_type,
            room=None,
            agency=self.booking,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=1000,
            status=ReservationStatus.RESERVED,
        )
        self.res_expedia = Reservation.objects.create(
            guest=self.guest_b,
            booked_room_type=self.room_type,
            room=None,
            agency=self.expedia,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=2),
            total_price=2000,
            status=ReservationStatus.RESERVED,
        )
        self.client.force_authenticate(user=self.receptionist)
        self.dashboard_url = reverse("reservations:reservation-dashboard")

    def test_agency_filter_matches_name_case_insensitively(self) -> None:
        """The agency filter must match on the agency name, case-insensitively."""
        response = cast(
            Response,
            self.client.get(self.dashboard_url, {"tab": "arrivals", "agency": "BOOK"}),
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        ids = [row["id"] for row in response.data["results"]]
        self.assertEqual(ids, [self.res_booking.pk])

    def test_dashboard_row_exposes_agency_pk_and_display_name(self) -> None:
        """A dashboard row must carry the agency's PK and its display name."""
        response = cast(Response, self.client.get(self.dashboard_url, {"tab": "arrivals"}))
        row = next(r for r in response.data["results"] if r["id"] == self.res_expedia.pk)
        self.assertEqual(row["agency"], self.expedia.pk)
        self.assertEqual(row["agency_display"], "Expedia")

    def test_ordering_by_agency_name(self) -> None:
        """Sorting by agency must sort by agency name."""
        response = cast(
            Response,
            self.client.get(self.dashboard_url, {"tab": "arrivals", "ordering": "agency"}),
        )
        names = [row["agency_display"] for row in response.data["results"]]
        self.assertEqual(names, sorted(names))

    def test_agency_change_on_closed_reservation_is_blocked(self) -> None:
        """The agency of a closed reservation must not be changeable (clean() check)."""
        closed = Reservation.objects.create(
            guest=self.guest_a,
            booked_room_type=self.room_type,
            room=None,
            agency=self.booking,
            check_in_date=self.system_date,
            check_out_date=self.system_date + timedelta(days=1),
            total_price=500,
            status=ReservationStatus.CANCELLED,
        )
        closed.agency = self.expedia
        with self.assertRaises(ValidationError):
            closed.save()
        closed.refresh_from_db()
        self.assertEqual(closed.agency_id, self.booking.pk)