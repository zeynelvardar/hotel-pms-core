# Kullanıcı adı ve şifreyi veritabanıyla kontrol eder.
# Views = account iş mantığı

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
    """Kullanıcı adı ve şifre ile JWT token ve kullanıcı profilini döndüren uç."""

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
            # Bu deneme ile cooldown eşiği aşıldıysa kullanıcıya anında cooldown bilgisini dön
            ensure_not_in_cooldown(request, raw_username)
            raise

        if response.status_code == status.HTTP_200_OK:
            clear_failed_logins(request, raw_username)
        elif response.status_code in (status.HTTP_400_BAD_REQUEST, status.HTTP_401_UNAUTHORIZED):
            record_failed_login(request, raw_username)
            ensure_not_in_cooldown(request, raw_username)

        return response


class CurrentUserView(APIView):
    """Mevcut oturum açmış kullanıcının güncel verilerini döndürür."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        serializer = UserSerializer(request.user)
        return Response(serializer.data)