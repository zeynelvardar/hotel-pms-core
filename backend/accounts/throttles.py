from django.core.cache.backends.base import InvalidCacheBackendError
from rest_framework.request import Request
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView


class LoginRateThrottle(SimpleRateThrottle):
    """Cache/Redis-based request rate limit for the login endpoint."""

    scope = 'login'

    # Filters out non-POST requests, takes the client IP (via ident), and builds a cache key specific to that IP.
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
            # Fail open on cache/Redis outages so the login flow is not fully blocked
            return True