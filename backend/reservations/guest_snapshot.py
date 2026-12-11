"""
Rezervasyona özel misafir verisi (snapshot) için saf yardımcı fonksiyonlar.

Neden ayrı modül?
- Snapshot alan listesi, oluşturma ve birleştirme kuralları tek yerde (DRY) tutulur.
- Servis ve serializer katmanları aynı kuralları kullanır; DB'ye dokunmayan saf fonksiyonlar
  olduğu için kolay test edilir.

Kurallar:
- Kimlik alanları (tc_no, passport_no) snapshot'ta bulunur ama doğrudan düzenlenmez;
  kimlik değişimi farklı bir Guest profili çözülerek yapılır (GuestService.resolve_guest).
- Oluşturma sırasında formdan gelen boş değerler (None, "", varsayılan cinsiyet 'U')
  "girilmedi" sayılır ve profil değeriyle doldurulur.
- Açık düzenleme sırasında gönderilen anahtarlar (null dahil) snapshot'a yazılır; böylece
  kullanıcı e-posta veya telefonu bilinçli olarak temizleyebilir.
"""

from datetime import date, datetime
from typing import Any, Mapping, Optional

from guests.models import Gender

SNAPSHOT_FIELDS: tuple[str, ...] = (
    "first_name",
    "last_name",
    "tc_no",
    "passport_no",
    "birth_date",
    "gender",
    "email",
    "phone",
)
IDENTITY_FIELDS: tuple[str, ...] = ("tc_no", "passport_no")
EDITABLE_FIELDS: tuple[str, ...] = ("first_name", "last_name", "birth_date", "gender", "email", "phone")
REQUIRED_TEXT_FIELDS: tuple[str, ...] = ("first_name", "last_name")


def _to_json_value(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    return value


def _clean_value(key: str, value: Any) -> Any:
    """Profil kurallarıyla (Guest.clean) uyumlu temizlik."""
    value = _to_json_value(value)
    if isinstance(value, str):
        value = value.strip()
        if key == "email":
            value = value.lower()
        if value == "" and key not in REQUIRED_TEXT_FIELDS:
            return None
    return value


def snapshot_from_guest(guest: Any) -> dict[str, Any]:
    """Guest profilinden tam snapshot üretir."""
    return {key: _to_json_value(getattr(guest, key, None)) for key in SNAPSHOT_FIELDS}


def build_snapshot(
    guest: Any,
    data: Optional[Mapping[str, Any]] = None,
    base: Optional[Mapping[str, Any]] = None,
) -> dict[str, Any]:
    """
    Oluşturma / yeniden bağlama için snapshot üretir.
    Başlangıç değeri: base (varsa) yoksa profil. Üzerine yalnızca DOLU gelen değerler yazılır.
    Kimlik alanları her zaman çözümlenen profilden gelir.
    """
    snapshot = dict(base) if base else snapshot_from_guest(guest)
    for key in IDENTITY_FIELDS:
        snapshot[key] = _to_json_value(getattr(guest, key, None))

    for key in EDITABLE_FIELDS:
        value = (data or {}).get(key)
        if value is None or value == "":
            continue
        if key == "gender" and value == Gender.UNSPECIFIED:
            continue
        snapshot[key] = _clean_value(key, value)
    return snapshot


def apply_edit(current: Mapping[str, Any], data: Mapping[str, Any]) -> dict[str, Any]:
    """
    Açık kullanıcı düzenlemesi: data içinde bulunan düzenlenebilir anahtarlar (null dahil)
    snapshot'a yazılır. Ad/soyad boş olamaz; cinsiyet null ise 'U' olur.
    """
    snapshot = dict(current)
    for key in EDITABLE_FIELDS:
        if key not in data:
            continue
        value = _clean_value(key, data[key])
        if key in REQUIRED_TEXT_FIELDS and not value:
            continue
        if key == "gender" and not value:
            value = Gender.UNSPECIFIED
        snapshot[key] = value
    return snapshot


def merged_view(guest: Any, snapshot: Optional[Mapping[str, Any]]) -> dict[str, Any]:
    """
    Okuma tarafı: rezervasyonda gösterilecek misafir verisi.
    Snapshot'taki anahtarlar profilin önüne geçer; snapshot boş/eksikse profil değeri görünür.
    'id' her zaman ortak profil kaydının id'sidir (repeat guest bağlantısı için).
    """
    view = snapshot_from_guest(guest)
    for key in SNAPSHOT_FIELDS:
        if snapshot and key in snapshot:
            view[key] = snapshot[key]
    view["id"] = guest.id
    return view
