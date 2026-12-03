from rest_framework.permissions import BasePermission
from .models import CONTROLLABLE_TAB_IDS


def is_admin_user(user) -> bool:
    return bool(user and user.is_authenticated and user.active and user.role == 'admin')


def get_tab_permission(user, tab_id: str) -> str:
    if not user or not user.is_authenticated or not user.active:
        return 'hide'
    if user.role == 'admin':
        return 'edit'
    if tab_id == 'manage_users':
        return 'hide'
    perms = user.permissions or {}
    val = perms.get(tab_id, 'view')
    if val in ('hide', 'view', 'edit'):
        return val
    return 'view'


def can_view_tab(user, tab_id: str) -> bool:
    return get_tab_permission(user, tab_id) != 'hide'


def can_edit_tab(user, tab_id: str) -> bool:
    return get_tab_permission(user, tab_id) == 'edit'


def visible_tabs_for_user(user) -> list[str]:
    if is_admin_user(user):
        return list(CONTROLLABLE_TAB_IDS) + ['manage_users']
    return [t for t in CONTROLLABLE_TAB_IDS if can_view_tab(user, t)]


def can_mutate_transaction_tabs(user, from_tab_id: str, to_tab_id: str) -> bool:
    """
    Matches web RBAC logic:
    - Admin can mutate any transaction.
    - External additions (from_tab_id == 'external') require 'edit' on to_tab_id.
    - Deduction-only entries (to_tab_id in meat_supply/vehicle_dispatch/company_process/cash_consumed/salary_accrual)
      require 'edit' on from_tab_id.
    - Normal transfers require 'edit' on from_tab_id, and to_tab_id must not be hidden.
    """
    if is_admin_user(user):
        return True
    special_targets = {'external', 'meat_supply', 'vehicle_dispatch', 'company_process', 'cash_consumed', 'salary_accrual'}
    if from_tab_id == 'external':
        return can_edit_tab(user, to_tab_id)
    if to_tab_id in special_targets:
        return can_edit_tab(user, from_tab_id)
    return can_edit_tab(user, from_tab_id) and can_view_tab(user, to_tab_id)


def can_view_transaction(user, tx) -> bool:
    if is_admin_user(user):
        return True
    special_tabs = {'external', 'meat_supply', 'vehicle_dispatch', 'company_process', 'cash_consumed', 'salary_accrual'}
    from_visible = (tx.from_tab_id in special_tabs) or can_view_tab(user, tx.from_tab_id)
    to_visible = (tx.to_tab_id in special_tabs) or can_view_tab(user, tx.to_tab_id)
    # Show transaction if either participating real tab is visible (matching web tab/account history views),
    # while still keeping hidden tab accounts excluded from account lists.
    if tx.from_tab_id not in special_tabs and tx.to_tab_id not in special_tabs:
        return can_view_tab(user, tx.from_tab_id) or can_view_tab(user, tx.to_tab_id)
    return from_visible and to_visible


class IsAdminRole(BasePermission):
    message = 'Only Admin can perform this action.'

    def has_permission(self, request, view):
        return is_admin_user(request.user)
