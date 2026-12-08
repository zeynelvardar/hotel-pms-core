from typing import Optional, Dict, Any
from django.db import transaction
from django.db.utils import IntegrityError
from .models import Guest, Gender
from core.exceptions import GuestIdentityConflict

class GuestService:
    
    @staticmethod # gelen tckn-passport bilgisini standardize eder.
    def normalize_identifier(value: Optional[str]) -> Optional[str]:
        if not value:
            return None
        cleaned = value.strip()
        return cleaned.upper() if cleaned else None


    @staticmethod
    def mask_identifier(value: Optional[str]) -> Optional[str]:
        if not value or len(value) <= 3:
            return "***"
        return "***" + value[-3:]

    @staticmethod
    def check_name_match(db_value: str, incoming_value: str) -> bool:
        """Türkçe karakter duyarlı basit ad/soyad eşleşmesi"""
        if not db_value or not incoming_value:
            return True

        def normalize(text: str) -> str:
            return text.strip().lower().replace('İ', 'i').replace('ı', 'i').replace('Ş', 's').replace('ş', 's').replace('Ğ', 'g').replace('ğ', 'g').replace('Ü', 'u').replace('ü', 'u').replace('Ö', 'o').replace('ö', 'o').replace('Ç', 'c').replace('ç', 'c')

        return normalize(db_value) == normalize(incoming_value)


    @classmethod
    @transaction.atomic
    def resolve_guest(cls, guest_data: Dict[str, Any]) -> Guest:
        """
        Misafiri çözer: 
        - id varsa ve eşleşiyorsa döndürür.
        - TCKN / Pasaport varsa bulur, isim uyuşmazlığında 409 (GuestIdentityConflict) patlatır.
        - Yoksa race-condition korumalı yeni kayıt açar.
        """
        if not guest_data:
            raise ValueError("Misafir verisi boş olamaz.")

        guest_id = guest_data.get("id")
        tc_no = cls.normalize_identifier(guest_data.get("tc_no"))
        passport_no = cls.normalize_identifier(guest_data.get("passport_no"))

        incoming_first_name = guest_data.get("first_name")
        incoming_last_name = guest_data.get("last_name")

        existing_guest = None

        # 1. Eğer payload'da ID varsa, önce ID ile arayalım (K3)
        if guest_id:
            existing_guest = Guest.objects.filter(id=guest_id).first()
            if existing_guest:
                # ID ile bulunan kayıt, gelen TCKN ve Pasaport ile uyuşuyorsa direkt döndür
                if (tc_no and existing_guest.tc_no == tc_no) or (passport_no and existing_guest.passport_no == passport_no):
                    return existing_guest
                # Eğer kimlikler uyuşmuyorsa ID geçersiz sayılır veya hata dönebilir, devam edip kimlikten arayacağız.
        
        # 2. TCKN veya Pasaport ile veritabanında arama yapalım (Race Condition için select_for_update)
        if tc_no:
            existing_guest = Guest.objects.select_for_update().filter(tc_no=tc_no).first()
        elif passport_no:
            existing_guest = Guest.objects.select_for_update().filter(passport_no=passport_no).first()


        # 3. Eşleşen bir kayıt bulunuyorsa
        if existing_guest:
            # Ad veya soyad uyuşmazlığı kontrolü
            name_matches = (
                cls.check_name_match(existing_guest.first_name, incoming_first_name) and
                cls.check_name_match(existing_guest.last_name, incoming_last_name)
            )

            if not name_matches:
                # İsimler farklı -> Kör güncelleme YAPMIYORUZ, 409 Conflict patlatıyoruz!
                masked_tc = cls.mask_identifier(existing_guest.tc_no or existing_guest.passport_no)
                raise GuestIdentityConflict(
                    detail="Bu kimlik numarası başka bir misafire ait.",
                    existing_guest={
                        "id": existing_guest.id,
                        "first_name": existing_guest.first_name,
                        "last_name": existing_guest.last_name,
                        "tc_no": masked_tc
                    }
                )

            # İsimler aynı -> Mevcut kayda hiçbir alan yazmadan kaydı olduğu gibi döndür!
            return existing_guest

        # 4. Kayıt bulunamadıysa yeni oluştur (Race condition'a karşı IntegrityError yakalama)
        try:
            with transaction.atomic():
                clean_data = {
                    "first_name": incoming_first_name,
                    "last_name": incoming_last_name,
                    "tc_no": tc_no,
                    "passport_no": passport_no,
                    "birth_date": guest_data.get("birth_date"),
                    "gender": guest_data.get("gender") or Gender.UNSPECIFIED,
                    "email": guest_data.get("email"),
                    "phone": guest_data.get("phone"),
                }

                return Guest.objects.create(**clean_data)

        except IntegrityError:
            # Race condition: Başka bir istek aynı kimlikle
            # eşzamanlı olarak kayıt oluşturmuş olabilir.

            if tc_no:
                existing_guest = Guest.objects.filter(tc_no=tc_no).first()
                if existing_guest:
                    return existing_guest

            if passport_no:
                existing_guest = Guest.objects.filter(
                    passport_no=passport_no
                ).first()
                if existing_guest:
                    return existing_guest
            # TCKN veya pasaport eşleşmesi yoksa
            # orijinal IntegrityError hatasını yeniden fırlat
            raise