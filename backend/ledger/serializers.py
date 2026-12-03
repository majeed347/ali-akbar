import json
from rest_framework import serializers
from .encryption import decrypt_value, encrypt_value
from .models import (
    AppUser,
    BrandSettings,
    CONTROLLABLE_TAB_IDS,
    LedgerAccount,
    LedgerTransaction,
    default_user_permissions,
)


class AppUserSerializer(serializers.ModelSerializer):
    """Never exposes password or password hash in API responses."""

    class Meta:
        model = AppUser
        fields = ['id', 'name', 'phone', 'role', 'active', 'permissions', 'created_at', 'updated_at']
        read_only_fields = ['id', 'created_at', 'updated_at']


class CreateUpdateUserSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=150)
    phone = serializers.CharField(max_length=64)
    password = serializers.CharField(max_length=128, required=False, allow_blank=True, write_only=True)
    active = serializers.BooleanField(default=True, required=False)
    permissions = serializers.DictField(child=serializers.ChoiceField(choices=['hide', 'view', 'edit']), required=False)

    def validate_permissions(self, value):
        cleaned = default_user_permissions('view')
        for tab_id in CONTROLLABLE_TAB_IDS:
            if tab_id in value and value[tab_id] in ('hide', 'view', 'edit'):
                cleaned[tab_id] = value[tab_id]
        return cleaned


class LedgerAccountSerializer(serializers.ModelSerializer):
    opening = serializers.FloatField(default=0)
    monthlySalary = serializers.FloatField(source='monthly_salary', default=0)
    startDate = serializers.CharField(source='start_date', required=False, allow_blank=True)
    payDay = serializers.IntegerField(source='pay_day', required=False, allow_null=True)
    durationUnit = serializers.CharField(source='duration_unit', required=False, default='month')
    durationValue = serializers.IntegerField(source='duration_value', required=False, default=1)
    nextDueDate = serializers.CharField(source='next_due_date', required=False, allow_blank=True)
    cyclesCompleted = serializers.IntegerField(source='cycles_completed', required=False, default=0)
    lastAccruedDate = serializers.CharField(source='last_accrued_date', required=False, allow_blank=True)
    deactivatedDate = serializers.CharField(source='deactivated_date', required=False, allow_blank=True)
    reactivatedDate = serializers.CharField(source='reactivated_date', required=False, allow_blank=True)

    class Meta:
        model = LedgerAccount
        fields = [
            'id',
            'tab_id',
            'name',
            'opening',
            'active',
            'monthlySalary',
            'startDate',
            'payDay',
            'durationUnit',
            'durationValue',
            'nextDueDate',
            'cyclesCompleted',
            'lastAccruedDate',
            'deactivatedDate',
            'reactivatedDate',
            'updated_at',
            'deleted_at',
        ]
        read_only_fields = ['updated_at', 'deleted_at']


class LedgerTransactionSerializer(serializers.ModelSerializer):
    from_ref = serializers.SerializerMethodField()
    to_ref = serializers.SerializerMethodField()
    fromName = serializers.CharField(source='from_name')
    toName = serializers.CharField(source='to_name')
    originalAmount = serializers.FloatField(source='original_amount')
    commissionPercent = serializers.FloatField(source='commission_percent')
    commissionAmount = serializers.FloatField(source='commission_amount')
    myMoney = serializers.FloatField(source='my_money')
    deductedAmount = serializers.FloatField(source='deducted_amount')
    receiverCredited = serializers.FloatField(source='receiver_credited')
    amount = serializers.FloatField()
    senderBefore = serializers.FloatField(source='sender_before')
    senderAfter = serializers.FloatField(source='sender_after')
    receiverBefore = serializers.FloatField(source='receiver_before')
    receiverAfter = serializers.FloatField(source='receiver_after')
    type = serializers.CharField(source='tx_type')
    note = serializers.SerializerMethodField()
    details = serializers.SerializerMethodField()

    class Meta:
        model = LedgerTransaction
        fields = [
            'id',
            'date',
            'time',
            'timestamp',
            'seq_order',
            'from_ref',
            'to_ref',
            'fromName',
            'toName',
            'originalAmount',
            'commissionPercent',
            'commissionAmount',
            'myMoney',
            'deductedAmount',
            'receiverCredited',
            'amount',
            'senderBefore',
            'senderAfter',
            'receiverBefore',
            'receiverAfter',
            'note',
            'type',
            'details',
            'updated_at',
            'deleted_at',
        ]

    def get_from_ref(self, obj):
        return {'tabId': obj.from_tab_id, 'accountId': obj.from_account_id}

    def get_to_ref(self, obj):
        return {'tabId': obj.to_tab_id, 'accountId': obj.to_account_id}

    def get_note(self, obj):
        return decrypt_value(obj.encrypted_note)

    def get_details(self, obj):
        raw = decrypt_value(obj.encrypted_details)
        if not raw:
            return {}
        try:
            return json.loads(raw)
        except Exception:
            return {}

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Match web app JSON keys ('from' and 'to')
        data['from'] = data.pop('from_ref')
        data['to'] = data.pop('to_ref')
        return data


class BrandSettingsSerializer(serializers.ModelSerializer):
    logoBase64 = serializers.SerializerMethodField()
    logoSize = serializers.IntegerField(source='logo_size')
    simDate = serializers.CharField(source='sim_date', allow_blank=True)

    class Meta:
        model = BrandSettings
        fields = ['logoBase64', 'logoSize', 'simDate', 'updated_at']

    def get_logoBase64(self, obj):
        return decrypt_value(obj.encrypted_logo_base64)
