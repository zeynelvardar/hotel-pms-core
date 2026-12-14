from rest_framework.permissions import BasePermission
from rest_framework.request import Request
from rest_framework.views import APIView


class IsHotelAdmin(BasePermission):
    """Only users with the Admin role or superuser status can access."""

    def has_permission(self, request: Request, view: APIView) -> bool:
        return bool(
            request.user
            and request.user.is_authenticated
            and getattr(request.user, "is_hotel_admin", False)
        )


class IsReceptionOrAdmin(BasePermission):
    """Users with the Receptionist or Admin role can access."""

    def has_permission(self, request: Request, view: APIView) -> bool:
        return bool(
            request.user
            and request.user.is_authenticated
            and (
                getattr(request.user, "is_receptionist", False)
                or getattr(request.user, "is_hotel_admin", False)
            )
        )


class IsHouseKeepingOrAdmin(BasePermission):
    """Users with the Housekeeping or Admin role can access."""

    def has_permission(self, request: Request, view: APIView) -> bool:
        return bool(
            request.user
            and request.user.is_authenticated
            and (
                getattr(request.user, "is_housekeeper", False)
                or getattr(request.user, "is_hotel_admin", False)
            )
        )


class IsHotelStaffUser(BasePermission):
    """
    All active hotel staff (Admin, Reception, Housekeeping) can access.
    Used for read-only operations on room statuses, types and lists,
    and for shared operational status updates.
    """

    def has_permission(self, request: Request, view: APIView) -> bool:
        if not (request.user and request.user.is_authenticated):
            return False

        is_admin = getattr(request.user, "is_hotel_admin", False)
        is_rec = getattr(request.user, "is_receptionist", False)
        is_hk = getattr(request.user, "is_housekeeper", False)

        return bool(is_admin or is_rec or is_hk)