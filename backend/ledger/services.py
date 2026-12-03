import calendar
import datetime
import json
from decimal import Decimal
from django.db import transaction
from django.utils import timezone
from .encryption import encrypt_value, decrypt_value
from .models import BrandSettings, LedgerAccount, LedgerTransaction, generate_uid


ZERO = Decimal('0')
HUNDRED = Decimal('100')
DEDUCTION_ONLY_TABS = {'meat_supply', 'vehicle_dispatch', 'company_process', 'cash_consumed'}
DEDUCTION_ONLY_TYPES = {'Meat Purchase', 'Vehicle Dispatch', 'Company Process', 'Consumed'}


def dec(val) -> Decimal:
    if val is None or val == '':
        return ZERO
    return Decimal(str(val))


def fmt_num(val: Decimal) -> str:
    d = dec(val)
    if d == d.to_integral():
        return f'{int(d):,}'
    s = f'{d:,.2f}'.rstrip('0').rstrip('.')
    return s


def is_commission_tx(tx: LedgerTransaction) -> bool:
    return (
        tx.to_tab_id == 'commission'
        or tx.tx_type == 'Commission Transfer'
        or dec(tx.commission_amount) > ZERO
        or dec(tx.commission_percent) > ZERO
    )


def is_deduction_only_tx(tx: LedgerTransaction) -> bool:
    return tx.tx_type in DEDUCTION_ONLY_TYPES or tx.to_tab_id in DEDUCTION_ONLY_TABS


def is_salary_due_tx(tx: LedgerTransaction) -> bool:
    return tx.tx_type == 'Salary Due' or tx.to_tab_id == 'salary_accrual'


def tx_original_amount(tx: LedgerTransaction) -> Decimal:
    if tx.original_amount is not None:
        return dec(tx.original_amount)
    if tx.deducted_amount is not None:
        return dec(tx.deducted_amount)
    return dec(tx.amount)


def tx_commission_money(tx: LedgerTransaction) -> Decimal:
    if not is_commission_tx(tx):
        return ZERO
    if tx.commission_amount is not None:
        return dec(tx.commission_amount)
    return tx_original_amount(tx) * (dec(tx.commission_percent) / HUNDRED)


def tx_my_money(tx: LedgerTransaction) -> Decimal:
    if not is_commission_tx(tx):
        return dec(tx.amount)
    if tx.my_money is not None:
        return dec(tx.my_money)
    return max(ZERO, tx_original_amount(tx) - tx_commission_money(tx))


def tx_sender_cut(tx: LedgerTransaction) -> Decimal:
    return tx_original_amount(tx)


def tx_receiver_credit(tx: LedgerTransaction) -> Decimal:
    if is_commission_tx(tx):
        return tx_my_money(tx)
    if tx.receiver_credited is not None:
        return dec(tx.receiver_credited)
    return dec(tx.amount)


@transaction.atomic
def recalculate_all_balances_and_snapshots() -> None:
    """
    Exact chronological port of JS recalculateAllBalancesAndSnapshots().
    Recomputes sender_before, sender_after, receiver_before, receiver_after
    across all active (non-deleted) transactions.
    """
    running: dict[str, Decimal] = {}
    accounts = LedgerAccount.objects.filter(deleted_at__isnull=True)
    for acc in accounts:
        running[f'{acc.tab_id}:{acc.id}'] = dec(acc.opening)

    txs = list(
        LedgerTransaction.objects.filter(deleted_at__isnull=True).order_by('seq_order', 'timestamp', 'created_at', 'id')
    )
    updated_txs = []

    for idx, tx in enumerate(txs):
        if tx.seq_order == 0:
            tx.seq_order = idx + 1
        s_key = f'{tx.from_tab_id}:{tx.from_account_id}'
        r_key = f'{tx.to_tab_id}:{tx.to_account_id}'

        if is_salary_due_tx(tx):
            s_before = running.get(s_key, ZERO)
            s_after = s_before - tx_sender_cut(tx)
            tx.sender_before = s_before
            tx.sender_after = s_after
            running[s_key] = s_after
            tx.receiver_before = s_before
            tx.receiver_after = s_after
            updated_txs.append(tx)
            continue

        if tx.from_tab_id != 'external' and not is_deduction_only_tx(tx):
            s_before = running.get(s_key, ZERO)
            s_after = s_before - tx_sender_cut(tx)
            tx.sender_before = s_before
            tx.sender_after = s_after
            running[s_key] = s_after
        else:
            tx.sender_before = ZERO
            tx.sender_after = ZERO

        if tx.to_tab_id != 'external' and not is_deduction_only_tx(tx):
            r_before = running.get(r_key, ZERO)
            r_after = r_before + tx_receiver_credit(tx)
            tx.receiver_before = r_before
            tx.receiver_after = r_after
            running[r_key] = r_after
        else:
            tx.receiver_before = ZERO
            tx.receiver_after = ZERO

        updated_txs.append(tx)

    if updated_txs:
        LedgerTransaction.objects.bulk_update(
            updated_txs,
            ['seq_order', 'sender_before', 'sender_after', 'receiver_before', 'receiver_after'],
        )


