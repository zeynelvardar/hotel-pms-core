from typing import Any, Optional
from rest_framework.views import exception_handler
from rest_framework.response import Response
from rest_framework import status
from rest_framework.exceptions import APIException
from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework.exceptions import ValidationError as DRFValidationError
from rest_framework.serializers import as_serializer_error

def custom_exception_handler(exc: Exception, context: dict[str, Any]) -> Optional[Response]:
    """Tüm API hatalarını standart kurumsal JSON formatınna dönüştürür."""

    if isinstance(exc, DjangoValidationError):
        exc = DRFValidationError(detail=as_serializer_error(exc))

    response = exception_handler(exc, context) #drf yerleşik fonksiyonu: hata yanıtını yaklar oluşturur.

    if response is not None:
        customized_data = {
            "success": False,
            "status_code": response.status_code,
            "errors": response.data,
            "message": "Bir işlem hatası oluştu."
        }

        if response.status_code == status.HTTP_400_BAD_REQUEST:
            customized_data["message"] = "Gönderilen verilerde doğrulama hatası var."
        elif response.status_code == status.HTTP_401_UNAUTHORIZED:
            customized_data["message"] = "Oturum süreniz dolmuş veya yetkiniz yok."
        elif response.status_code == status.HTTP_403_FORBIDDEN:
            customized_data["message"] = "Bu işlemi gerçekleştirmek için yetkiniz bulunmuyor."
        elif response.status_code == status.HTTP_404_NOT_FOUND:
            customized_data["message"] = "İstenen kayıt bulunamadı."
        elif response.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR:
            customized_data["message"] = "Sunucu tarafında beklenmeyen bir hata oluştu."

        response.data = customized_data

    return response


class GuestIdentityConflict(APIException):
    status_code = status.HTTP_409_CONFLICT
    default_detail = "Bu kimlik bilgisine sahip bir misafir zaten mevcut"
    default_code = "guest_identity_conflict"

    def __init__(self, detail=None, code=None, existing_guest=None):
        if detail is None:
            detail = self.default_detail
        if code is None:
            code = self.default_code

        resolved_existing_guest = existing_guest
        if resolved_existing_guest is None and isinstance(detail, dict):
            resolved_existing_guest = detail.get("existing_guest")

        # _resolve_accompanying_guests yeniden fırlatılırken exc.existing_guest okur
        self.existing_guest = resolved_existing_guest

        if isinstance(detail, (dict, list)):
            formatted_detail = detail
        else:
            formatted_detail = {
                "detail": detail,
                "code": code,
                "existing_guest": resolved_existing_guest,
            }

        super().__init__(detail=formatted_detail, code=code)