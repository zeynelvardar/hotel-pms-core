import hashlib
import os
import time
from typing import Optional

from django.core.cache import cache
from django.core.cache.backends.base import InvalidCacheBackendError
from rest_framework.exceptions import Throttled
from rest_framework.request import Request

CACHE_EXCEPTIONS = (InvalidCacheBackendError, ConnectionError, TimeoutError, OSError)

MAX_FAILED_ATTEMPTS = int(os.getenv("LOGIN_MAX_FAILED_ATTEMPTS", "5"))
FAILED_WINDOW_SECONDS = int(os.getenv("LOGIN_FAILED_WINDOW_SECONDS", "900"))  # 15 min
LOGIN_COOLDOWN_SECONDS = int(os.getenv("LOGIN_COOLDOWN_SECONDS", "900"))  # 15 min


def normalize_login_identifier(raw_username: Optional[str]) -> str:
    """Normalizes a username by removing surrounding whitespace and letter case differences."""
    if not isinstance(raw_username, str):
        return ""
    return raw_username.strip().lower()


def get_client_ip(request: Request) -> str:
    """Safely returns the client IP address."""
    remote_addr = request.META.get("REMOTE_ADDR")
    if isinstance(remote_addr, str) and remote_addr.strip():
        return remote_addr.strip()
    return "unknown"


def _build_pair_digest(client_ip: str, normalized_username: str) -> str:
    """Produces a fixed digest to avoid special character/whitespace issues in cache keys."""
    payload = f"{client_ip}:{normalized_username}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _cooldown_key(client_ip: str, normalized_username: str) -> str:
    return f"auth:cooldown:{_build_pair_digest(client_ip, normalized_username)}"


def _fail_count_key(client_ip: str, normalized_username: str) -> str:
    return f"auth:fail_count:{_build_pair_digest(client_ip, normalized_username)}"


def ensure_not_in_cooldown(request: Request, raw_username: Optional[str]) -> None:
    """
    Raises 429 Throttled if an active cooldown exists for the target IP + user.
    Fails open on cache access errors.
    """
    username = normalize_login_identifier(raw_username)
    if not username:
        return

    client_ip = get_client_ip(request)
    key = _cooldown_key(client_ip, username)

    try:
        expires_at = cache.get(key)
    except CACHE_EXCEPTIONS:
        return

    if expires_at is None:
        return

    try:
        remaining = int(float(expires_at) - time.time())
    except (TypeError, ValueError):
        remaining = LOGIN_COOLDOWN_SECONDS

    if remaining <= 0:
        try:
            cache.delete(key)
        except CACHE_EXCEPTIONS:
            pass
        return

    minutes = max(1, (remaining + 59) // 60)
    raise Throttled(
        wait=remaining,
        detail=f"Too many failed login attempts. Please try again in {minutes} minute(s).",
    )


def record_failed_login(request: Request, raw_username: Optional[str]) -> None:
    """
    Records a failed login attempt; starts a cooldown if the threshold is exceeded.
    Fails open on cache access errors.
    """
    username = normalize_login_identifier(raw_username)
    if not username:
        return

    client_ip = get_client_ip(request)
    count_key = _fail_count_key(client_ip, username)
    cd_key = _cooldown_key(client_ip, username)

    try:
        current = cache.get(count_key)
        if current is None:
            next_count = 1
            cache.set(count_key, next_count, timeout=FAILED_WINDOW_SECONDS)
        else:
            next_count = int(current) + 1
            cache.set(count_key, next_count, timeout=FAILED_WINDOW_SECONDS)

        if next_count >= MAX_FAILED_ATTEMPTS:
            expires_at = time.time() + LOGIN_COOLDOWN_SECONDS
            cache.set(cd_key, expires_at, timeout=LOGIN_COOLDOWN_SECONDS)
            cache.delete(count_key)
    except CACHE_EXCEPTIONS:
        return


def clear_failed_logins(request: Request, raw_username: Optional[str]) -> None:
    """Clears the failed attempt counter and any active cooldown after a successful login."""
    username = normalize_login_identifier(raw_username)
    if not username:
        return

    client_ip = get_client_ip(request)
    try:
        cache.delete_many([
            _fail_count_key(client_ip, username),
            _cooldown_key(client_ip, username),
        ])
    except CACHE_EXCEPTIONS:
        return