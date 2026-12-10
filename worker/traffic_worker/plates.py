import os
import re


# Ordinary formats for private cars and motorcycles in Resolution No. 050.
VENEZUELAN_PLATE_FORMATS = {
    'CAR': r'[A-Z]{2}[0-9]{3}[A-Z]{2}',
    'MOTORCYCLE': r'[A-Z]{2}[0-9][A-Z][0-9]{2}[A-Z]',
}


def matches_plate_format(text, vehicle_type):
    pattern = os.getenv('PLATE_REGEX')
    if not pattern:
        if os.getenv('PLATE_COUNTRY', '').upper() == 'VE':
            pattern = VENEZUELAN_PLATE_FORMATS.get(vehicle_type)
        else:
            pattern = r'[A-Z0-9]{5,10}'
    return pattern is not None and re.fullmatch(pattern, text) is not None
