from datetime import date
from django.utils import timezone
from django.core.exceptions import ValidationError

def validate_tckn(value: str) -> None:
    """Real Mod10 and Mod11 cryptographic check algorithm for the Turkish national ID (TCKN)."""
    if not value or len(value) != 11 or not value.isdigit():
        raise ValidationError("The national ID number must consist of 11 digits.")

    if value[0] == '0':
        raise ValidationError("The national ID number cannot start with 0.")

    digits = [int(d) for d in value]

    # Rule 1: 7 times the sum of digits 1, 3, 5, 7, 9, minus the sum of digits 2, 4, 6, 8, modulo 10, must equal digit 10.
    sum_odd = sum(digits[0:9:2])
    sum_even = sum(digits[1:8:2])
    digit_10 = ((sum_odd * 7) - sum_even) % 10
    
    if digits[9] != digit_10:
        raise ValidationError("Invalid national ID number (cryptographic check failed).")

    # Rule 2: The 11th digit must equal the sum of the first 10 digits modulo 10.
    digit_11 = sum(digits[:10]) % 10
    if digits[10] != digit_11:
        raise ValidationError("Invalid national ID number (check digit failed).")

def validate_past_date(value: date) -> None:
    """Ensures the date is not in the future."""
    if value > timezone.localdate():
        raise ValidationError("Date of birth or past transactions cannot be in the future.")