import 'package:flutter/material.dart';
import '../engine/ledger_engine.dart';
import '../models/ledger_models.dart';
import '../services/api_client.dart';
import '../services/sync_service.dart';
import '../storage/secure_local_db.dart';

class AppState extends ChangeNotifier {
  final SecureLocalDb localDb;
  final ApiClient api;
  final SyncService syncService;

  AppUser? currentUser;
  List<LedgerAccount> accounts = [];
  List<LedgerTransaction> transactions = [];
  List<AppUser> managedUsers = [];
  BrandConfig brand = BrandConfig();

  String activeTab = 'overview';
  bool isOnline = true;
  bool isSyncing = false;
  int pendingSyncCount = 0;
  bool initialized = false;
  String? lastSyncError;

  // Chart & Tree toggles matching web app state
  String chartScope = 'all_accounts';
  String chartView = 'both';
  bool chartIncludeExpenses = false;
  bool chartIncludeCash = false;
  bool treeIncludeExpenses = false;
  bool treeIncludeCash = false;

  AppState({
    required this.localDb,
    required this.api,
    required this.syncService,
  });

  bool get isLoggedIn => currentUser != null;
  bool get isAdmin => currentUser?.isAdmin ?? false;

  String get effectiveSimDate => brand.simDate.isNotEmpty ? brand.simDate : LedgerEngine.localDate();

  Future<void> init() async {
    isOnline = await syncService.hasInternet();
    currentUser = await localDb.getSessionUser();
    if (currentUser != null) {
      await _loadFromEncryptedLocal();
      _ensureValidActiveTab();
    }
    initialized = true;
    notifyListeners();

    syncService.startListening((online) async {
      final wasOffline = !isOnline;
      isOnline = online;
      notifyListeners();
      if (online && currentUser != null && (wasOffline || pendingSyncCount > 0)) {
        await syncNow();
      }
    });

    if (isOnline && currentUser != null) {
      await syncNow();
    }
  }

  Future<void> _loadFromEncryptedLocal() async {
    accounts = await localDb.loadAccounts();
    transactions = await localDb.loadTransactions();
    brand = await localDb.loadBrandConfig();
    if (isAdmin) {
      managedUsers = await localDb.loadUsersCache();
    }
    pendingSyncCount = (await localDb.getPendingSyncOps()).length;
    LedgerEngine.processAllEmployeeSalaryCycles(
      accounts: accounts,
      transactions: transactions,
      refDate: effectiveSimDate,
    );
  }

  String getTabPermission(String tabId) {
    final u = currentUser;
    if (u == null || !u.active) return 'hide';
    if (u.isAdmin) return 'edit';
    if (tabId == 'manage_users') return 'hide';
    final p = u.permissions[tabId];
    if (p == 'edit' || p == 'view' || p == 'hide') return p!;
    return 'view';
  }

  bool canViewTab(String tabId) => getTabPermission(tabId) != 'hide';
  bool canEditTab(String tabId) => getTabPermission(tabId) == 'edit';

  List<TabMeta> getVisibleNavigationTabs() {
    final list = <TabMeta>[];
    if (canViewTab('overview')) {
      list.add(const TabMeta(id: 'overview', name: 'Overview', type: 'overview'));
    }
    if (canViewTab('history_tree')) {
      list.add(const TabMeta(id: 'history_tree', name: 'History Tree', type: 'tree'));
    }
    for (final t in baseTabs) {
      if (canViewTab(t.id)) list.add(t);
    }
    if (isAdmin) {
      list.add(const TabMeta(id: 'manage_users', name: 'Manage Users', type: 'users'));
    }
    return list;
  }

  void _ensureValidActiveTab() {
    final visible = getVisibleNavigationTabs();
    if (visible.isEmpty) return;
    if (!visible.any((t) => t.id == activeTab)) {
      activeTab = visible.first.id;
    }
  }

  void setActiveTab(String tabId) {
    activeTab = tabId;
    notifyListeners();
  }

  Future<String?> login(String phone, String password) async {
    try {
      final resp = await api.login(phone.trim(), password);
      final access = resp['access'] as String;
      final refresh = resp['refresh'] as String;
      final user = AppUser.fromJson(Map<String, dynamic>.from(resp['user'] as Map));

      await localDb.saveTokens(access, refresh);
      await localDb.saveSessionUser(user);
      currentUser = user;
      activeTab = user.isAdmin ? 'overview' : (getVisibleNavigationTabs().firstOrNull?.id ?? 'overview');
      await syncNow();
      notifyListeners();
      return null;
    } catch (e) {
      return 'Invalid phone number, password, or server unreachable.';
    }
  }

  Future<void> logout() async {
    final refresh = await localDb.getRefreshToken();
    if (isOnline) {
      await api.logout(refresh);
    }
    await localDb.clearAuthAndSensitiveCache();
    currentUser = null;
    accounts = [];
    transactions = [];
    managedUsers = [];
    brand = BrandConfig();
    pendingSyncCount = 0;
    activeTab = 'overview';
    notifyListeners();
  }

