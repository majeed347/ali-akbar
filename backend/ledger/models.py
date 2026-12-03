import time
import random
import string
from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin
from django.db import models
from django.utils import timezone


CONTROLLABLE_TAB_IDS = [
    'overview',
    'history_tree',
    'parties',
    'saraf',
    'myacc',
    'commission',
    'cash',
    'supplier',
    'transport',
    'clearing',
    'company',
    'waste',
    'expenses',
    'employees',
]

BASE_TAB_IDS = [
    'parties',
    'saraf',
    'myacc',
    'commission',
    'cash',
    'supplier',
    'transport',
    'clearing',
    'company',
    'waste',
    'expenses',
    'employees',
]


def generate_uid(prefix: str = '') -> str:
    chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    ts = int(time.time() * 1000)
    base36 = ''
    while ts:
        ts, rem = divmod(ts, 36)
        base36 = chars[rem] + base36
    rand = ''.join(random.choices(string.ascii_uppercase + string.digits, k=4))
    return f'{prefix}{base36}{rand}'


def default_user_permissions(preset: str = 'view') -> dict:
    return {tab_id: preset for tab_id in CONTROLLABLE_TAB_IDS}


def default_admin_permissions() -> dict:
    perms = {tab_id: 'edit' for tab_id in CONTROLLABLE_TAB_IDS}
    perms['manage_users'] = 'edit'
    return perms


class AppUserManager(BaseUserManager):
    def create_user(self, phone: str, name: str, password: str = None, role: str = 'user', **extra_fields):
        if not phone:
            raise ValueError('Phone number is required')
        if not name:
            raise ValueError('Name is required')
        normalized_phone = phone.strip()
        if not extra_fields.get('id'):
            extra_fields['id'] = 'ADMIN_ROOT' if role == 'admin' else generate_uid('USR_')
        if 'permissions' not in extra_fields or not extra_fields['permissions']:
            extra_fields['permissions'] = (
                default_admin_permissions() if role == 'admin' else default_user_permissions('view')
            )
        user = self.model(
            phone=normalized_phone,
            name=name.strip(),
            role=role,
            **extra_fields,
        )
        if password:
            user.set_password(password)
        else:
            user.set_unusable_password()
        user.save(using=self._db)
        return user

    def create_superuser(self, phone: str, name: str = 'System Admin', password: str = None, **extra_fields):
        extra_fields.setdefault('is_staff', True)
        extra_fields.setdefault('is_superuser', True)
        extra_fields.setdefault('active', True)
        return self.create_user(phone=phone, name=name, password=password, role='admin', **extra_fields)


class AppUser(AbstractBaseUser, PermissionsMixin):
    ROLE_ADMIN = 'admin'
    ROLE_USER = 'user'
    ROLE_CHOICES = [
        (ROLE_ADMIN, 'Admin'),
        (ROLE_USER, 'User'),
    ]

    id = models.CharField(primary_key=True, max_length=64)
    name = models.CharField(max_length=150)
    phone = models.CharField(max_length=64, unique=True, db_index=True)
    role = models.CharField(max_length=16, choices=ROLE_CHOICES, default=ROLE_USER)
    active = models.BooleanField(default=True)
    permissions = models.JSONField(default=dict)
    is_staff = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    objects = AppUserManager()

    USERNAME_FIELD = 'phone'
    REQUIRED_FIELDS = ['name']

    class Meta:
        db_table = 'ledger_users'
        ordering = ['created_at']

    def save(self, *args, **kwargs):
        self.is_active = self.active
        if self.role == self.ROLE_ADMIN:
            self.is_staff = True
            self.permissions = default_admin_permissions()
        super().save(*args, **kwargs)


