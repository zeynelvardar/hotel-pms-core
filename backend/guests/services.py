from typing import Optional
from .models import Guest, Gender

class GuestService:

    @staticmethod
    def get_or_update_guests(self, guest_data: dict, is_main_guest: bool = False) -> Optional[Guest]:
        """
        Mükerrer misafir yaratmamak için TCKN veya Pasaporta göre arar,
        varsa günceller, yoksa yeni profil oluşturur (Upsert Mantığı).
        """
        if not guest_data:
            return None

        tc_no = guest_data.get("tc_no")
        passport_no = guest_data.get("passport_no")

        guest_data.pop("id", None)
        guest_data["is_main_guest"] = is_main_guest

        guest_instance = None
        if tc_no:
            guest_instance = Guest.objects.filter(tc_no=tc_no).first()
        elif passport_no:
            guest_instance = Guest.objects.filter(passport_no=passport_no.strip().upper()).first()

        if guest_instance:
            for attr, value in guest_data.items():
                if value in (None, "", Gender.UNSPECIFIED):
                    continue
                setattr(guest_instance, attr, value)
            guest_instance.save()
            return guest_instance

        return Guest.objects.create(**guest_data)