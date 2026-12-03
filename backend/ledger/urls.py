from django.urls import path
from rest_framework_simplejwt.views import TokenRefreshView
from .views import (
    AccountDetailView,
    AccountListCreateView,
    BrandSettingsView,
    EmployeeAdvanceCycleView,
    LoginView,
    LogoutView,
    MeView,
    SyncPullView,
    SyncPushView,
    TransactionDetailView,
    TransactionListCreateView,
    UserDetailView,
    UserListCreateView,
    UserToggleActiveView,
)

urlpatterns = [
    path('auth/login/', LoginView.as_view(), name='auth-login'),
    path('auth/refresh/', TokenRefreshView.as_view(), name='auth-refresh'),
    path('auth/logout/', LogoutView.as_view(), name='auth-logout'),
    path('auth/me/', MeView.as_view(), name='auth-me'),

    path('users/', UserListCreateView.as_view(), name='user-list-create'),
    path('users/<str:user_id>/', UserDetailView.as_view(), name='user-detail'),
    path('users/<str:user_id>/toggle-active/', UserToggleActiveView.as_view(), name='user-toggle-active'),

    path('brand/', BrandSettingsView.as_view(), name='brand-settings'),

    path('accounts/', AccountListCreateView.as_view(), name='account-list-create'),
    path('accounts/<str:account_id>/', AccountDetailView.as_view(), name='account-detail'),

    path('transactions/', TransactionListCreateView.as_view(), name='tx-list-create'),
    path('transactions/<str:tx_id>/', TransactionDetailView.as_view(), name='tx-detail'),

    path('employees/process-cycles/', EmployeeAdvanceCycleView.as_view(), name='emp-process-cycles'),

    path('sync/push/', SyncPushView.as_view(), name='sync-push'),
    path('sync/pull/', SyncPullView.as_view(), name='sync-pull'),
]
