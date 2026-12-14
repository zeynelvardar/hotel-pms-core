from typing import Any, Dict, cast
from rest_framework import serializers
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer
from rest_framework_simplejwt.tokens import Token

from rooms.models import Room, RoomStatus
from .models import User


class CustomTokenObtainPairSerializer(TokenObtainPairSerializer):
    """
    Serializer that injects the user's role and profile information into the JWT access token.
    """

    @classmethod
    def get_token(cls, user: User) -> Token:
        token = super().get_token(user)

        # Custom claims (fields embedded in the JWT payload)
        token["username"] = user.username
        token["email"] = user.email
        token["role"] = user.role
        token["first_name"] = user.first_name
        token["last_name"] = user.last_name
        token["is_staff"] = user.is_staff

        return token

    def validate(self, attrs: Dict[str, Any]) -> Dict[str, Any]:
        data: Dict[str, Any] = cast(Dict[str, Any], super().validate(attrs))

        # Tell Pylance that self.user is a populated User instance
        user = cast(User, self.user)

        # Return user information in the login response body
        data["user"] = {
            "id": user.pk,
            "username": user.username,
            "email": user.email,
            "role": user.role,
            "first_name": user.first_name,
            "last_name": user.last_name,
        }
        return data


class UserSerializer(serializers.ModelSerializer):
    """Serializer that returns user details and profile."""

    class Meta:
        model = User
        fields = [
            "id",
            "username",
            "email",
            "first_name",
            "last_name",
            "role",
            "phone_number",
            "is_active",
        ]
        read_only_fields = ["id", "role"]