  Future<void> syncNow() async {
    if (currentUser == null || isSyncing) return;
    isSyncing = true;
    lastSyncError = null;
    notifyListeners();

    final res = await syncService.syncNow();
    isOnline = res.online;
    if (res.error != null) {
      lastSyncError = res.error;
    } else if (res.online) {
      currentUser = await localDb.getSessionUser();
      await _loadFromEncryptedLocal();
      _ensureValidActiveTab();
    }
    pendingSyncCount = (await localDb.getPendingSyncOps()).length;
    isSyncing = false;
    notifyListeners();
  }

  List<LedgerAccount> accountsForTab(String tabId) =>
      accounts.where((a) => a.tabId == tabId).toList();

  LedgerAccount? findAccount(String tabId, String id) {
    for (final a in accounts) {
      if (a.tabId == tabId && a.id == id) return a;
    }
    return null;
  }

  double balanceOf(String tabId, String accountId) =>
      LedgerEngine.balance(tabId, accountId, accounts, transactions);

  Future<void> _commitLocalAndQueue({
    required String entityType,
    required String entityId,
    required String action,
    required Map<String, dynamic> payload,
  }) async {
    LedgerEngine.recalculateAllBalancesAndSnapshots(accounts, transactions);
    await localDb.saveLocalState(accounts: accounts, transactions: transactions, brand: brand);
    await localDb.enqueueSyncOp(SyncQueueItem(
      clientOpId: generateUid('OP_'),
      entityType: entityType,
      entityId: entityId,
      action: action,
      payload: payload,
      createdAt: DateTime.now().toIso8601String(),
    ));
    pendingSyncCount = (await localDb.getPendingSyncOps()).length;
    notifyListeners();

    if (await syncService.hasInternet()) {
      await syncNow();
    }
  }

  Future<String?> addAccount(LedgerAccount acc) async {
    if (!canEditTab(acc.tabId)) return 'Access Denied: View-only permission.';
    accounts.add(acc);
    if (acc.tabId == 'employees') {
      LedgerEngine.processAllEmployeeSalaryCycles(
        accounts: accounts,
        transactions: transactions,
        refDate: effectiveSimDate,
      );
    }
    await _commitLocalAndQueue(
      entityType: 'account',
      entityId: acc.id,
      action: 'upsert',
      payload: acc.toJson(),
    );
    return null;
  }

  Future<String?> updateAccount(LedgerAccount acc) async {
    if (!canEditTab(acc.tabId)) return 'Access Denied: View-only permission.';
    final idx = accounts.indexWhere((x) => x.id == acc.id);
    if (idx != -1) accounts[idx] = acc;
    if (acc.tabId == 'employees') {
      LedgerEngine.processAllEmployeeSalaryCycles(
        accounts: accounts,
        transactions: transactions,
        refDate: effectiveSimDate,
      );
    }
    await _commitLocalAndQueue(
      entityType: 'account',
      entityId: acc.id,
      action: 'upsert',
      payload: acc.toJson(),
    );
    return null;
  }

  Future<String?> deleteAccount(LedgerAccount acc) async {
    if (!canEditTab(acc.tabId)) return 'Access Denied: View-only permission.';
    accounts.removeWhere((x) => x.id == acc.id);
    await _commitLocalAndQueue(
      entityType: 'account',
      entityId: acc.id,
      action: 'delete',
      payload: {'tab_id': acc.tabId},
    );
    return null;
  }

  Future<String?> toggleEmployeeActive(LedgerAccount emp) async {
    if (!canEditTab('employees')) return 'Access Denied: View-only permission.';
    if (emp.active) {
      emp.active = false;
      emp.deactivatedDate = effectiveSimDate;
    } else {
      emp.active = true;
      emp.reactivatedDate = effectiveSimDate;
      emp.nextDueDate = LedgerEngine.addCycleDuration(
        effectiveSimDate,
        unit: emp.durationUnit,
        count: emp.durationValue,
        payDay: emp.payDay,
      );
    }
    return updateAccount(emp);
  }