def parse_ymd(ymd: str) -> datetime.date:
    try:
        parts = [int(p) for p in ymd.split('-')]
        return datetime.date(parts[0], parts[1], parts[2])
    except Exception:
        return timezone.localdate()


def add_cycle_duration(ymd: str, unit: str = 'month', count: int = 1, pay_day: int | None = None) -> str:
    dt = parse_ymd(ymd)
    c = max(1, int(count or 1))
    if unit == 'days':
        return (dt + datetime.timedelta(days=c)).strftime('%Y-%m-%d')

    target_day = min(31, max(1, int(pay_day))) if pay_day else dt.day
    total_months = (dt.year * 12 + (dt.month - 1)) + c
    year, month_zero = divmod(total_months, 12)
    month = month_zero + 1
    max_day = calendar.monthrange(year, month)[1]
    return datetime.date(year, month, min(target_day, max_day)).strftime('%Y-%m-%d')


def get_brand_settings() -> BrandSettings:
    obj, _ = BrandSettings.objects.get_or_create(id=1)
    return obj


def get_system_sim_date() -> str:
    brand = get_brand_settings()
    if brand.sim_date:
        return brand.sim_date
    return timezone.localdate().strftime('%Y-%m-%d')


@transaction.atomic
def process_all_employee_salary_cycles(sim_date_override: str | None = None) -> int:
    """
    Exact port of JS processAllEmployeeSalaryCycles().
    Triggers Salary Due accruals whenever ref_date >= next_due_date for active employees.
    """
    if sim_date_override is not None:
        brand = get_brand_settings()
        brand.sim_date = sim_date_override
        brand.save(update_fields=['sim_date', 'updated_at'])

    ref_date = get_system_sim_date()
    emps = list(LedgerAccount.objects.filter(tab_id='employees', deleted_at__isnull=True))
    if not emps:
        return 0

    triggered = 0
    max_seq = LedgerTransaction.objects.order_by('-seq_order').values_list('seq_order', flat=True).first() or 0

    for emp in emps:
        if not emp.active:
            continue
        monthly_sal = max(ZERO, dec(emp.monthly_salary))
        unit = emp.duration_unit or 'month'
        dur_val = max(1, int(emp.duration_value or 1))
        if not emp.start_date:
            emp.start_date = ref_date
        if not emp.next_due_date:
            emp.next_due_date = add_cycle_duration(emp.start_date, unit, dur_val, emp.pay_day)

        guard = 0
        while emp.next_due_date and ref_date >= emp.next_due_date and guard < 120:
            guard += 1
            due_date = emp.next_due_date
            cycle_index = int(emp.cycles_completed or 0) + 1
            cycle_label = f'{due_date} (Cycle #{cycle_index})'

            if monthly_sal > ZERO:
                now = timezone.now()
                max_seq += 1
                details_obj = {
                    'Employee': emp.name,
                    'Period Completed': due_date,
                    'Monthly Salary': fmt_num(monthly_sal),
                    'Cycle': f'#{cycle_index}',
                }
                LedgerTransaction.objects.create(
                    id=generate_uid(),
                    date=due_date,
                    time=now.strftime('%I:%M:%S %p'),
                    timestamp=now.isoformat(),
                    seq_order=max_seq,
                    from_tab_id='employees',
                    from_account_id=emp.id,
                    to_tab_id='salary_accrual',
                    to_account_id=emp.id,
                    from_name=emp.name,
                    to_name=f'Monthly Salary Due ({due_date})',
                    original_amount=monthly_sal,
                    commission_percent=ZERO,
                    commission_amount=ZERO,
                    my_money=monthly_sal,
                    deducted_amount=monthly_sal,
                    receiver_credited=ZERO,
                    amount=monthly_sal,
                    encrypted_note=encrypt_value(f'Salary due for completed period ({cycle_label})'),
                    encrypted_details=encrypt_value(json.dumps(details_obj)),
                    tx_type='Salary Due',
                )

            emp.cycles_completed = cycle_index
            emp.last_accrued_date = due_date
            emp.next_due_date = add_cycle_duration(due_date, unit, dur_val, emp.pay_day)
            triggered += 1

        emp.save()

    recalculate_all_balances_and_snapshots()
    return triggered