class LedgerAccount(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    tab_id = models.CharField(max_length=32, db_index=True)
    name = models.CharField(max_length=200)
    opening = models.DecimalField(max_digits=18, decimal_places=4, default=0)

    # Employee-specific fields (tab_id == 'employees')
    active = models.BooleanField(default=True)
    monthly_salary = models.DecimalField(max_digits=18, decimal_places=4, default=0)
    start_date = models.CharField(max_length=16, blank=True, default='')
    pay_day = models.PositiveSmallIntegerField(null=True, blank=True)
    duration_unit = models.CharField(max_length=16, default='month')
    duration_value = models.PositiveIntegerField(default=1)
    next_due_date = models.CharField(max_length=16, blank=True, default='')
    cycles_completed = models.PositiveIntegerField(default=0)
    last_accrued_date = models.CharField(max_length=16, blank=True, default='')
    deactivated_date = models.CharField(max_length=16, blank=True, default='')
    reactivated_date = models.CharField(max_length=16, blank=True, default='')

    created_by = models.ForeignKey(AppUser, null=True, blank=True, on_delete=models.SET_NULL, related_name='created_accounts')
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = 'ledger_accounts'
        ordering = ['created_at', 'id']
        indexes = [
            models.Index(fields=['tab_id', 'deleted_at']),
        ]


class LedgerTransaction(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    date = models.CharField(max_length=16, db_index=True)
    time = models.CharField(max_length=32, blank=True, default='')
    timestamp = models.CharField(max_length=64, db_index=True)
    seq_order = models.BigIntegerField(default=0, db_index=True)

    from_tab_id = models.CharField(max_length=32, db_index=True)
    from_account_id = models.CharField(max_length=64, db_index=True)
    to_tab_id = models.CharField(max_length=32, db_index=True)
    to_account_id = models.CharField(max_length=64, db_index=True)
    from_name = models.CharField(max_length=200)
    to_name = models.CharField(max_length=200)

    original_amount = models.DecimalField(max_digits=18, decimal_places=4, default=0)
    commission_percent = models.DecimalField(max_digits=7, decimal_places=4, default=0)
    commission_amount = models.DecimalField(max_digits=18, decimal_places=4, default=0)
    my_money = models.DecimalField(max_digits=18, decimal_places=4, default=0)
    deducted_amount = models.DecimalField(max_digits=18, decimal_places=4, default=0)
    receiver_credited = models.DecimalField(max_digits=18, decimal_places=4, default=0)
    amount = models.DecimalField(max_digits=18, decimal_places=4, default=0)

    sender_before = models.DecimalField(max_digits=18, decimal_places=4, default=0)
    sender_after = models.DecimalField(max_digits=18, decimal_places=4, default=0)
    receiver_before = models.DecimalField(max_digits=18, decimal_places=4, default=0)
    receiver_after = models.DecimalField(max_digits=18, decimal_places=4, default=0)

    # Encrypted at rest via encryption.py
    encrypted_note = models.TextField(blank=True, default='')
    encrypted_details = models.TextField(blank=True, default='')
    tx_type = models.CharField(max_length=64, default='Transfer')

    created_by = models.ForeignKey(AppUser, null=True, blank=True, on_delete=models.SET_NULL, related_name='created_transactions')
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = 'ledger_transactions'
        ordering = ['seq_order', 'timestamp', 'created_at', 'id']
        indexes = [
            models.Index(fields=['from_tab_id', 'from_account_id']),
            models.Index(fields=['to_tab_id', 'to_account_id']),
            models.Index(fields=['deleted_at']),
        ]


class BrandSettings(models.Model):
    id = models.PositiveSmallIntegerField(primary_key=True, default=1)
    encrypted_logo_base64 = models.TextField(blank=True, default='')
    logo_size = models.PositiveSmallIntegerField(default=36)
    sim_date = models.CharField(max_length=16, blank=True, default='')
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'ledger_brand_settings'


class SyncLog(models.Model):
    client_op_id = models.CharField(primary_key=True, max_length=128)
    user = models.ForeignKey(AppUser, null=True, on_delete=models.SET_NULL)
    entity_type = models.CharField(max_length=32)
    entity_id = models.CharField(max_length=64)
    action = models.CharField(max_length=32)
    processed_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = 'ledger_sync_logs'
