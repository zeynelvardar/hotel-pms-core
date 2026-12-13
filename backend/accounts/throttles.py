from django.core.cache.backends.base import InvalidCacheBackendError
from rest_framework.request import Request
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView


class LoginRateThrottle(SimpleRateThrottle):
    """Login endpoint'i için cache/Redis tabanlı istek hız sınırı."""

    scope = 'login'

    # Post dışında istekleri eler, IP'i (ident ile) alır, o ip'ye özel cache anahtarı üretir.
    def get_cache_key(self, request: Request, view: APIView) -> str | None:
        if request.method != 'POST':
            return None

        ident = self.get_ident(request)
        if not ident:
            return None

        return self.cache_format % {
            'scope': self.scope,
            'ident': ident,
        }

    def allow_request(self, request: Request, view: APIView) -> bool:
        try:
            return super().allow_request(request, view)
        except (InvalidCacheBackendError, ConnectionError, TimeoutError):
            # Cache/Redis erişim kesintisinde giriş akışını tamamen kilitlememek için fail-open
            return True