  Future<String?> advanceEmployeeCycle({String? empId}) async {
    if (!canEditTab('employees')) return 'Access Denied: View-only permission.';
    if (empId != null) {
      final emp = findAccount('employees', empId);
      if (emp != null && emp.nextDueDate.compareTo(effectiveSimDate) > 0) {
        brand.simDate = emp.nextDueDate;
      } else {
        brand.simDate = LedgerEngine.addCycleDuration(
          effectiveSimDate,
          unit: emp?.durationUnit ?? 'month',
          count: emp?.durationValue ?? 1,
          payDay: emp?.payDay,
        );
      }
    } else {
      brand.simDate = LedgerEngine.addCycleDuration(effectiveSimDate, unit: 'month', count: 1);
    }

    final createdTxs = LedgerEngine.processAllEmployeeSalaryCycles(
      accounts: accounts,
      transactions: transactions,
      refDate: effectiveSimDate,
    );
    for (final tx in createdTxs) {
      await _commitLocalAndQueue(
        entityType: 'transaction',
        entityId: tx.id,
        action: 'upsert',
        payload: tx.toJson(),
      );
    }
    for (final emp in accountsForTab('employees')) {
      await _commitLocalAndQueue(
        entityType: 'account',
        entityId: emp.id,
        action: 'upsert',
        payload: emp.toJson(),
      );
    }
    await _commitLocalAndQueue(
      entityType: 'brand',
      entityId: '1',
      action: 'upsert',
      payload: brand.toJson(),
    );
    return null;
  }

  Future<void> resetEmployeeSimDate() async {
    if (!canEditTab('employees')) return;
    brand.simDate = '';
    await _commitLocalAndQueue(
      entityType: 'brand',
      entityId: '1',
      action: 'upsert',
      payload: brand.toJson(),
    );
  }

  Future<String?> addTransaction(LedgerTransaction tx) async {
    final checkTab = tx.from.tabId == 'external' ? tx.to.tabId : tx.from.tabId;
    if (!canEditTab(checkTab)) return 'Access Denied: View-only permission on ${tabDisplayName(checkTab)}.';
    tx.seqOrder = transactions.isEmpty ? 1 : (transactions.map((e) => e.seqOrder).reduce((a, b) => a > b ? a : b) + 1);
    transactions.add(tx);
    await _commitLocalAndQueue(
      entityType: 'transaction',
      entityId: tx.id,
      action: 'upsert',
      payload: tx.toJson(),
    );
    return null;
  }

  Future<String?> updateTransaction(LedgerTransaction tx) async {
    final checkTab = tx.from.tabId == 'external' ? tx.to.tabId : tx.from.tabId;
    if (!canEditTab(checkTab)) return 'Access Denied: View-only permission.';
    final idx = transactions.indexWhere((x) => x.id == tx.id);
    if (idx != -1) transactions[idx] = tx;
    await _commitLocalAndQueue(
      entityType: 'transaction',
      entityId: tx.id,
      action: 'upsert',
      payload: tx.toJson(),
    );
    return null;
  }

  Future<String?> deleteTransaction(LedgerTransaction tx) async {
    final checkTab = tx.from.tabId == 'external' ? tx.to.tabId : tx.from.tabId;
    if (!canEditTab(checkTab)) return 'Access Denied: View-only permission.';
    transactions.removeWhere((x) => x.id == tx.id);
    await _commitLocalAndQueue(
      entityType: 'transaction',
      entityId: tx.id,
      action: 'delete',
      payload: {'id': tx.id},
    );
    return null;
  }

  Future<String?> updateBrandLogo({String? logoBase64, int? logoSize}) async {
    if (!isAdmin) return 'Only Admin can change logo.';
    if (logoBase64 != null) brand.logoBase64 = logoBase64;
    if (logoSize != null) brand.logoSize = logoSize.clamp(22, 96);
    await _commitLocalAndQueue(
      entityType: 'brand',
      entityId: '1',
      action: 'upsert',
      payload: brand.toJson(),
    );
    return null;
  }

  // Admin-only User Management (requires online connection to hash password in Django)
  Future<String?> saveManagedUser({
    String? existingId,
    required String name,
    required String phone,
    required String password,
    required Map<String, String> permissions,
  }) async {
    if (!isAdmin) return 'Only Admin can manage users.';
    if (!await syncService.hasInternet()) {
      return 'Internet connection required to create or update user credentials securely on Django server.';
    }
    try {
      final body = {
        'name': name.trim(),
        'phone': phone.trim(),
        if (password.trim().isNotEmpty) 'password': password.trim(),
        'permissions': permissions,
      };
      if (existingId == null) {
        await api.createUser(body);
      } else {
        await api.updateUser(existingId, body);
      }
      await syncNow();
      return null;
    } catch (e) {
      return 'Could not save user: check duplicate phone or password length (min 6 chars).';
    }
  }

  Future<String?> toggleManagedUserActive(String userId) async {
    if (!isAdmin) return 'Only Admin can manage users.';
    if (!await syncService.hasInternet()) return 'Internet required to update user status.';
    await api.toggleUserActive(userId);
    await syncNow();
    return null;
  }

  Future<String?> deleteManagedUser(String userId) async {
    if (!isAdmin) return 'Only Admin can manage users.';
    if (!await syncService.hasInternet()) return 'Internet required to delete user.';
    await api.deleteUser(userId);
    await syncNow();
    return null;
  }
}

extension FirstOrNullExt<T> on List<T> {
  T? get firstOrNull => isEmpty ? null : first;
}
