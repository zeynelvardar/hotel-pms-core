# Validates the username and password against the database.
# Views = account business logic

from typing import Any

from rest_framework import status
from rest_framework.exceptions import AuthenticationFailed, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.views import TokenObtainPairView

from .login_security import (
    clear_failed_logins,
    ensure_not_in_cooldown,
    record_failed_login,
)
from .serializers import CustomTokenObtainPairSerializer, UserSerializer
from .throttles import LoginRateThrottle


class CustomTokenObtainPairView(TokenObtainPairView):
    """Endpoint that returns a JWT token and the user profile for a username and password."""

    permission_classes = [AllowAny]
    serializer_class = CustomTokenObtainPairSerializer
    throttle_classes = [LoginRateThrottle]

    def post(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        raw_username = request.data.get("username") if isinstance(request.data, dict) else None
        ensure_not_in_cooldown(request, raw_username)

        try:
            response = super().post(request, *args, **kwargs)
        except (AuthenticationFailed, ValidationError):
            record_failed_login(request, raw_username)
            # If this attempt crossed the cooldown threshold, return the cooldown info to the user immediately
            ensure_not_in_cooldown(request, raw_username)
            raise

        if response.status_code == status.HTTP_200_OK:
            clear_failed_logins(request, raw_username)
        elif response.status_code in (status.HTTP_400_BAD_REQUEST, status.HTTP_401_UNAUTHORIZED):
            record_failed_login(request, raw_username)
            ensure_not_in_cooldown(request, raw_username)

        return response


class CurrentUserView(APIView):
    """Returns the current logged-in user's up-to-date data."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        serializer = UserSerializer(request.user)
        return Response(serializer.data)