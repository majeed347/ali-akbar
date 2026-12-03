import json
from django.db import transaction
from django.utils import timezone
from rest_framework import status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import RefreshToken

from .encryption import encrypt_value
from .models import (
    BASE_TAB_IDS,
    AppUser,
    LedgerAccount,
    LedgerTransaction,
    SyncLog,
    generate_uid,
)
from .permissions import (
    IsAdminRole,
    can_edit_tab,
    can_mutate_transaction_tabs,
    can_view_tab,
    can_view_transaction,
    is_admin_user,
    visible_tabs_for_user,
)
from .serializers import (
    AppUserSerializer,
    BrandSettingsSerializer,
    CreateUpdateUserSerializer,
    LedgerAccountSerializer,
    LedgerTransactionSerializer,
)
from .services import (
    add_cycle_duration,
    dec,
    get_brand_settings,
    get_system_sim_date,
    process_all_employee_salary_cycles,
    recalculate_all_balances_and_snapshots,
)


class LoginThrottle(ScopedRateThrottle):
    scope = 'login'


class LoginView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [LoginThrottle]

    def post(self, request):
        phone = str(request.data.get('phone', '')).strip()
        password = str(request.data.get('password', ''))
        if not phone or not password:
            return Response({'detail': 'Phone number and password are required.'}, status=status.HTTP_400_BAD_REQUEST)

        user = AppUser.objects.filter(phone__iexact=phone).first()
        if not user or not user.check_password(password):
            return Response({'detail': 'Invalid phone number or password.'}, status=status.HTTP_401_UNAUTHORIZED)
        if not user.active:
            return Response({'detail': 'This user account has been disabled by Admin.'}, status=status.HTTP_403_FORBIDDEN)

        refresh = RefreshToken.for_user(user)
        return Response({
            'access': str(refresh.access_token),
            'refresh': str(refresh),
            'user': AppUserSerializer(user).data,
            'visibleTabs': visible_tabs_for_user(user),
        })


class LogoutView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        refresh_token = request.data.get('refresh')
        if refresh_token:
            try:
                token = RefreshToken(refresh_token)
                token.blacklist()
            except Exception:
                pass
        return Response({'detail': 'Logged out successfully.'})


class MeView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not request.user.active:
            return Response({'detail': 'Account disabled.'}, status=status.HTTP_403_FORBIDDEN)
        return Response({
            'user': AppUserSerializer(request.user).data,
            'visibleTabs': visible_tabs_for_user(request.user),
        })


class UserListCreateView(APIView):
    permission_classes = [IsAdminRole]

    def get(self, request):
        users = AppUser.objects.exclude(role='admin').order_by('created_at')
        return Response(AppUserSerializer(users, many=True).data)

    def post(self, request):
        ser = CreateUpdateUserSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        data = ser.validated_data
        phone = data['phone'].strip()
        password = data.get('password', '')
        if not password:
            return Response({'detail': 'Password is required when creating a user.'}, status=status.HTTP_400_BAD_REQUEST)
        if AppUser.objects.filter(phone__iexact=phone).exists():
            return Response({'detail': 'Another account already uses this phone number.'}, status=status.HTTP_400_BAD_REQUEST)

        user = AppUser.objects.create_user(
            phone=phone,
            name=data['name'],
            password=password,
            role='user',
            active=data.get('active', True),
            permissions=data.get('permissions'),
        )
        return Response(AppUserSerializer(user).data, status=status.HTTP_201_CREATED)


class UserDetailView(APIView):
    permission_classes = [IsAdminRole]

    def patch(self, request, user_id):
        user = AppUser.objects.filter(id=user_id, role='user').first()
        if not user:
            return Response({'detail': 'User not found.'}, status=status.HTTP_404_NOT_FOUND)

        ser = CreateUpdateUserSerializer(data=request.data, partial=True)
        ser.is_valid(raise_exception=True)
        data = ser.validated_data

        if 'phone' in data:
            new_phone = data['phone'].strip()
            if AppUser.objects.filter(phone__iexact=new_phone).exclude(id=user.id).exists():
                return Response({'detail': 'Another account already uses this phone number.'}, status=status.HTTP_400_BAD_REQUEST)
            user.phone = new_phone
        if 'name' in data:
            user.name = data['name'].strip()
        if 'active' in data:
            user.active = data['active']
        if 'permissions' in data:
            user.permissions = data['permissions']
        if data.get('password'):
            user.set_password(data['password'])
        user.save()
        return Response(AppUserSerializer(user).data)

    def delete(self, request, user_id):
        user = AppUser.objects.filter(id=user_id, role='user').first()
        if not user:
            return Response({'detail': 'User not found.'}, status=status.HTTP_404_NOT_FOUND)
        user.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class UserToggleActiveView(APIView):
    permission_classes = [IsAdminRole]

    def post(self, request, user_id):
        user = AppUser.objects.filter(id=user_id, role='user').first()
        if not user:
            return Response({'detail': 'User not found.'}, status=status.HTTP_404_NOT_FOUND)
        user.active = not user.active
        user.save()
        return Response(AppUserSerializer(user).data)


class BrandSettingsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        brand = get_brand_settings()
        return Response(BrandSettingsSerializer(brand).data)

    def put(self, request):
        if not is_admin_user(request.user):
            return Response({'detail': 'Only Admin can modify brand logo or settings.'}, status=status.HTTP_403_FORBIDDEN)
        brand = get_brand_settings()
        if 'logoBase64' in request.data:
            logo_val = str(request.data.get('logoBase64') or '')
            brand.encrypted_logo_base64 = encrypt_value(logo_val) if logo_val else ''
        if 'logoSize' in request.data:
            size = int(request.data.get('logoSize') or 36)
            brand.logo_size = max(22, min(96, size))
        if 'simDate' in request.data:
            brand.sim_date = str(request.data.get('simDate') or '')
        brand.save()
        return Response(BrandSettingsSerializer(brand).data)


def _upsert_account_payload(data: dict, user: AppUser) -> LedgerAccount:
    acc_id = str(data.get('id') or generate_uid()).strip()
    tab_id = str(data.get('tab_id') or '').strip()
    if tab_id not in BASE_TAB_IDS:
        raise ValueError(f'Invalid tab_id: {tab_id}')

    defaults = {
        'tab_id': tab_id,
        'name': str(data.get('name', '')).strip(),
        'opening': dec(data.get('opening', 0)),
        'active': bool(data.get('active', True)),
        'monthly_salary': dec(data.get('monthlySalary', 0)),
        'start_date': str(data.get('startDate', '') or ''),
        'pay_day': data.get('payDay'),
        'duration_unit': str(data.get('durationUnit', 'month') or 'month'),
        'duration_value': max(1, int(data.get('durationValue') or 1)),
        'next_due_date': str(data.get('nextDueDate', '') or ''),
        'cycles_completed': int(data.get('cyclesCompleted') or 0),
        'last_accrued_date': str(data.get('lastAccruedDate', '') or ''),
        'deactivated_date': str(data.get('deactivatedDate', '') or ''),
        'reactivated_date': str(data.get('reactivatedDate', '') or ''),
        'deleted_at': None,
    }
    if not defaults['name']:
        raise ValueError('Account name is required.')

    acc, created = LedgerAccount.objects.update_or_create(id=acc_id, defaults=defaults)
    if created and not acc.created_by:
        acc.created_by = user
        acc.save(update_fields=['created_by'])
    return acc


def _upsert_transaction_payload(data: dict, user: AppUser) -> LedgerTransaction:
    tx_id = str(data.get('id') or generate_uid()).strip()
    from_ref = data.get('from') or {}
    to_ref = data.get('to') or {}
    from_tab_id = str(from_ref.get('tabId') or data.get('from_tab_id') or '').strip()
    from_account_id = str(from_ref.get('accountId') or data.get('from_account_id') or '').strip()
    to_tab_id = str(to_ref.get('tabId') or data.get('to_tab_id') or '').strip()
    to_account_id = str(to_ref.get('accountId') or data.get('to_account_id') or '').strip()

    max_seq = LedgerTransaction.objects.order_by('-seq_order').values_list('seq_order', flat=True).first() or 0
    existing = LedgerTransaction.objects.filter(id=tx_id).first()
    seq_order = int(data.get('seq_order') or (existing.seq_order if existing else max_seq + 1))

    details_dict = data.get('details') or {}
    note_str = str(data.get('note') or '')

    defaults = {
        'date': str(data.get('date') or timezone.localdate().strftime('%Y-%m-%d')),
        'time': str(data.get('time') or ''),
        'timestamp': str(data.get('timestamp') or timezone.now().isoformat()),
        'seq_order': seq_order,
        'from_tab_id': from_tab_id,
        'from_account_id': from_account_id,
        'to_tab_id': to_tab_id,
        'to_account_id': to_account_id,
        'from_name': str(data.get('fromName') or ''),
        'to_name': str(data.get('toName') or ''),
        'original_amount': dec(data.get('originalAmount', 0)),
        'commission_percent': dec(data.get('commissionPercent', 0)),
        'commission_amount': dec(data.get('commissionAmount', 0)),
        'my_money': dec(data.get('myMoney', 0)),
        'deducted_amount': dec(data.get('deductedAmount', 0)),
        'receiver_credited': dec(data.get('receiverCredited', 0)),
        'amount': dec(data.get('amount', 0)),
        'encrypted_note': encrypt_value(note_str) if note_str else '',
        'encrypted_details': encrypt_value(json.dumps(details_dict)) if details_dict else '',
        'tx_type': str(data.get('type') or 'Transfer'),
        'deleted_at': None,
    }
    tx_obj, created = LedgerTransaction.objects.update_or_create(id=tx_id, defaults=defaults)
    if created and not tx_obj.created_by:
        tx_obj.created_by = user
        tx_obj.save(update_fields=['created_by'])
    return tx_obj


class AccountListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        tab_filter = request.query_params.get('tab_id')
        qs = LedgerAccount.objects.filter(deleted_at__isnull=True)
        if tab_filter:
            if not can_view_tab(request.user, tab_filter):
                return Response({'detail': 'Access denied for this tab.'}, status=status.HTTP_403_FORBIDDEN)
            qs = qs.filter(tab_id=tab_filter)
        else:
            allowed_tabs = [t for t in BASE_TAB_IDS if can_view_tab(request.user, t)]
            qs = qs.filter(tab_id__in=allowed_tabs)
        return Response(LedgerAccountSerializer(qs, many=True).data)

    def post(self, request):
        tab_id = str(request.data.get('tab_id') or '').strip()
        if not can_edit_tab(request.user, tab_id):
            return Response({'detail': 'View-only or hidden tab: cannot create account.'}, status=status.HTTP_403_FORBIDDEN)
        try:
            with transaction.atomic():
                acc = _upsert_account_payload(request.data, request.user)
                if acc.tab_id == 'employees':
                    process_all_employee_salary_cycles()
                else:
                    recalculate_all_balances_and_snapshots()
            return Response(LedgerAccountSerializer(acc).data, status=status.HTTP_201_CREATED)
        except ValueError as err:
            return Response({'detail': str(err)}, status=status.HTTP_400_BAD_REQUEST)


class AccountDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def patch(self, request, account_id):
        acc = LedgerAccount.objects.filter(id=account_id, deleted_at__isnull=True).first()
        if not acc:
            return Response({'detail': 'Account not found.'}, status=status.HTTP_404_NOT_FOUND)
        if not can_edit_tab(request.user, acc.tab_id):
            return Response({'detail': 'Access denied: cannot edit this account.'}, status=status.HTTP_403_FORBIDDEN)

        payload = dict(request.data)
        payload['id'] = acc.id
        payload['tab_id'] = acc.tab_id
        if 'name' not in payload:
            payload['name'] = acc.name
        with transaction.atomic():
            acc = _upsert_account_payload(payload, request.user)
            recalculate_all_balances_and_snapshots()
        return Response(LedgerAccountSerializer(acc).data)

    def delete(self, request, account_id):
        acc = LedgerAccount.objects.filter(id=account_id, deleted_at__isnull=True).first()
        if not acc:
            return Response({'detail': 'Account not found.'}, status=status.HTTP_404_NOT_FOUND)
        if not can_edit_tab(request.user, acc.tab_id):
            return Response({'detail': 'Access denied: cannot delete this account.'}, status=status.HTTP_403_FORBIDDEN)
        with transaction.atomic():
            acc.deleted_at = timezone.now()
            acc.save(update_fields=['deleted_at', 'updated_at'])
            recalculate_all_balances_and_snapshots()
        return Response(status=status.HTTP_204_NO_CONTENT)


class TransactionListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        txs = LedgerTransaction.objects.filter(deleted_at__isnull=True)
        visible = [tx for tx in txs if can_view_transaction(request.user, tx)]
        return Response(LedgerTransactionSerializer(visible, many=True).data)

    def post(self, request):
        from_ref = request.data.get('from') or {}
        to_ref = request.data.get('to') or {}
        from_tab = str(from_ref.get('tabId') or request.data.get('from_tab_id') or '')
        to_tab = str(to_ref.get('tabId') or request.data.get('to_tab_id') or '')

        if not can_mutate_transaction_tabs(request.user, from_tab, to_tab):
            return Response({'detail': 'Access denied: edit permission required on source tab.'}, status=status.HTTP_403_FORBIDDEN)

        with transaction.atomic():
            tx_obj = _upsert_transaction_payload(request.data, request.user)
            recalculate_all_balances_and_snapshots()
            tx_obj.refresh_from_db()
        return Response(LedgerTransactionSerializer(tx_obj).data, status=status.HTTP_201_CREATED)


class TransactionDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def patch(self, request, tx_id):
        tx_obj = LedgerTransaction.objects.filter(id=tx_id, deleted_at__isnull=True).first()
        if not tx_obj:
            return Response({'detail': 'Transaction not found.'}, status=status.HTTP_404_NOT_FOUND)
        if not can_mutate_transaction_tabs(request.user, tx_obj.from_tab_id, tx_obj.to_tab_id):
            return Response({'detail': 'Access denied: cannot edit this transaction.'}, status=status.HTTP_403_FORBIDDEN)

        payload = dict(request.data)
        payload['id'] = tx_obj.id
        if 'from' not in payload:
            payload['from'] = {'tabId': tx_obj.from_tab_id, 'accountId': tx_obj.from_account_id}
        if 'to' not in payload:
            payload['to'] = {'tabId': tx_obj.to_tab_id, 'accountId': tx_obj.to_account_id}
        if 'fromName' not in payload:
            payload['fromName'] = tx_obj.from_name
        if 'toName' not in payload:
            payload['toName'] = tx_obj.to_name

        with transaction.atomic():
            tx_obj = _upsert_transaction_payload(payload, request.user)
            recalculate_all_balances_and_snapshots()
            tx_obj.refresh_from_db()
        return Response(LedgerTransactionSerializer(tx_obj).data)

    def delete(self, request, tx_id):
        tx_obj = LedgerTransaction.objects.filter(id=tx_id, deleted_at__isnull=True).first()
        if not tx_obj:
            return Response({'detail': 'Transaction not found.'}, status=status.HTTP_404_NOT_FOUND)
        if not can_mutate_transaction_tabs(request.user, tx_obj.from_tab_id, tx_obj.to_tab_id):
            return Response({'detail': 'Access denied: cannot delete this transaction.'}, status=status.HTTP_403_FORBIDDEN)
        with transaction.atomic():
            tx_obj.deleted_at = timezone.now()
            tx_obj.save(update_fields=['deleted_at', 'updated_at'])
            recalculate_all_balances_and_snapshots()
        return Response(status=status.HTTP_204_NO_CONTENT)


class EmployeeAdvanceCycleView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        if not can_edit_tab(request.user, 'employees'):
            return Response({'detail': 'Access denied: cannot modify employee cycles.'}, status=status.HTTP_403_FORBIDDEN)
        action = request.data.get('action', 'process')
        if action == 'reset':
            triggered = process_all_employee_salary_cycles(sim_date_override='')
        elif action == 'advance':
            emp_id = request.data.get('employeeId')
            cur_sim = get_system_sim_date()
            if emp_id:
                emp = LedgerAccount.objects.filter(id=emp_id, tab_id='employees', deleted_at__isnull=True).first()
                if emp and emp.next_due_date and emp.next_due_date > cur_sim:
                    new_sim = emp.next_due_date
                else:
                    new_sim = add_cycle_duration(
                        cur_sim,
                        emp.duration_unit if emp else 'month',
                        emp.duration_value if emp else 1,
                        emp.pay_day if emp else None,
                    )
            else:
                new_sim = add_cycle_duration(cur_sim, 'month', 1, None)
            triggered = process_all_employee_salary_cycles(sim_date_override=new_sim)
        else:
            triggered = process_all_employee_salary_cycles()
        return Response({'triggered': triggered, 'simDate': get_system_sim_date()})


