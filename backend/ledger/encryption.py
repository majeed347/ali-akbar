import base64
import hashlib
import os
from cryptography.fernet import Fernet, InvalidToken
from django.conf import settings


def _get_fernet() -> Fernet:
    """
    Uses FIELD_ENCRYPTION_KEY from environment when configured.
    If absent in local dev, derives a deterministic Fernet key from SECRET_KEY
    via SHA-256 so local dev works cleanly without crashing.
    """
    raw_key = os.environ.get('FIELD_ENCRYPTION_KEY', '').strip()
    if raw_key:
        return Fernet(raw_key.encode('utf-8'))
    digest = hashlib.sha256(settings.SECRET_KEY.encode('utf-8')).digest()
    derived_key = base64.urlsafe_b64encode(digest)
    return Fernet(derived_key)


def encrypt_value(plaintext: str) -> str:
    if not plaintext:
        return ''
    token = _get_fernet().encrypt(plaintext.encode('utf-8'))
    return f'enc::{token.decode("utf-8")}'


def decrypt_value(stored: str) -> str:
    if not stored:
        return ''
    if not stored.startswith('enc::'):
        return stored
    token = stored[5:].encode('utf-8')
    try:
        return _get_fernet().decrypt(token).decode('utf-8')
    except (InvalidToken, ValueError):
        return ''