class SyncPushView(APIView):
    """
    Accepts queued offline operations from mobile client in chronological order.
    Enforces RBAC on every single operation, guarantees idempotency via SyncLog,
    and runs recalculate_all_balances_and_snapshots() atomically.
    """
    permission_classes = [IsAuthenticated]

    def post(self, request):
        ops = request.data.get('operations', [])
        if not isinstance(ops, list):
            return Response({'detail': 'operations must be a list.'}, status=status.HTTP_400_BAD_REQUEST)

        results = []
        with transaction.atomic():
            for op in ops:
                op_id = str(op.get('clientOpId') or '')
                entity_type = str(op.get('entityType') or '')
                entity_id = str(op.get('entityId') or '')
                action = str(op.get('action') or '')
                payload = op.get('payload') or {}

                if not op_id:
                    continue

                if SyncLog.objects.filter(client_op_id=op_id).exists():
                    results.append({'clientOpId': op_id, 'status': 'already_synced'})
                    continue

                try:
                    if entity_type == 'account':
                        tab_id = str(payload.get('tab_id') or '')
                        if action == 'delete':
                            acc = LedgerAccount.objects.filter(id=entity_id).first()
                            if acc:
                                if not can_edit_tab(request.user, acc.tab_id):
                                    raise PermissionError('Access denied for account delete.')
                                acc.deleted_at = timezone.now()
                                acc.save(update_fields=['deleted_at', 'updated_at'])
                        else:
                            if not can_edit_tab(request.user, tab_id):
                                raise PermissionError('Access denied for account write.')
                            payload['id'] = entity_id or payload.get('id')
                            _upsert_account_payload(payload, request.user)

                    elif entity_type == 'transaction':
                        if action == 'delete':
                            tx_obj = LedgerTransaction.objects.filter(id=entity_id).first()
                            if tx_obj:
                                if not can_mutate_transaction_tabs(request.user, tx_obj.from_tab_id, tx_obj.to_tab_id):
                                    raise PermissionError('Access denied for transaction delete.')
                                tx_obj.deleted_at = timezone.now()
                                tx_obj.save(update_fields=['deleted_at', 'updated_at'])
                        else:
                            from_ref = payload.get('from') or {}
                            to_ref = payload.get('to') or {}
                            ft = str(from_ref.get('tabId') or payload.get('from_tab_id') or '')
                            tt = str(to_ref.get('tabId') or payload.get('to_tab_id') or '')
                            if not can_mutate_transaction_tabs(request.user, ft, tt):
                                raise PermissionError('Access denied for transaction write.')
                            payload['id'] = entity_id or payload.get('id')
                            _upsert_transaction_payload(payload, request.user)

                    elif entity_type == 'brand':
                        if not is_admin_user(request.user):
                            raise PermissionError('Only Admin can modify brand settings.')
                        brand = get_brand_settings()
                        if 'logoBase64' in payload:
                            val = str(payload.get('logoBase64') or '')
                            brand.encrypted_logo_base64 = encrypt_value(val) if val else ''
                        if 'logoSize' in payload:
                            brand.logo_size = max(22, min(96, int(payload.get('logoSize') or 36)))
                        if 'simDate' in payload:
                            brand.sim_date = str(payload.get('simDate') or '')
                        brand.save()

                    SyncLog.objects.create(
                        client_op_id=op_id,
                        user=request.user,
                        entity_type=entity_type,
                        entity_id=entity_id,
                        action=action,
                    )
                    results.append({'clientOpId': op_id, 'status': 'synced'})

                except PermissionError as perr:
                    results.append({'clientOpId': op_id, 'status': 'rejected', 'reason': str(perr)})
                except Exception as exc:
                    results.append({'clientOpId': op_id, 'status': 'error', 'reason': str(exc)})

            process_all_employee_salary_cycles()
            recalculate_all_balances_and_snapshots()

        return Response({'results': results, 'serverTime': timezone.now().isoformat()})


class SyncPullView(APIView):
    """
    Returns full permission-filtered ledger state for offline SQLite storage on mobile.
    Hidden tabs and unauthorized users are strictly omitted so zero data leaks occur.
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not request.user.active:
            return Response({'detail': 'Account disabled.'}, status=status.HTTP_403_FORBIDDEN)

        process_all_employee_salary_cycles()
        recalculate_all_balances_and_snapshots()

        allowed_tabs = [t for t in BASE_TAB_IDS if can_view_tab(request.user, t)]
        accounts = LedgerAccount.objects.filter(deleted_at__isnull=True, tab_id__in=allowed_tabs)
        transactions = [
            tx for tx in LedgerTransaction.objects.filter(deleted_at__isnull=True)
            if can_view_transaction(request.user, tx)
        ]
        brand = get_brand_settings()

        payload = {
            'user': AppUserSerializer(request.user).data,
            'visibleTabs': visible_tabs_for_user(request.user),
            'accounts': LedgerAccountSerializer(accounts, many=True).data,
            'transactions': LedgerTransactionSerializer(transactions, many=True).data,
            'brand': BrandSettingsSerializer(brand).data,
            'serverTime': timezone.now().isoformat(),
        }

        if is_admin_user(request.user):
            users = AppUser.objects.exclude(role='admin').order_by('created_at')
            payload['users'] = AppUserSerializer(users, many=True).data

        return Response(payload)
