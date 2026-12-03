import {useCallback, useEffect, useMemo, useState} from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Cloud,
  CloudOff,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  History,
  Lock,
  LogOut,
  Menu,
  Network,
  PieChart,
  RefreshCw,
  RotateCcw,
  Send,
  Shield,
  Trash2,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  addCycleDuration,
  BASE_TABS,
  type BrandConfig,
  CONTROLLABLE_TABS,
  fmt,
  generateUid,
  getAccountBalance,
  getEffectiveAccountBalance,
  getEmployeeSummary,
  isCommissionTx,
  isDeductionOnlyTx,
  isHideSenderTransfer,
  type LedgerAccount,
  type LedgerTransaction,
  localDate,
  localTime,
  type PermissionLevel,
  processEmployeeCyclesLocally,
  recalculateAllBalancesAndSnapshots,
  type SandboxUser,
  type SyncQueueItem,
  tabDisplayName,
  txCommissionMoney,
  txMyMoney,
  txSentAmount,
} from '../lib/ledgerEngine';

const STORAGE_PREFIX = 'haa_sandbox_local_v1';

interface CachedBundle {
  user: SandboxUser;
  visibleTabs: string[];
  accounts: LedgerAccount[];
  transactions: LedgerTransaction[];
  brand: BrandConfig;
  users: SandboxUser[];
  queue: SyncQueueItem[];
}

function readLocalCache(userId: string): CachedBundle | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}_${userId}`);
    return raw ? (JSON.parse(raw) as CachedBundle) : null;
  } catch {
    return null;
  }
}

function writeLocalCache(userId: string, data: CachedBundle) {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}_${userId}`, JSON.stringify(data));
  } catch {
    // ignore storage quota errors
  }
}

type ModalState =
  | {type: 'none'}
  | {type: 'send'; fromTab?: string; fromAcc?: string}
  | {type: 'account'; tabId: string; existing?: LedgerAccount}
  | {type: 'employee'; existing?: LedgerAccount}
  | {type: 'pay_emp'; emp: LedgerAccount}
  | {type: 'meat'; acc: LedgerAccount}
  | {type: 'vehicle'; acc: LedgerAccount; tabId: string}
  | {type: 'company'; acc: LedgerAccount}
  | {type: 'offals'; acc: LedgerAccount}
  | {type: 'comm_cash'; acc: LedgerAccount}
  | {type: 'cash_add'; acc: LedgerAccount}
  | {type: 'cash_consumed'; acc: LedgerAccount}
  | {type: 'party_add'; acc: LedgerAccount}
  | {type: 'history'; tabId?: string; accountId?: string}
  | {type: 'transcript'; tx: LedgerTransaction; banner?: boolean};

export default function MobileSimulator() {
  const [adminConfigured, setAdminConfigured] = useState<boolean | null>(null);
  const [adminHint, setAdminHint] = useState<string | null>(null);
  const [token, setToken] = useState<string>(() => localStorage.getItem(`${STORAGE_PREFIX}_token`) || '');
  const [currentUser, setCurrentUser] = useState<SandboxUser | null>(null);
  const [visibleTabs, setVisibleTabs] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<LedgerAccount[]>([]);
  const [transactions, setTransactions] = useState<LedgerTransaction[]>([]);
  const [brand, setBrand] = useState<BrandConfig>({logoBase64: '', logoSize: 36, simDate: ''});
  const [managedUsers, setManagedUsers] = useState<SandboxUser[]>([]);
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[]>([]);

  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<string>('overview');
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [modal, setModal] = useState<ModalState>({type: 'none'});
  const [toast, setToast] = useState<string>('');

  // Login / Bootstrap state
  const [authName, setAuthName] = useState('');
  const [authPhone, setAuthPhone] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  // Overview chart filters
  const [chartScope, setChartScope] = useState<'all_accounts' | 'by_tab' | 'cash_tab' | 'positive' | 'negative'>('all_accounts');
  const [includeExpenses, setIncludeExpenses] = useState(false);
  const [includeCash, setIncludeCash] = useState(true);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 3200);
  }, []);

  const persistLocal = useCallback(
    (
      u: SandboxUser,
      tabs: string[],
      accs: LedgerAccount[],
      txs: LedgerTransaction[],
      br: BrandConfig,
      usrs: SandboxUser[],
      q: SyncQueueItem[]
    ) => {
      writeLocalCache(u.id, {
        user: u,
        visibleTabs: tabs,
        accounts: accs,
        transactions: txs,
        brand: br,
        users: usrs,
        queue: q,
      });
    },
    []
  );

  const fetchBootstrapStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/sandbox/bootstrap-status/');
      if (res.ok) {
        const data = (await res.json()) as {adminConfigured: boolean; adminPhoneHint: string | null};
        setAdminConfigured(data.adminConfigured);
        setAdminHint(data.adminPhoneHint);
      }
    } catch {
      setAdminConfigured(false);
    }
  }, []);

  const syncWithServer = useCallback(
    async (authToken: string, queueSnapshot: SyncQueueItem[], userHint?: SandboxUser) => {
      if (!authToken) return;
      setIsSyncing(true);
      try {
        if (queueSnapshot.length > 0) {
          const pushRes = await fetch('/api/sandbox/sync/push/', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({
              operations: queueSnapshot.map((q) => ({
                clientOpId: q.clientOpId,
                entityType: q.entityType,
                entityId: q.entityId,
                action: q.action,
                payload: q.payload,
              })),
            }),
          });
          if (!pushRes.ok) {
            throw new Error('Sync push rejected by server.');
          }
        }

        const pullRes = await fetch('/api/sandbox/sync/pull/', {
          headers: {Authorization: `Bearer ${authToken}`},
        });
        if (pullRes.status === 401 || pullRes.status === 403) {
          localStorage.removeItem(`${STORAGE_PREFIX}_token`);
          localStorage.removeItem(`${STORAGE_PREFIX}_last_uid`);
          setToken('');
          setCurrentUser(null);
          return;
        }
        if (!pullRes.ok) {
          throw new Error('Sync pull failed.');
        }

        const pulled = (await pullRes.json()) as {
          user: SandboxUser;
          visibleTabs: string[];
          accounts: LedgerAccount[];
          transactions: LedgerTransaction[];
          brand: BrandConfig;
          users?: SandboxUser[];
        };

        const clonedAccs = pulled.accounts.map((a) => ({...a}));
        const clonedTxs = pulled.transactions.map((t) => ({...t}));
        recalculateAllBalancesAndSnapshots(clonedAccs, clonedTxs);

        setCurrentUser(pulled.user);
        setVisibleTabs(pulled.visibleTabs);
        setAccounts(clonedAccs);
        setTransactions(clonedTxs);
        setBrand(pulled.brand);
        setManagedUsers(pulled.users || []);
        setSyncQueue([]);
        localStorage.setItem(`${STORAGE_PREFIX}_last_uid`, pulled.user.id);
        persistLocal(
          pulled.user,
          pulled.visibleTabs,
          clonedAccs,
          clonedTxs,
          pulled.brand,
          pulled.users || [],
          []
        );
        setActiveTab((prev) =>
          pulled.visibleTabs.includes(prev) ? prev : pulled.visibleTabs[0] || 'overview'
        );
        if (queueSnapshot.length > 0) {
          showToast(`Synced ${queueSnapshot.length} offline change(s) to database!`);
        }
      } catch (err) {
        if (userHint) {
          const cached = readLocalCache(userHint.id);
          if (cached) {
            setAccounts(cached.accounts);
            setTransactions(cached.transactions);
            setBrand(cached.brand);
            setManagedUsers(cached.users);
            setSyncQueue(cached.queue);
          }
        }
        showToast(err instanceof Error ? err.message : 'Working offline using cached data.');
      } finally {
        setIsSyncing(false);
      }
    },
    [persistLocal, showToast]
  );

  useEffect(() => {
    fetchBootstrapStatus();
    const savedUid = localStorage.getItem(`${STORAGE_PREFIX}_last_uid`);
    if (token && savedUid) {
      const cached = readLocalCache(savedUid);
      if (cached) {
        setCurrentUser(cached.user);
        setVisibleTabs(cached.visibleTabs);
        setAccounts(cached.accounts);
        setTransactions(cached.transactions);
        setBrand(cached.brand);
        setManagedUsers(cached.users);
        setSyncQueue(cached.queue);
        setActiveTab(cached.visibleTabs[0] || 'overview');
        if (isOnline) {
          syncWithServer(token, cached.queue, cached.user);
        }
      } else if (isOnline) {
        syncWithServer(token, []);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isAdmin = currentUser?.role === 'admin';

  function canViewTab(tabId: string): boolean {
    if (!currentUser) return false;
    if (isAdmin) return true;
    if (tabId === 'manage_users') return false;
    return (currentUser.permissions[tabId] || 'view') !== 'hide';
  }

  function canEditTab(tabId: string): boolean {
    if (!currentUser) return false;
    if (isAdmin) return true;
    if (tabId === 'manage_users') return false;
    return currentUser.permissions[tabId] === 'edit';
  }

  function toggleOnlineMode() {
    const next = !isOnline;
    setIsOnline(next);
    if (next && currentUser && token) {
      syncWithServer(token, syncQueue, currentUser);
    } else if (!next) {
      showToast('Offline Mode active — changes save locally in SQLite cache.');
    }
  }

  async function handleBootstrapAdmin() {
    setAuthError('');
    if (!authName.trim() || !authPhone.trim() || authPassword.length < 6) {
      setAuthError('Enter Admin Name, Phone Number, and Password (min 6 chars).');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await fetch('/api/sandbox/bootstrap-admin/', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({name: authName.trim(), phone: authPhone.trim(), password: authPassword}),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.detail || 'Could not configure admin.');
        return;
      }
      localStorage.setItem(`${STORAGE_PREFIX}_token`, data.access);
      localStorage.setItem(`${STORAGE_PREFIX}_last_uid`, data.user.id);
      setToken(data.access);
      setCurrentUser(data.user);
      setVisibleTabs(data.visibleTabs);
      setAdminConfigured(true);
      setAdminHint(data.user.phone);
      setAuthPassword('');
      await syncWithServer(data.access, []);
    } catch {
      setAuthError('Network error while setting up Admin.');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleLogin() {
    setAuthError('');
    if (!authPhone.trim() || !authPassword) {
      setAuthError('Please enter Phone Number and Password.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await fetch('/api/sandbox/auth/login/', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({phone: authPhone.trim(), password: authPassword}),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.detail || 'Invalid phone number or password.');
        return;
      }
      localStorage.setItem(`${STORAGE_PREFIX}_token`, data.access);
      localStorage.setItem(`${STORAGE_PREFIX}_last_uid`, data.user.id);
      setToken(data.access);
      setCurrentUser(data.user);
      setVisibleTabs(data.visibleTabs);
      setAuthPassword('');
      const cached = readLocalCache(data.user.id);
      const pending = cached?.queue || [];
      setSyncQueue(pending);
      await syncWithServer(data.access, pending, data.user);
    } catch {
      setAuthError('Cannot reach API server. Check connection.');
    } finally {
      setAuthBusy(false);
    }
  }

  function handleLogout() {
    localStorage.removeItem(`${STORAGE_PREFIX}_token`);
    localStorage.removeItem(`${STORAGE_PREFIX}_last_uid`);
    setToken('');
    setCurrentUser(null);
    setDrawerOpen(false);
    setModal({type: 'none'});
    setAuthPhone('');
    setAuthPassword('');
  }

  const effectiveSimDate = brand.simDate || localDate();

  function enqueueAndApply(
    op: SyncQueueItem,
    nextAccounts: LedgerAccount[],
    nextTransactions: LedgerTransaction[],
    nextBrand: BrandConfig = brand
  ) {
    if (!currentUser) return;
    const clonedAccs = nextAccounts.map((a) => ({...a}));
    const clonedTxs = nextTransactions.map((t) => ({...t}));
    recalculateAllBalancesAndSnapshots(clonedAccs, clonedTxs);
    const nextQueue = [...syncQueue, op];

    setAccounts(clonedAccs);
    setTransactions(clonedTxs);
    setBrand(nextBrand);
    setSyncQueue(nextQueue);
    persistLocal(currentUser, visibleTabs, clonedAccs, clonedTxs, nextBrand, managedUsers, nextQueue);

    if (isOnline && token) {
      syncWithServer(token, nextQueue, currentUser);
    } else {
      showToast('Saved offline — queued for automatic sync.');
    }
  }

  function saveAccount(acc: LedgerAccount, isNew: boolean) {
    if (!canEditTab(acc.tab_id)) {
      showToast('View-only tab: editing disabled.');
      return;
    }
    const nextAccs = isNew
      ? [...accounts, acc]
      : accounts.map((a) => (a.id === acc.id ? acc : a));
    const nextTxs = [...transactions];
    if (acc.tab_id === 'employees') {
      processEmployeeCyclesLocally(nextAccs, nextTxs, effectiveSimDate);
    }
    enqueueAndApply(
      {
        clientOpId: generateUid('OP_'),
        entityType: 'account',
        entityId: acc.id,
        action: 'upsert',
        payload: acc as unknown as Record<string, unknown>,
        createdAt: new Date().toISOString(),
      },
      nextAccs,
      nextTxs
    );
  }

  function deleteAccount(acc: LedgerAccount) {
    if (!canEditTab(acc.tab_id)) return;
    const nextAccs = accounts.filter((a) => a.id !== acc.id);
    enqueueAndApply(
      {
        clientOpId: generateUid('OP_'),
        entityType: 'account',
        entityId: acc.id,
        action: 'delete',
        payload: {tab_id: acc.tab_id},
        createdAt: new Date().toISOString(),
      },
      nextAccs,
      transactions
    );
  }

  function recordTransaction(tx: LedgerTransaction): string | null {
    const canFrom = tx.from.tabId === 'external' || canEditTab(tx.from.tabId);
    const canTo = isDeductionOnlyTx(tx) || canEditTab(tx.to.tabId);
    if (!canFrom && !canTo) {
      return 'Access denied: edit permission required on this tab.';
    }
    const nextTxs = [...transactions, {...tx, seq_order: transactions.length + 1}];
    enqueueAndApply(
      {
        clientOpId: generateUid('OP_'),
        entityType: 'transaction',
        entityId: tx.id,
        action: 'upsert',
        payload: tx as unknown as Record<string, unknown>,
        createdAt: new Date().toISOString(),
      },
      accounts,
      nextTxs
    );
    return null;
  }

  function deleteTransaction(tx: LedgerTransaction) {
    const canDel =
      (tx.from.tabId !== 'external' && canEditTab(tx.from.tabId)) || canEditTab(tx.to.tabId);
    if (!canDel) return;
    const nextTxs = transactions.filter((t) => t.id !== tx.id);
    enqueueAndApply(
      {
        clientOpId: generateUid('OP_'),
        entityType: 'transaction',
        entityId: tx.id,
        action: 'delete',
        payload: {},
        createdAt: new Date().toISOString(),
      },
      accounts,
      nextTxs
    );
  }

  async function advanceEmployeeCycle(empId?: string) {
    if (!canEditTab('employees')) return;
    if (isOnline && token) {
      const res = await fetch('/api/sandbox/employees/process-cycles/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({action: 'advance', employeeId: empId}),
      });
      if (res.ok) {
        await syncWithServer(token, syncQueue, currentUser || undefined);
        showToast('Employee salary cycle advanced.');
        return;
      }
    }
    const curSim = effectiveSimDate;
    const emp = empId ? accounts.find((a) => a.id === empId) : undefined;
    const nextSim =
      emp && emp.nextDueDate && emp.nextDueDate > curSim
        ? emp.nextDueDate
        : addCycleDuration(curSim, emp?.durationUnit || 'month', emp?.durationValue || 1, emp?.payDay || null);

    const nextAccs = accounts.map((a) => ({...a}));
    const nextTxs = transactions.map((t) => ({...t}));
    processEmployeeCyclesLocally(nextAccs, nextTxs, nextSim);
    const nextBrand = {...brand, simDate: nextSim};
    enqueueAndApply(
      {
        clientOpId: generateUid('OP_'),
        entityType: 'brand',
        entityId: '1',
        action: 'upsert',
        payload: {simDate: nextSim},
        createdAt: new Date().toISOString(),
      },
      nextAccs,
      nextTxs,
      nextBrand
    );
  }

  async function resetEmployeeSimDate() {
    if (!canEditTab('employees')) return;
    if (isOnline && token) {
      await fetch('/api/sandbox/employees/process-cycles/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({action: 'reset'}),
      });
      await syncWithServer(token, syncQueue, currentUser || undefined);
    } else {
      const nextBrand = {...brand, simDate: ''};
      enqueueAndApply(
        {
          clientOpId: generateUid('OP_'),
          entityType: 'brand',
          entityId: '1',
          action: 'upsert',
          payload: {simDate: ''},
          createdAt: new Date().toISOString(),
        },
        accounts,
        transactions,
        nextBrand
      );
    }
  }

  const navTabs = useMemo(() => {
    const items: Array<{id: string; name: string}> = [];
    if (canViewTab('overview')) items.push({id: 'overview', name: 'Overview'});
    if (canViewTab('history_tree')) items.push({id: 'history_tree', name: 'History Tree'});
    for (const t of BASE_TABS) {
      if (canViewTab(t.id)) items.push({id: t.id, name: t.name});
    }
    if (isAdmin) items.push({id: 'manage_users', name: 'Manage Users'});
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser, isAdmin]);

  const overviewStats = useMemo(() => {
    const net = accounts.reduce(
      (s, a) =>
        s +
        getEffectiveAccountBalance(
          a.tab_id,
          a.id,
          accounts,
          transactions,
          includeExpenses,
          includeCash
        ),
      0
    );
    const neg = accounts.filter(
      (a) =>
        getEffectiveAccountBalance(
          a.tab_id,
          a.id,
          accounts,
          transactions,
          includeExpenses,
          includeCash
        ) < 0
    ).length;
    return {net, neg};
  }, [accounts, transactions, includeExpenses, includeCash]);

  const chartItems = useMemo(() => {
    const palette = [
      '#2563EB',
      '#059669',
      '#D97706',
      '#7C3AED',
      '#0891B2',
      '#DB2777',
      '#16A34A',
      '#EA580C',
    ];
    if (chartScope === 'by_tab') {
      return BASE_TABS.map((t, idx) => {
        const tabAccs = accounts.filter((a) => a.tab_id === t.id);
        const bal = tabAccs.reduce(
          (s, a) =>
            s +
            getEffectiveAccountBalance(
              t.id,
              a.id,
              accounts,
              transactions,
              includeExpenses,
              includeCash
            ),
          0
        );
        return {
          id: t.id,
          name: t.name,
          balance: bal,
          mag: Math.abs(bal),
          color: bal < 0 ? '#DC2626' : palette[idx % palette.length],
        };
      })
        .filter((x) => x.mag > 0)
        .sort((a, b) => b.mag - a.mag);
    }

    return accounts
      .map((a, idx) => {
        const bal = getEffectiveAccountBalance(
          a.tab_id,
          a.id,
          accounts,
          transactions,
          includeExpenses,
          includeCash
        );
        return {
          id: a.id,
          name: a.name,
          balance: bal,
          mag: Math.abs(bal),
          color: bal < 0 ? '#DC2626' : palette[idx % palette.length],
        };
      })
      .filter((x) => {
        if (chartScope === 'cash_tab') {
          const acc = accounts.find((a) => a.id === x.id);
          return acc?.tab_id === 'cash' && x.mag > 0;
        }
        if (chartScope === 'positive') return x.balance > 0;
        if (chartScope === 'negative') return x.balance < 0;
        return x.mag > 0;
      })
      .sort((a, b) => b.mag - a.mag);
  }, [accounts, transactions, chartScope, includeExpenses, includeCash]);

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left: Interactive Flutter Phone Frame */}
      <div className="xl:col-span-5 flex justify-center">
        <div className="w-full max-w-[410px] rounded-[34px] border-[8px] border-slate-900 bg-slate-950 shadow-2xl overflow-hidden flex flex-col h-[760px]">
          {/* Phone Top Speaker / Notch Bar */}
          <div className="bg-slate-900 px-5 pt-2.5 pb-1.5 flex items-center justify-between text-[11px] text-slate-300">
            <span className="font-semibold">Flutter Mobile App</span>
            <span className="w-16 h-1.5 rounded-full bg-slate-700" />
            <span className="font-mono text-[10px]">
              {isOnline ? 'API: 200 OK' : 'SQLCipher'}
            </span>
          </div>

          {!currentUser ? (
            /* LOGIN OR FIRST-TIME ADMIN BOOTSTRAP */
            <div className="flex-1 bg-blue-50 overflow-y-auto p-5 flex items-center justify-center">
              <div className="w-full bg-white rounded-2xl border border-slate-200 shadow-lg p-5 space-y-4">
                <div className="text-center space-y-1">
                  <div className="inline-flex items-center gap-1.5 justify-center flex-wrap">
                    <span className="text-lg font-extrabold text-slate-900">HAJI ALI AKBAR</span>
                    <span className="px-1.5 py-0.5 text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 rounded">
                      enterprises
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    {adminConfigured === false
                      ? 'First-Time Setup: Create your Admin account'
                      : 'Sign in with your Admin or User credentials'}
                  </p>
                </div>

                {adminConfigured === false ? (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Admin Name *
                      </label>
                      <input
                        type="text"
                        value={authName}
                        onChange={(e) => setAuthName(e.target.value)}
                        placeholder="e.g. Haji Ali Akbar"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Admin Phone Number *
                      </label>
                      <input
                        type="text"
                        value={authPhone}
                        onChange={(e) => setAuthPhone(e.target.value)}
                        placeholder="e.g. 03001234567"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Admin Password (min 6 chars) *
                      </label>
                      <div className="relative">
                        <input
                          type={showPass ? 'text' : 'password'}
                          value={authPassword}
                          onChange={(e) => setAuthPassword(e.target.value)}
                          placeholder="Create strong password"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg pr-9 focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPass(!showPass)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 cursor-pointer"
                        >
                          {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                    {authError && (
                      <p className="text-xs font-semibold text-rose-600">{authError}</p>
                    )}
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={handleBootstrapAdmin}
                      className="w-full py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {authBusy ? 'Configuring...' : 'Create Admin & Start App'}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {adminHint && (
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                        Configured Admin Phone: <span className="font-mono font-bold text-slate-900">{adminHint}</span>
                      </div>
                    )}
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Phone Number *
                      </label>
                      <input
                        type="text"
                        value={authPhone}
                        onChange={(e) => setAuthPhone(e.target.value)}
                        placeholder="Enter phone number"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Password *
                      </label>
                      <div className="relative">
                        <input
                          type={showPass ? 'text' : 'password'}
                          value={authPassword}
                          onChange={(e) => setAuthPassword(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleLogin()}
                          placeholder="Enter password"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg pr-9 focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPass(!showPass)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 cursor-pointer"
                        >
                          {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                    {authError && (
                      <p className="text-xs font-semibold text-rose-600">{authError}</p>
                    )}
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={handleLogin}
                      className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {authBusy ? 'Signing In...' : 'Login to Panel'}
                    </button>
                    <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                      Verified via JWT + salted password hash. After login, permitted ledger data caches locally for offline operation.
                    </p>
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* AUTHENTICATED MOBILE SHELL */
            <div className="flex-1 bg-slate-100 flex flex-col relative overflow-hidden">
              {/* AppBar */}
              <div className="bg-slate-900 text-white px-3 py-2.5 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(true)}
                    className="p-1.5 rounded-lg hover:bg-slate-800 cursor-pointer"
                    aria-label="Open menu"
                  >
                    <Menu className="w-4 h-4" />
                  </button>
                  <span className="text-xs font-extrabold truncate">
                    HAJI ALI AKBAR
                  </span>
                </div>
                <button
                  type="button"
                  onClick={toggleOnlineMode}
                  className={`px-2.5 py-1 rounded-md text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-colors shrink-0 ${
                    isOnline ? 'bg-emerald-700 hover:bg-emerald-600' : 'bg-rose-800 hover:bg-rose-700'
                  }`}
                >
                  {isSyncing ? (
                    <RefreshCw className="w-3 h-3 animate-spin" />
                  ) : isOnline ? (
                    <Cloud className="w-3 h-3" />
                  ) : (
                    <CloudOff className="w-3 h-3" />
                  )}
                  {isSyncing
                    ? 'Syncing'
                    : isOnline
                      ? syncQueue.length > 0
                        ? `Sync (${syncQueue.length})`
                        : 'Online'
                      : `Offline (${syncQueue.length})`}
                </button>
              </div>

              {/* View-Only Banner */}
              {!isAdmin && activeTab !== 'manage_users' && !canEditTab(activeTab) && (
                <div className="bg-rose-50 border-b border-rose-200 px-3 py-2 text-[11px] font-semibold text-rose-800 shrink-0">
                  View-Only Access: Admin allowed you to see "{tabDisplayName(activeTab)}" only. Editing is disabled.
                </div>
              )}

              {/* Toast Banner */}
              {toast && (
                <div className="bg-slate-800 text-white px-3 py-2 text-[11px] font-medium flex items-center justify-between shrink-0">
                  <span>{toast}</span>
                  <button type="button" onClick={() => setToast('')} className="cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Screen Body */}
              <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
                {activeTab === 'overview' && canViewTab('overview') && (
                  <OverviewView
                    accounts={accounts}
                    transactions={transactions}
                    overviewStats={overviewStats}
                    chartScope={chartScope}
                    setChartScope={setChartScope}
                    includeExpenses={includeExpenses}
                    setIncludeExpenses={setIncludeExpenses}
                    includeCash={includeCash}
                    setIncludeCash={setIncludeCash}
                    chartItems={chartItems}
                    canEdit={canEditTab('overview')}
                    onSendMoney={() => setModal({type: 'send'})}
                    onOpenHistory={(tabId, accId) => setModal({type: 'history', tabId, accountId: accId})}
                  />
                )}

                {activeTab === 'history_tree' && canViewTab('history_tree') && (
                  <HistoryTreeView
                    accounts={accounts}
                    transactions={transactions}
                    onOpenTranscript={(tx) => setModal({type: 'transcript', tx})}
                  />
                )}

                {activeTab === 'manage_users' && isAdmin && (
                  <ManageUsersView
                    token={token}
                    users={managedUsers}
                    isOnline={isOnline}
                    onRefresh={() => syncWithServer(token, syncQueue, currentUser)}
                    onNotify={showToast}
                  />
                )}

                {BASE_TABS.some((t) => t.id === activeTab) && canViewTab(activeTab) && (
                  <AccountTabView
                    tab={BASE_TABS.find((t) => t.id === activeTab)!}
                    accounts={accounts}
                    transactions={transactions}
                    canEdit={canEditTab(activeTab)}
                    effectiveSimDate={effectiveSimDate}
                    hasSimOverride={Boolean(brand.simDate)}
                    onAddAccount={() =>
                      setModal(
                        activeTab === 'employees'
                          ? {type: 'employee'}
                          : {type: 'account', tabId: activeTab}
                      )
                    }
                    onEditAccount={(acc) =>
                      setModal(
                        activeTab === 'employees'
                          ? {type: 'employee', existing: acc}
                          : {type: 'account', tabId: activeTab, existing: acc}
                      )
                    }
                    onDeleteAccount={deleteAccount}
                    onSendMoney={(fromAcc) => setModal({type: 'send', fromTab: activeTab, fromAcc})}
                    onOpenHistory={(accountId) => setModal({type: 'history', tabId: activeTab, accountId})}
                    onSpecialAction={(actionModal) => setModal(actionModal)}
                    onAdvanceCycle={advanceEmployeeCycle}
                    onResetSimDate={resetEmployeeSimDate}
                    onToggleEmpActive={(emp) =>
                      saveAccount({...emp, active: !emp.active}, false)
                    }
                  />
                )}
              </div>

              {/* Navigation Drawer Overlay */}
              {drawerOpen && (
                <div className="absolute inset-0 z-30 flex">
                  <div className="w-64 bg-slate-900 text-white h-full flex flex-col shadow-2xl">
                    <div className="p-3.5 border-b border-slate-800 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-xs font-extrabold">HAJI ALI AKBAR</div>
                          <div className="text-[10px] text-slate-400">Smart Ledger &amp; Transcripts</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setDrawerOpen(false)}
                          className="p-1 text-slate-400 hover:text-white cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="bg-slate-800/80 border border-slate-700 rounded-lg p-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold truncate">
                            {currentUser.name} ({currentUser.phone})
                          </div>
                          <div
                            className={`text-[10px] font-extrabold ${
                              isAdmin ? 'text-blue-300' : 'text-emerald-300'
                            }`}
                          >
                            {isAdmin ? 'ADMIN · FULL ACCESS' : 'USER · RBAC SCOPED'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleLogout}
                          className="p-1.5 rounded bg-slate-700 hover:bg-rose-700 text-white cursor-pointer"
                          title="Logout"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex-1 overflow-y-auto p-2 space-y-1">
                      {navTabs.map((t) => {
                        const selected = activeTab === t.id;
                        const perm = isAdmin ? 'edit' : currentUser.permissions[t.id] || 'view';
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => {
                              setActiveTab(t.id);
                              setDrawerOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between cursor-pointer ${
                              selected
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-300 hover:bg-slate-800'
                            }`}
                          >
                            <span>{t.name}</span>
                            {!isAdmin && perm === 'view' && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-amber-300">
                                View
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div
                    className="flex-1 bg-black/50"
                    onClick={() => setDrawerOpen(false)}
                  />
                </div>
              )}

              {/* Modals Inside Mobile Frame */}
              {modal.type !== 'none' && (
                <MobileModalHost
                  modal={modal}
                  setModal={setModal}
                  accounts={accounts}
                  transactions={transactions}
                  effectiveSimDate={effectiveSimDate}
                  canEditTab={canEditTab}
                  onSaveAccount={saveAccount}
                  onRecordTx={recordTransaction}
                  onDeleteTx={deleteTransaction}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right: Walkthrough & Live Controls */}
      <div className="xl:col-span-7 space-y-4">
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Interactive Flutter + Django Runtime Sandbox
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Test the exact mobile workflow, offline local caching, automatic sync queue, and Admin RBAC against the live SQLite API backend.
              </p>
            </div>
            {currentUser && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={toggleOnlineMode}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 cursor-pointer border ${
                    isOnline
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                      : 'bg-rose-50 border-rose-200 text-rose-800 hover:bg-rose-100'
                  }`}
                >
                  {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                  {isOnline ? 'Connected (Tap to Test Offline)' : 'Disconnected (Tap to Sync Online)'}
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (!token) return;
                      await fetch('/api/sandbox/reset/', {
                        method: 'POST',
                        headers: {Authorization: `Bearer ${token}`},
                      });
                      setSyncQueue([]);
                      await syncWithServer(token, []);
                      showToast('Sandbox sample accounts restored.');
                    }}
                    className="px-3 py-1.5 rounded-md text-xs font-semibold bg-slate-100 border border-slate-300 text-slate-700 hover:bg-slate-200 flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset Data
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Shield className="w-4 h-4 text-blue-700" />
                1. Test Admin &amp; User RBAC
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Create your Admin account on the phone screen, open the menu (top-left), and choose <strong>Manage Users</strong>. Add a user with Name, Phone, Password, and assign <strong>Hide / View / Edit</strong> per tab, then log in as that user.
              </p>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <RefreshCw className="w-4 h-4 text-emerald-700" />
                2. Test Offline Mode &amp; Auto-Sync
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Tap <strong>Online</strong> in the phone header to go <strong>Offline</strong>. Add accounts or send money—balances calculate locally and queue up. Tap <strong>Offline (N)</strong> to go online and push to SQLite.
              </p>
            </div>
          </div>

          {currentUser && (
            <div className="grid grid-cols-3 gap-3 pt-1">
              <div className="p-3 rounded-lg border border-slate-200 bg-white">
                <div className="text-[11px] text-slate-500">Logged In Role</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">
                  {isAdmin ? 'Admin (Full)' : `${currentUser.name}`}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 bg-white">
                <div className="text-[11px] text-slate-500">Permitted Tabs</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">
                  {navTabs.length} visible
                </div>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 bg-white">
                <div className="text-[11px] text-slate-500">Offline Sync Queue</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">
                  {syncQueue.length} pending op(s)
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-xs text-amber-950 space-y-1.5">
          <div className="font-bold flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5" />
            Running the Full Native Flutter APK &amp; Django Server Locally
          </div>
          <p className="leading-relaxed">
            This cloud preview runs inside a Node.js container (which does not include the Flutter SDK or Python pip). This interactive phone uses the exact ported business engine and talks to a live SQLite + AES-256-GCM + RBAC backend mirroring your Django endpoints. Download the ZIP bundles in <strong>Source &amp; Downloads</strong> to run <code className="font-mono bg-amber-100 px-1 rounded">python manage.py runserver</code> and <code className="font-mono bg-amber-100 px-1 rounded">flutter run</code> natively on your machine.
          </p>
        </div>
      </div>
    </div>
  );
}

// =========================================================================
// Subviews inside Phone Frame
// =========================================================================

function OverviewView({
  accounts,
  transactions,
  overviewStats,
  chartScope,
  setChartScope,
  includeExpenses,
  setIncludeExpenses,
  includeCash,
  setIncludeCash,
  chartItems,
  canEdit,
  onSendMoney,
  onOpenHistory,
}: {
  accounts: LedgerAccount[];
  transactions: LedgerTransaction[];
  overviewStats: {net: number; neg: number};
  chartScope: 'all_accounts' | 'by_tab' | 'cash_tab' | 'positive' | 'negative';
  setChartScope: (v: 'all_accounts' | 'by_tab' | 'cash_tab' | 'positive' | 'negative') => void;
  includeExpenses: boolean;
  setIncludeExpenses: (v: boolean) => void;
  includeCash: boolean;
  setIncludeCash: (v: boolean) => void;
  chartItems: Array<{id: string; name: string; balance: number; mag: number; color: string}>;
  canEdit: boolean;
  onSendMoney: () => void;
  onOpenHistory: (tabId?: string, accId?: string) => void;
}) {
  const maxMag = chartItems.length > 0 ? Math.max(...chartItems.map((x) => x.mag)) : 1;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-[10px] font-bold text-blue-600">DASHBOARD / OVERVIEW</div>
          <div className="text-base font-extrabold text-slate-900">Smart Ledger</div>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={onSendMoney}
            className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            Send Money
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="bg-white rounded-xl border border-slate-200 p-2.5">
          <div className="text-[9px] font-bold text-slate-500">ACCOUNTS</div>
          <div className="text-base font-extrabold text-slate-900">{accounts.length}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-2.5">
          <div className="text-[9px] font-bold text-slate-500">TRANSACTIONS</div>
          <div className="text-base font-extrabold text-slate-900">{transactions.length}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-2.5">
          <div className="text-[9px] font-bold text-slate-500">NEGATIVE ACCS</div>
          <div className="text-base font-extrabold text-rose-600">{overviewStats.neg}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-2.5">
          <div className="text-[9px] font-bold text-slate-500">NET BALANCE</div>
          <div className="text-base font-extrabold text-emerald-700">{fmt(overviewStats.net)}</div>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-2">
        <div className="flex flex-wrap gap-1">
          {(
            [
              {id: 'all_accounts', label: 'All Accounts'},
              {id: 'by_tab', label: 'All Tabs'},
              {id: 'cash_tab', label: 'Cash'},
              {id: 'positive', label: 'Positive'},
              {id: 'negative', label: 'Negative'},
            ] as const
          ).map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setChartScope(s.id)}
              className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer ${
                chartScope === s.id ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setIncludeExpenses(!includeExpenses)}
            className={`px-2 py-1 rounded text-[10px] font-bold border cursor-pointer ${
              includeExpenses
                ? 'bg-rose-50 border-rose-300 text-rose-800'
                : 'bg-slate-50 border-slate-200 text-slate-600'
            }`}
          >
            Expenses: {includeExpenses ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            onClick={() => setIncludeCash(!includeCash)}
            className={`px-2 py-1 rounded text-[10px] font-bold border cursor-pointer ${
              includeCash
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                : 'bg-slate-50 border-slate-200 text-slate-600'
            }`}
          >
            Cash: {includeCash ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-2.5">
        <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
          <PieChart className="w-3.5 h-3.5 text-blue-600" />
          Balance Distribution
        </div>
        {chartItems.length === 0 ? (
          <p className="text-xs text-slate-500">No non-zero balances in current filter.</p>
        ) : (
          <div className="space-y-2">
            {chartItems.slice(0, 7).map((it) => (
              <div key={it.id} className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="font-semibold text-slate-800 truncate pr-2">{it.name}</span>
                  <span
                    className={`font-bold shrink-0 ${
                      it.balance < 0 ? 'text-rose-600' : 'text-emerald-700'
                    }`}
                  >
                    {it.balance < 0 ? '-' : '+'}
                    {fmt(it.mag)}
                  </span>
                </div>
                <div className="h-1.5 rounded bg-slate-100 overflow-hidden">
                  <div
                    className="h-full rounded"
                    style={{
                      width: `${Math.max(4, (it.mag / maxMag) * 100)}%`,
                      backgroundColor: it.color,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => onOpenHistory()}
        className="w-full bg-white rounded-xl border border-slate-200 p-3 flex items-center justify-between hover:bg-slate-50 cursor-pointer"
      >
        <div className="flex items-center gap-2.5 text-left">
          <div className="p-2 rounded-lg bg-blue-50 text-blue-700">
            <History className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xs font-bold text-slate-900">Master History &amp; Transcripts</div>
            <div className="text-[10px] text-slate-500">{transactions.length} records</div>
          </div>
        </div>
        <ArrowRight className="w-4 h-4 text-slate-400" />
      </button>
    </div>
  );
}

function HistoryTreeView({
  accounts,
  transactions,
  onOpenTranscript,
}: {
  accounts: LedgerAccount[];
  transactions: LedgerTransaction[];
  onOpenTranscript: (tx: LedgerTransaction) => void;
}) {
  return (
    <div className="space-y-3">
      <div>
        <div className="text-[10px] font-bold text-blue-600">VISUAL LEDGER TREE</div>
        <div className="text-base font-extrabold text-slate-900 flex items-center gap-1.5">
          <Network className="w-4 h-4 text-blue-600" />
          History Tree
        </div>
      </div>

      <div className="space-y-2">
        {BASE_TABS.map((t) => {
          const tabAccs = accounts.filter((a) => a.tab_id === t.id);
          if (tabAccs.length === 0) return null;
          return (
            <div key={t.id} className="bg-white rounded-xl border border-slate-200 p-3 space-y-2">
              <div className="text-xs font-extrabold text-slate-900 border-b border-slate-100 pb-1">
                {t.name}
              </div>
              {tabAccs.map((a) => {
                const bal = getAccountBalance(t.id, a.id, accounts, transactions);
                const accTxs = transactions
                  .filter(
                    (tx) =>
                      (tx.from.tabId === t.id && tx.from.accountId === a.id) ||
                      (tx.to.tabId === t.id && tx.to.accountId === a.id)
                  )
                  .slice(-4)
                  .reverse();
                return (
                  <div key={a.id} className="pl-2.5 border-l-2 border-blue-200 space-y-1">
                    <div className="flex justify-between text-xs font-bold">
                      <span>{a.name}</span>
                      <span className={bal < 0 ? 'text-rose-600' : 'text-emerald-700'}>
                        {fmt(bal)}
                      </span>
                    </div>
                    {accTxs.map((tx) => (
                      <button
                        key={tx.id}
                        type="button"
                        onClick={() => onOpenTranscript(tx)}
                        className="w-full text-left text-[10px] bg-slate-50 hover:bg-blue-50 px-2 py-1 rounded border border-slate-200 flex justify-between cursor-pointer"
                      >
                        <span className="truncate pr-2">
                          {tx.date} · {tx.fromName} → {tx.toName}
                        </span>
                        <span className="font-bold shrink-0">{fmt(txSentAmount(tx))}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AccountTabView({
  tab,
  accounts,
  transactions,
  canEdit,
  effectiveSimDate,
  hasSimOverride,
  onAddAccount,
  onEditAccount,
  onDeleteAccount,
  onSendMoney,
  onOpenHistory,
  onSpecialAction,
  onAdvanceCycle,
  onResetSimDate,
  onToggleEmpActive,
}: {
  tab: {id: string; name: string};
  accounts: LedgerAccount[];
  transactions: LedgerTransaction[];
  canEdit: boolean;
  effectiveSimDate: string;
  hasSimOverride: boolean;
  onAddAccount: () => void;
  onEditAccount: (acc: LedgerAccount) => void;
  onDeleteAccount: (acc: LedgerAccount) => void;
  onSendMoney: (accId?: string) => void;
  onOpenHistory: (accId?: string) => void;
  onSpecialAction: (m: ModalState) => void;
  onAdvanceCycle: (empId?: string) => void;
  onResetSimDate: () => void;
  onToggleEmpActive: (emp: LedgerAccount) => void;
}) {
  const isEmp = tab.id === 'employees';
  const tabAccs = accounts.filter((a) => a.tab_id === tab.id);
  const ordered = isEmp
    ? [...tabAccs.filter((e) => e.active), ...tabAccs.filter((e) => !e.active)]
    : tabAccs;

  const totalBal = tabAccs.reduce(
    (s, x) => s + getAccountBalance(tab.id, x.id, accounts, transactions),
    0
  );

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[10px] font-bold text-blue-600">TAB / {tab.name.toUpperCase()}</div>
          <div className="text-base font-extrabold text-slate-900">{tab.name}</div>
        </div>
        {canEdit && (
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={onAddAccount}
              className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-[11px] font-bold text-slate-800 cursor-pointer"
            >
              + {isEmp ? 'Employee' : 'Account'}
            </button>
            {!isEmp && (
              <button
                type="button"
                onClick={() => onSendMoney()}
                className="px-2.5 py-1.5 rounded-lg bg-blue-600 text-white text-[11px] font-bold cursor-pointer"
              >
                Send
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="bg-white rounded-xl border border-slate-200 p-2.5">
          <div className="text-[9px] font-bold text-slate-500">ACCOUNTS</div>
          <div className="text-sm font-extrabold">{tabAccs.length}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-2.5">
          <div className="text-[9px] font-bold text-slate-500">
            {tab.id === 'commission' ? 'MY AMOUNT' : 'TAB BALANCE'}
          </div>
          <div
            className={`text-sm font-extrabold ${
              totalBal < 0 ? 'text-rose-600' : 'text-emerald-700'
            }`}
          >
            {fmt(totalBal)}
          </div>
        </div>
      </div>

      {isEmp && canEdit && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-2.5 flex items-center justify-between gap-2">
          <div>
            <div className="text-[11px] font-bold text-blue-900">
              Active Salary Date: {effectiveSimDate}
            </div>
            <div className="text-[10px] text-blue-700">Advance cycle to test salary accruals</div>
          </div>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => onAdvanceCycle()}
              className="px-2 py-1 rounded bg-blue-600 text-white text-[10px] font-bold cursor-pointer"
            >
              Next Month →
            </button>
            {hasSimOverride && (
              <button
                type="button"
                onClick={onResetSimDate}
                className="px-2 py-1 rounded bg-white border border-blue-300 text-blue-800 text-[10px] font-bold cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => onOpenHistory()}
        className="w-full bg-white rounded-xl border border-slate-200 p-2.5 flex items-center justify-between text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
      >
        <span className="flex items-center gap-1.5">
          <FileText className="w-3.5 h-3.5 text-blue-600" />
          {tab.name} — History &amp; Transcripts
        </span>
        <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
      </button>

      {ordered.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-5 text-center text-xs text-slate-500">
          No accounts in {tab.name} yet.
        </div>
      ) : (
        ordered.map((acc) => {
          const bal = getAccountBalance(tab.id, acc.id, accounts, transactions);
          const empSum = isEmp ? getEmployeeSummary(acc, accounts, transactions) : null;
          return (
            <div
              key={acc.id}
              className={`bg-white rounded-xl border p-3 space-y-2.5 ${
                isEmp && !acc.active ? 'border-slate-300 opacity-75' : 'border-slate-200'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-extrabold text-slate-900">{acc.name}</div>
                  {isEmp ? (
                    <div className="text-[10px] text-slate-500">
                      Salary: {fmt(acc.monthlySalary)} ·{' '}
                      {acc.active ? `Next: ${acc.nextDueDate}` : 'Deactivated'}
                      {empSum && empSum.advanceSaved > 0 && ` · Advance: +${fmt(empSum.advanceSaved)}`}
                    </div>
                  ) : (
                    <div className="text-[10px] text-slate-500">
                      {tab.id === 'commission' ? 'Transferable My Money' : 'Account Ledger'}
                    </div>
                  )}
                </div>
                <div
                  className={`text-base font-extrabold ${
                    bal < 0 ? 'text-rose-600' : 'text-emerald-700'
                  }`}
                >
                  {fmt(bal)}
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-100">
                {canEdit && !isEmp && (
                  <button
                    type="button"
                    onClick={() => onSendMoney(acc.id)}
                    className="px-2 py-1 rounded bg-slate-900 text-white text-[10px] font-bold cursor-pointer"
                  >
                    Send Money
                  </button>
                )}
                {canEdit && tab.id === 'cash' && (
                  <>
                    <button
                      type="button"
                      onClick={() => onSpecialAction({type: 'cash_add', acc})}
                      className="px-2 py-1 rounded bg-emerald-600 text-white text-[10px] font-bold cursor-pointer"
                    >
                      add
                    </button>
                    <button
                      type="button"
                      onClick={() => onSpecialAction({type: 'cash_consumed', acc})}
                      className="px-2 py-1 rounded bg-rose-600 text-white text-[10px] font-bold cursor-pointer"
                    >
                      consumed
                    </button>
                  </>
                )}
                {canEdit && tab.id === 'commission' && (
                  <button
                    type="button"
                    onClick={() => onSpecialAction({type: 'comm_cash', acc})}
                    className="px-2 py-1 rounded bg-rose-600 text-white text-[10px] font-bold cursor-pointer"
                  >
                    cash
                  </button>
                )}
                {canEdit && tab.id === 'parties' && (
                  <button
                    type="button"
                    onClick={() => onSpecialAction({type: 'party_add', acc})}
                    className="px-2 py-1 rounded bg-emerald-600 text-white text-[10px] font-bold cursor-pointer"
                  >
                    add
                  </button>
                )}
                {canEdit && tab.id === 'waste' && (
                  <button
                    type="button"
                    onClick={() => onSpecialAction({type: 'offals', acc})}
                    className="px-2 py-1 rounded bg-emerald-600 text-white text-[10px] font-bold cursor-pointer"
                  >
                    offals
                  </button>
                )}
                {canEdit && tab.id === 'company' && (
                  <button
                    type="button"
                    onClick={() => onSpecialAction({type: 'company', acc})}
                    className="px-2 py-1 rounded bg-rose-600 text-white text-[10px] font-bold cursor-pointer"
                  >
                    process
                  </button>
                )}
                {canEdit && tab.id === 'supplier' && (
                  <button
                    type="button"
                    onClick={() => onSpecialAction({type: 'meat', acc})}
                    className="px-2 py-1 rounded bg-rose-600 text-white text-[10px] font-bold cursor-pointer"
                  >
                    Send Meat
                  </button>
                )}
                {canEdit && (tab.id === 'transport' || tab.id === 'clearing') && (
                  <button
                    type="button"
                    onClick={() => onSpecialAction({type: 'vehicle', acc, tabId: tab.id})}
                    className="px-2 py-1 rounded bg-rose-600 text-white text-[10px] font-bold cursor-pointer"
                  >
                    Send to Vehicle
                  </button>
                )}
                {canEdit && isEmp && (
                  <>
                    {acc.active && (
                      <>
                        <button
                          type="button"
                          onClick={() => onSpecialAction({type: 'pay_emp', emp: acc})}
                          className="px-2 py-1 rounded bg-emerald-600 text-white text-[10px] font-bold cursor-pointer"
                        >
                          Pay Salary
                        </button>
                        <button
                          type="button"
                          onClick={() => onAdvanceCycle(acc.id)}
                          className="px-2 py-1 rounded border border-slate-300 text-[10px] font-bold cursor-pointer"
                        >
                          Complete Month →
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => onToggleEmpActive(acc)}
                      className="px-2 py-1 rounded border border-slate-300 text-[10px] font-bold cursor-pointer"
                    >
                      {acc.active ? 'Deactivate' : 'Activate'}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => onOpenHistory(acc.id)}
                  className="px-2 py-1 rounded border border-slate-300 text-[10px] font-bold cursor-pointer"
                >
                  Open Table
                </button>
                {canEdit && (
                  <>
                    <button
                      type="button"
                      onClick={() => onEditAccount(acc)}
                      className="px-2 py-1 rounded text-blue-700 text-[10px] font-bold cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteAccount(acc)}
                      className="px-2 py-1 rounded text-rose-700 text-[10px] font-bold cursor-pointer"
                    >
                      Del
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

function ManageUsersView({
  token,
  users,
  isOnline,
  onRefresh,
  onNotify,
}: {
  token: string;
  users: SandboxUser[];
  isOnline: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (m: string) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [perms, setPerms] = useState<Record<string, PermissionLevel>>(() =>
    Object.fromEntries(CONTROLLABLE_TABS.map((t) => [t.id, 'view']))
  );
  const [saving, setSaving] = useState(false);

  function setAll(p: PermissionLevel) {
    setPerms(Object.fromEntries(CONTROLLABLE_TABS.map((t) => [t.id, p])));
  }

  function startEdit(u: SandboxUser) {
    setEditingId(u.id);
    setName(u.name);
    setPhone(u.phone);
    setPassword('');
    setPerms(
      Object.fromEntries(
        CONTROLLABLE_TABS.map((t) => [t.id, (u.permissions[t.id] || 'view') as PermissionLevel])
      )
    );
  }

  function cancelEdit() {
    setEditingId(null);
    setName('');
    setPhone('');
    setPassword('');
    setAll('view');
  }

  async function saveUser() {
    if (!isOnline) {
      onNotify('Go Online to create or modify user credentials.');
      return;
    }
    if (!name.trim() || !phone.trim()) {
      onNotify('Name and Phone Number are required.');
      return;
    }
    if (!editingId && password.length < 6) {
      onNotify('Password (min 6 chars) is required for new users.');
      return;
    }
    setSaving(true);
    try {
      const url = editingId ? `/api/sandbox/users/${editingId}/` : '/api/sandbox/users/';
      const method = editingId ? 'PATCH' : 'POST';
      const body: Record<string, unknown> = {
        name: name.trim(),
        phone: phone.trim(),
        permissions: perms,
      };
      if (password) body.password = password;
      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.detail || 'Could not save user.');
        return;
      }
      cancelEdit();
      await onRefresh();
      onNotify('User & RBAC permissions saved!');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(id: string) {
    if (!isOnline) return;
    await fetch(`/api/sandbox/users/${id}/toggle-active/`, {
      method: 'POST',
      headers: {Authorization: `Bearer ${token}`},
    });
    await onRefresh();
  }

  async function deleteUser(id: string) {
    if (!isOnline) return;
    await fetch(`/api/sandbox/users/${id}/`, {
      method: 'DELETE',
      headers: {Authorization: `Bearer ${token}`},
    });
    await onRefresh();
  }

  return (
    <div className="space-y-3">
      <div>
        <div className="text-[10px] font-bold text-blue-600">ADMINISTRATION / MANAGE USERS</div>
        <div className="text-base font-extrabold text-slate-900 flex items-center gap-1.5">
          <Users className="w-4 h-4 text-blue-600" />
          Manage Users &amp; Tab Permissions
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="text-xs font-extrabold text-slate-900">
            {editingId ? 'Edit User Access' : 'Create User Account'}
          </div>
          {editingId && (
            <button type="button" onClick={cancelEdit} className="text-[11px] text-blue-700 font-bold cursor-pointer">
              Cancel
            </button>
          )}
        </div>
        <div className="flex gap-1.5">
          <button type="button" onClick={() => setAll('edit')} className="px-2 py-1 rounded border border-slate-300 text-[10px] font-bold cursor-pointer">
            All: Edit
          </button>
          <button type="button" onClick={() => setAll('view')} className="px-2 py-1 rounded border border-slate-300 text-[10px] font-bold cursor-pointer">
            All: View
          </button>
          <button type="button" onClick={() => setAll('hide')} className="px-2 py-1 rounded border border-slate-300 text-[10px] font-bold cursor-pointer">
            All: Hide
          </button>
        </div>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="User Name *"
          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
        />
        <input
          type="text"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="Phone Number *"
          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
        />
        <input
          type="text"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={editingId ? 'New Password (blank keeps current)' : 'Password (min 6 chars) *'}
          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
        />

        <div className="space-y-1.5 pt-1">
          <div className="text-[10px] font-bold text-slate-600">TAB PERMISSIONS</div>
          {CONTROLLABLE_TABS.map((t) => (
            <div key={t.id} className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-slate-800 truncate">{t.name}</span>
              <div className="flex border border-slate-300 rounded overflow-hidden shrink-0">
                {(['hide', 'view', 'edit'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setPerms({...perms, [t.id]: lvl})}
                    className={`px-2 py-0.5 text-[10px] font-bold capitalize cursor-pointer ${
                      perms[t.id] === lvl
                        ? lvl === 'hide'
                          ? 'bg-rose-600 text-white'
                          : lvl === 'view'
                            ? 'bg-blue-600 text-white'
                            : 'bg-emerald-600 text-white'
                        : 'bg-white text-slate-600'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={saveUser}
          className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
        >
          {editingId ? 'Update User & Access' : '+ Create User Account'}
        </button>
      </div>

      <div className="space-y-2">
        <div className="text-xs font-extrabold text-slate-800">
          Created Users ({users.length})
        </div>
        {users.map((u) => (
          <div key={u.id} className="bg-white rounded-xl border border-slate-200 p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-extrabold text-slate-900">{u.name}</div>
                <div className="text-[10px] text-slate-500">Phone: {u.phone}</div>
              </div>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                  u.active ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                }`}
              >
                {u.active ? 'Active' : 'Disabled'}
              </span>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => startEdit(u)}
                className="px-2 py-1 rounded bg-blue-600 text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Edit3 className="w-3 h-3" /> Edit
              </button>
              <button
                type="button"
                onClick={() => toggleActive(u.id)}
                className="px-2 py-1 rounded border border-slate-300 text-[10px] font-bold cursor-pointer"
              >
                {u.active ? 'Disable' : 'Enable'}
              </button>
              <button
                type="button"
                onClick={() => deleteUser(u.id)}
                className="px-2 py-1 rounded text-rose-700 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" /> Delete
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// =========================================================================
// Mobile Modals (Send Money, Special Calculators, Transcript, History)
// =========================================================================

function MobileModalHost({
  modal,
  setModal,
  accounts,
  transactions,
  effectiveSimDate,
  canEditTab,
  onSaveAccount,
  onRecordTx,
  onDeleteTx,
}: {
  modal: ModalState;
  setModal: (m: ModalState) => void;
  accounts: LedgerAccount[];
  transactions: LedgerTransaction[];
  effectiveSimDate: string;
  canEditTab: (tabId: string) => boolean;
  onSaveAccount: (acc: LedgerAccount, isNew: boolean) => void;
  onRecordTx: (tx: LedgerTransaction) => string | null;
  onDeleteTx: (tx: LedgerTransaction) => void;
}) {
  const [f1, setF1] = useState('');
  const [f2, setF2] = useState('');
  const [f3, setF3] = useState('');
  const [f4, setF4] = useState('');
  const [f5, setF5] = useState('');
  const [fromTab, setFromTab] = useState('parties');
  const [fromAcc, setFromAcc] = useState('');
  const [toTab, setToTab] = useState('cash');
  const [toAcc, setToAcc] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    setErr('');
    if (modal.type === 'account') {
      setF1(modal.existing?.name || '');
      setF2(modal.existing ? String(modal.existing.opening) : '0');
    } else if (modal.type === 'employee') {
      setF1(modal.existing?.name || '');
      setF2(modal.existing ? String(modal.existing.monthlySalary) : '');
      setF3(modal.existing?.startDate || effectiveSimDate);
      setF4(String(modal.existing?.payDay || new Date().getDate()));
      setF5('upcoming');
    } else if (modal.type === 'send') {
      const ft = modal.fromTab || 'saraf';
      setFromTab(ft);
      setFromAcc(modal.fromAcc || accounts.find((a) => a.tab_id === ft)?.id || '');
      setToTab('cash');
      setToAcc(accounts.find((a) => a.tab_id === 'cash')?.id || '');
      setF1('');
      setF2('');
      setF3(localDate());
      setF4('');
    } else if (modal.type === 'pay_emp') {
      const sum = getEmployeeSummary(modal.emp, accounts, transactions);
      setFromTab('cash');
      setFromAcc(accounts.find((a) => a.tab_id === 'cash')?.id || '');
      setF1(String(sum.salaryOwed > 0 ? sum.salaryOwed : sum.monthlySalary));
      setF2('');
    } else if (modal.type === 'comm_cash') {
      setToAcc(accounts.find((a) => a.tab_id === 'cash')?.id || '');
      setF1('');
      setF2('');
    } else {
      setF1('');
      setF2('');
      setF3('');
      setF4('');
      setF5('');
    }
  }, [modal, accounts, transactions, effectiveSimDate]);

  if (modal.type === 'none') return null;

  return (
    <div className="absolute inset-0 z-40 bg-black/50 flex items-end sm:items-center justify-center p-2">
      <div className="w-full max-h-[90%] bg-white rounded-2xl shadow-2xl overflow-y-auto p-4 space-y-3">
        {modal.type === 'account' && (
          <>
            <div className="text-sm font-extrabold">
              {modal.existing ? `Edit ${modal.existing.name}` : `Add ${tabDisplayName(modal.tabId)} Account`}
            </div>
            <input
              type="text"
              value={f1}
              onChange={(e) => setF1(e.target.value)}
              placeholder="Account Name *"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
            {(modal.tabId !== 'parties' || modal.existing) && (
              <input
                type="number"
                value={f2}
                onChange={(e) => setF2(e.target.value)}
                placeholder="Opening Balance"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setModal({type: 'none'})} className="px-3 py-1.5 text-xs font-bold text-slate-600 cursor-pointer">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!f1.trim()) return;
                  const opening = Number(f2 || 0);
                  onSaveAccount(
                    modal.existing
                      ? {...modal.existing, name: f1.trim(), opening}
                      : {
                          id: generateUid(),
                          tab_id: modal.tabId,
                          name: f1.trim(),
                          opening: modal.tabId === 'parties' ? 0 : opening,
                          active: true,
                          monthlySalary: 0,
                          startDate: '',
                          payDay: null,
                          durationUnit: 'month',
                          durationValue: 1,
                          nextDueDate: '',
                          cyclesCompleted: 0,
                          lastAccruedDate: '',
                          deactivatedDate: '',
                          reactivatedDate: '',
                        },
                    !modal.existing
                  );
                  setModal({type: 'none'});
                }}
                className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold cursor-pointer"
              >
                Save
              </button>
            </div>
          </>
        )}

        {modal.type === 'employee' && (
          <>
            <div className="text-sm font-extrabold">
              {modal.existing ? `Edit ${modal.existing.name}` : 'Add Employee'}
            </div>
            <input type="text" value={f1} onChange={(e) => setF1(e.target.value)} placeholder="Employee Name *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            <input type="number" value={f2} onChange={(e) => setF2(e.target.value)} placeholder="Monthly Salary *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            <input type="text" value={f3} onChange={(e) => setF3(e.target.value)} placeholder="Start Date YYYY-MM-DD" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            {!modal.existing && (
              <select value={f5} onChange={(e) => setF5(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg">
                <option value="upcoming">Starts Active</option>
                <option value="due_now">First Month Due Immediately</option>
              </select>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setModal({type: 'none'})} className="px-3 py-1.5 text-xs font-bold text-slate-600 cursor-pointer">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const sal = Number(f2 || 0);
                  if (!f1.trim() || sal <= 0) return;
                  const start = f3.trim() || effectiveSimDate;
                  const payDay = Math.max(1, Math.min(31, Number(f4 || 1)));
                  const nextDue =
                    f5 === 'due_now' ? start : addCycleDuration(start, 'month', 1, payDay);
                  onSaveAccount(
                    modal.existing
                      ? {...modal.existing, name: f1.trim(), monthlySalary: sal, payDay}
                      : {
                          id: generateUid(),
                          tab_id: 'employees',
                          name: f1.trim(),
                          opening: 0,
                          active: true,
                          monthlySalary: sal,
                          startDate: start,
                          payDay,
                          durationUnit: 'month',
                          durationValue: 1,
                          nextDueDate: nextDue,
                          cyclesCompleted: 0,
                          lastAccruedDate: '',
                          deactivatedDate: '',
                          reactivatedDate: '',
                        },
                    !modal.existing
                  );
                  setModal({type: 'none'});
                }}
                className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold cursor-pointer"
              >
                Save Employee
              </button>
            </div>
          </>
        )}

        {modal.type === 'send' && (
          <>
            <div className="flex items-center justify-between">
              <div className="text-sm font-extrabold">Send Money</div>
              <button type="button" onClick={() => setModal({type: 'none'})} className="cursor-pointer">
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] font-bold text-slate-500">From Tab</label>
                <select
                  value={fromTab}
                  onChange={(e) => {
                    setFromTab(e.target.value);
                    setFromAcc(accounts.find((a) => a.tab_id === e.target.value)?.id || '');
                  }}
                  className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                >
                  {BASE_TABS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] font-bold text-slate-500">From Account</label>
                <select
                  value={fromAcc}
                  onChange={(e) => setFromAcc(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                >
                  {accounts
                    .filter((a) => a.tab_id === fromTab)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] font-bold text-slate-500">To Tab</label>
                <select
                  value={toTab}
                  onChange={(e) => {
                    setToTab(e.target.value);
                    setToAcc(accounts.find((a) => a.tab_id === e.target.value)?.id || '');
                  }}
                  className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                >
                  {BASE_TABS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] font-bold text-slate-500">To Account</label>
                <select
                  value={toAcc}
                  onChange={(e) => setToAcc(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                >
                  {accounts
                    .filter((a) => a.tab_id === toTab)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>
            <input
              type="number"
              value={f1}
              onChange={(e) => setF1(e.target.value)}
              placeholder={toTab === 'commission' ? 'Original Amount *' : 'Amount *'}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
            {toTab === 'commission' && (
              <>
                <input
                  type="number"
                  value={f2}
                  onChange={(e) => setF2(e.target.value)}
                  placeholder="Commission % *"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
                <div className="bg-blue-50 rounded-lg p-2 text-[11px] space-y-0.5">
                  <div>
                    Commission % Amount: <strong>{fmt(Number(f1 || 0) * (Number(f2 || 0) / 100))}</strong>
                  </div>
                  <div className="text-emerald-700">
                    My Money (Credited):{' '}
                    <strong>{fmt(Math.max(0, Number(f1 || 0) - Number(f1 || 0) * (Number(f2 || 0) / 100)))}</strong>
                  </div>
                </div>
              </>
            )}
            <input
              type="text"
              value={f4}
              onChange={(e) => setF4(e.target.value)}
              placeholder="Note (optional)"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
            {err && <div className="text-xs font-bold text-rose-600">{err}</div>}
            <button
              type="button"
              onClick={() => {
                const orig = Number(f1 || 0);
                const pct = toTab === 'commission' ? Number(f2 || 0) : 0;
                if (!fromAcc || !toAcc || orig <= 0) {
                  setErr('Select accounts and enter amount > 0.');
                  return;
                }
                if (fromTab === toTab && fromAcc === toAcc) {
                  setErr('Sender and Receiver must be different.');
                  return;
                }
                const fa = accounts.find((a) => a.id === fromAcc)!;
                const ta = accounts.find((a) => a.id === toAcc)!;
                const commAmt = toTab === 'commission' ? orig * (pct / 100) : 0;
                const myMoney = toTab === 'commission' ? Math.max(0, orig - commAmt) : orig;
                const tx: LedgerTransaction = {
                  id: generateUid(),
                  date: f3 || localDate(),
                  time: localTime(),
                  timestamp: new Date().toISOString(),
                  seq_order: transactions.length + 1,
                  from: {tabId: fromTab, accountId: fromAcc},
                  to: {tabId: toTab, accountId: toAcc},
                  fromName: fa.name,
                  toName: ta.name,
                  originalAmount: orig,
                  commissionPercent: pct,
                  commissionAmount: commAmt,
                  myMoney,
                  deductedAmount: orig,
                  receiverCredited: myMoney,
                  amount: myMoney,
                  senderBefore: 0,
                  senderAfter: 0,
                  receiverBefore: 0,
                  receiverAfter: 0,
                  note: f4.trim(),
                  type: toTab === 'commission' ? 'Commission Transfer' : 'Transfer',
                  details:
                    toTab === 'commission'
                      ? {
                          'Total (Original)': fmt(orig),
                          'Commission %': `${pct}%`,
                          'Commission % Amount': fmt(commAmt),
                          'My Money (Transferable)': fmt(myMoney),
                        }
                      : {},
                };
                const resErr = onRecordTx(tx);
                if (resErr) {
                  setErr(resErr);
                  return;
                }
                setModal({type: 'transcript', tx, banner: true});
              }}
              className="w-full py-2 rounded-lg bg-blue-600 text-white text-xs font-bold cursor-pointer"
            >
              Confirm &amp; Record
            </button>
          </>
        )}

        {(modal.type === 'cash_add' ||
          modal.type === 'cash_consumed' ||
          modal.type === 'party_add' ||
          modal.type === 'comm_cash' ||
          modal.type === 'pay_emp' ||
          modal.type === 'meat' ||
          modal.type === 'vehicle' ||
          modal.type === 'company' ||
          modal.type === 'offals') && (
          <SpecialCalcModal
            modal={modal}
            accounts={accounts}
            transactions={transactions}
            effectiveSimDate={effectiveSimDate}
            onClose={() => setModal({type: 'none'})}
            onSubmit={(tx) => {
              onRecordTx(tx);
              setModal({type: 'transcript', tx, banner: true});
            }}
          />
        )}

        {modal.type === 'history' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="text-sm font-extrabold">
                Ledger History {modal.tabId ? `— ${tabDisplayName(modal.tabId)}` : ''}
              </div>
              <button type="button" onClick={() => setModal({type: 'none'})} className="cursor-pointer">
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {transactions
                .filter((tx) => {
                  if (modal.accountId) {
                    return (
                      (tx.from.tabId === modal.tabId && tx.from.accountId === modal.accountId) ||
                      (tx.to.tabId === modal.tabId && tx.to.accountId === modal.accountId)
                    );
                  }
                  if (modal.tabId) {
                    return tx.from.tabId === modal.tabId || tx.to.tabId === modal.tabId;
                  }
                  return true;
                })
                .slice()
                .reverse()
                .map((tx) => {
                  const canDel =
                    (tx.from.tabId !== 'external' && canEditTab(tx.from.tabId)) ||
                    canEditTab(tx.to.tabId);
                  return (
                    <div key={tx.id} className="border border-slate-200 rounded-lg p-2.5 space-y-1 text-xs">
                      <div className="flex justify-between font-bold">
                        <span>
                          {tx.fromName} → {tx.toName}
                        </span>
                        <span className={isDeductionOnlyTx(tx) ? 'text-rose-600' : 'text-emerald-700'}>
                          {fmt(txSentAmount(tx))}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {tx.date} · {tx.type}
                      </div>
                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setModal({type: 'transcript', tx})}
                          className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-bold cursor-pointer"
                        >
                          Receipt
                        </button>
                        {canDel && (
                          <button
                            type="button"
                            onClick={() => onDeleteTx(tx)}
                            className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px] font-bold cursor-pointer"
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {modal.type === 'transcript' && (
          <div className="space-y-3">
            {modal.banner && (
              <div
                className={`p-2.5 rounded-lg text-white text-xs font-bold flex items-center gap-1.5 ${
                  isDeductionOnlyTx(modal.tx) ? 'bg-rose-600' : 'bg-emerald-600'
                }`}
              >
                <CheckCircle2 className="w-4 h-4" />
                {isDeductionOnlyTx(modal.tx)
                  ? 'Deduction Saved & Balance Updated!'
                  : 'Transaction Recorded Successfully!'}
              </div>
            )}
            <div className="text-center">
              <div className="text-sm font-extrabold">HAJI ALI AKBAR enterprises</div>
              <div className="text-[10px] text-slate-500">
                Receipt #{modal.tx.id} · {modal.tx.date} {modal.tx.time}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2 rounded bg-slate-50 border border-slate-200">
                <div className="text-[9px] font-bold text-slate-500">
                  {isDeductionOnlyTx(modal.tx) ? 'DEDUCTED' : 'SENDER'}
                </div>
                <div className="font-bold">{modal.tx.fromName}</div>
                <div className="text-[10px] text-slate-500">{tabDisplayName(modal.tx.from.tabId)}</div>
              </div>
              <div className="p-2 rounded bg-slate-50 border border-slate-200">
                <div className="text-[9px] font-bold text-slate-500">RECEIVER</div>
                <div className="font-bold">{modal.tx.toName}</div>
                <div className="text-[10px] text-slate-500">{tabDisplayName(modal.tx.to.tabId)}</div>
                {!isDeductionOnlyTx(modal.tx) && (
                  <div className="text-[10px] font-bold text-emerald-700">
                    {fmt(modal.tx.receiverBefore)} → {fmt(modal.tx.receiverAfter)}
                  </div>
                )}
              </div>
            </div>
            <div className="text-xs space-y-1 border-t border-slate-200 pt-2">
              <div className="flex justify-between">
                <span className="text-slate-500">Type</span>
                <span className="font-bold">{modal.tx.type}</span>
              </div>
              {Object.entries(modal.tx.details || {}).map(([k, v]) => (
                <div key={k} className="flex justify-between">
                  <span className="text-slate-500">{k}</span>
                  <span className="font-bold">{v}</span>
                </div>
              ))}
              {isCommissionTx(modal.tx) && (
                <>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Commission ({modal.tx.commissionPercent}%)</span>
                    <span className="font-bold">{fmt(txCommissionMoney(modal.tx))}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Credited (My Money)</span>
                    <span className="font-bold text-emerald-700">+ {fmt(txMyMoney(modal.tx))}</span>
                  </div>
                </>
              )}
              {!isHideSenderTransfer(modal.tx) && modal.tx.senderBefore !== 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Account After</span>
                  <span className="font-bold">{fmt(modal.tx.senderAfter)}</span>
                </div>
              )}
              {modal.tx.note && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Note</span>
                  <span className="font-bold">{modal.tx.note}</span>
                </div>
              )}
            </div>
            <div className="flex justify-between items-center border-t border-slate-200 pt-2 font-extrabold text-sm">
              <span>{isDeductionOnlyTx(modal.tx) ? 'Total Deducted' : 'Amount Sent'}</span>
              <span className={isDeductionOnlyTx(modal.tx) ? 'text-rose-600' : 'text-emerald-700'}>
                {fmt(txSentAmount(modal.tx))}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setModal({type: 'none'})}
              className="w-full py-2 rounded-lg bg-slate-900 text-white text-xs font-bold cursor-pointer"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function SpecialCalcModal({
  modal,
  accounts,
  transactions,
  effectiveSimDate,
  onClose,
  onSubmit,
}: {
  modal: Extract<
    ModalState,
    {
      type:
        | 'cash_add'
        | 'cash_consumed'
        | 'party_add'
        | 'comm_cash'
        | 'pay_emp'
        | 'meat'
        | 'vehicle'
        | 'company'
        | 'offals';
    }
  >;
  accounts: LedgerAccount[];
  transactions: LedgerTransaction[];
  effectiveSimDate: string;
  onClose: () => void;
  onSubmit: (tx: LedgerTransaction) => void;
}) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [c, setC] = useState('');
  const [d, setD] = useState('');
  const [sel, setSel] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    if (modal.type === 'comm_cash') {
      setSel(accounts.find((x) => x.tab_id === 'cash')?.id || '');
    } else if (modal.type === 'pay_emp') {
      const sum = getEmployeeSummary(modal.emp, accounts, transactions);
      setSel(accounts.find((x) => x.tab_id === 'cash')?.id || '');
      setA(String(sum.salaryOwed > 0 ? sum.salaryOwed : sum.monthlySalary));
    }
  }, [modal, accounts, transactions]);

  function submit() {
    const baseTx = {
      id: generateUid(),
      date: modal.type === 'pay_emp' ? effectiveSimDate : localDate(),
      time: localTime(),
      timestamp: new Date().toISOString(),
      seq_order: transactions.length + 1,
      commissionPercent: 0,
      commissionAmount: 0,
      senderBefore: 0,
      senderAfter: 0,
      receiverBefore: 0,
      receiverAfter: 0,
      note: note.trim(),
    };

    if (modal.type === 'cash_add') {
      const amt = Number(a || 0);
      if (amt <= 0) return;
      onSubmit({
        ...baseTx,
        from: {tabId: 'external', accountId: 'cash_add'},
        to: {tabId: 'cash', accountId: modal.acc.id},
        fromName: 'Cash Add',
        toName: modal.acc.name,
        originalAmount: amt,
        myMoney: amt,
        deductedAmount: 0,
        receiverCredited: amt,
        amount: amt,
        type: 'Cash Addition',
        details: {'Cash Account': modal.acc.name, 'Added Amount': fmt(amt)},
      });
    } else if (modal.type === 'cash_consumed') {
      const amt = Number(a || 0);
      if (amt <= 0) return;
      onSubmit({
        ...baseTx,
        from: {tabId: 'cash', accountId: modal.acc.id},
        to: {tabId: 'cash_consumed', accountId: modal.acc.id},
        fromName: modal.acc.name,
        toName: 'Consumed',
        originalAmount: amt,
        myMoney: amt,
        deductedAmount: amt,
        receiverCredited: amt,
        amount: amt,
        type: 'Consumed',
        details: {Status: 'Consumed', 'Consumed Amount': fmt(amt)},
      });
    } else if (modal.type === 'party_add') {
      const amt = Number(a || 0);
      if (amt <= 0 || !b.trim()) return;
      onSubmit({
        ...baseTx,
        from: {tabId: 'external', accountId: 'party_add'},
        to: {tabId: 'parties', accountId: modal.acc.id},
        fromName: 'Direct Add',
        toName: modal.acc.name,
        originalAmount: amt,
        myMoney: amt,
        deductedAmount: 0,
        receiverCredited: amt,
        amount: amt,
        type: 'Direct Addition',
        details: {Amount: fmt(amt), Given: b.trim()},
      });
    } else if (modal.type === 'comm_cash') {
      const amt = Number(a || 0);
      const target = accounts.find((x) => x.id === sel);
      if (amt <= 0 || !target) return;
      onSubmit({
        ...baseTx,
        from: {tabId: 'commission', accountId: modal.acc.id},
        to: {tabId: 'cash', accountId: target.id},
        fromName: modal.acc.name,
        toName: target.name,
        originalAmount: amt,
        myMoney: amt,
        deductedAmount: amt,
        receiverCredited: amt,
        amount: amt,
        type: 'Commission Cash Transfer',
        details: {'Cash Account': target.name, Amount: fmt(amt)},
      });
    } else if (modal.type === 'pay_emp') {
      const amt = Number(a || 0);
      const fromAcc = accounts.find((x) => x.id === sel);
      if (amt <= 0 || !fromAcc) return;
      const sum = getEmployeeSummary(modal.emp, accounts, transactions);
      const after = sum.netBal + amt;
      onSubmit({
        ...baseTx,
        from: {tabId: fromAcc.tab_id, accountId: fromAcc.id},
        to: {tabId: 'employees', accountId: modal.emp.id},
        fromName: fromAcc.name,
        toName: modal.emp.name,
        originalAmount: amt,
        myMoney: amt,
        deductedAmount: amt,
        receiverCredited: amt,
        amount: amt,
        type: 'Salary Payment',
        details: {
          Employee: modal.emp.name,
          'Paid Amount': fmt(amt),
          'Status After':
            after > 0
              ? `Advance Saved (+${fmt(after)})`
              : after < 0
                ? `Remaining Due (-${fmt(Math.abs(after))})`
                : 'Settled (0)',
        },
      });
    } else if (modal.type === 'meat') {
      const tot = Number(a || 0) * Number(b || 0) + Number(c || 0) * Number(d || 0);
      if (tot <= 0) return;
      onSubmit({
        ...baseTx,
        from: {tabId: 'supplier', accountId: modal.acc.id},
        to: {tabId: 'meat_supply', accountId: 'meat_deduction'},
        fromName: modal.acc.name,
        toName: 'Meat & Offals (Deducted)',
        originalAmount: tot,
        myMoney: tot,
        deductedAmount: tot,
        receiverCredited: tot,
        amount: tot,
        type: 'Meat Purchase',
        details: {
          'Per kg Rate': fmt(Number(a || 0)),
          'Weight (kg)': fmt(Number(b || 0)),
          'Offal Rate': fmt(Number(c || 0)),
          'Offal Count': fmt(Number(d || 0)),
          'Combined Sum Deducted': fmt(tot),
        },
      });
    } else if (modal.type === 'vehicle') {
      const price = Number(b || 0);
      if (!a.trim() || price <= 0) return;
      onSubmit({
        ...baseTx,
        from: {tabId: modal.tabId, accountId: modal.acc.id},
        to: {tabId: 'vehicle_dispatch', accountId: a.trim()},
        fromName: modal.acc.name,
        toName: `Vehicle: ${a.trim()}`,
        originalAmount: price,
        myMoney: price,
        deductedAmount: price,
        receiverCredited: price,
        amount: price,
        type: 'Vehicle Dispatch',
        details: {'Vehicle Number': a.trim(), 'Per Container Price': fmt(price)},
      });
    } else if (modal.type === 'company') {
      const tot = Number(a || 0) * Number(b || 0) + Number(c || 0);
      if (tot <= 0) return;
      onSubmit({
        ...baseTx,
        from: {tabId: 'company', accountId: modal.acc.id},
        to: {tabId: 'company_process', accountId: modal.acc.id},
        fromName: modal.acc.name,
        toName: `Company Process (${modal.acc.name})`,
        originalAmount: tot,
        myMoney: tot,
        deductedAmount: tot,
        receiverCredited: tot,
        amount: tot,
        type: 'Company Process',
        details: {
          'Per kg': fmt(Number(a || 0)),
          kg: fmt(Number(b || 0)),
          'Additional Amount': fmt(Number(c || 0)),
          'Total Deducted': fmt(tot),
        },
      });
    } else if (modal.type === 'offals') {
      const tot = Number(a || 0) * Number(b || 0);
      const net = tot - Number(c || 0);
      if (tot <= 0) return;
      onSubmit({
        ...baseTx,
        from: {tabId: 'external', accountId: 'offals_calc'},
        to: {tabId: 'waste', accountId: modal.acc.id},
        fromName: 'Offals Entry',
        toName: modal.acc.name,
        originalAmount: net,
        myMoney: net,
        deductedAmount: 0,
        receiverCredited: net,
        amount: net,
        type: 'Offals Entry',
        details: {
          'Per Animal Rate': fmt(Number(a || 0)),
          'Animals Count': fmt(Number(b || 0)),
          Kutothy: fmt(Number(c || 0)),
          'Net Added': fmt(net),
        },
      });
    }
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="text-sm font-extrabold">
          {modal.type === 'cash_add' && `Cash Add — ${modal.acc.name}`}
          {modal.type === 'cash_consumed' && `Consumed — ${modal.acc.name}`}
          {modal.type === 'party_add' && `Party Add — ${modal.acc.name}`}
          {modal.type === 'comm_cash' && `Commission to Cash — ${modal.acc.name}`}
          {modal.type === 'pay_emp' && `Pay Salary — ${modal.emp.name}`}
          {modal.type === 'meat' && `Send Meat — ${modal.acc.name}`}
          {modal.type === 'vehicle' && `Send to Vehicle — ${modal.acc.name}`}
          {modal.type === 'company' && `Company Process — ${modal.acc.name}`}
          {modal.type === 'offals' && `Offals Entry — ${modal.acc.name}`}
        </div>
        <button type="button" onClick={onClose} className="cursor-pointer">
          <X className="w-4 h-4 text-slate-500" />
        </button>
      </div>

      {(modal.type === 'comm_cash' || modal.type === 'pay_emp') && (
        <select
          value={sel}
          onChange={(e) => setSel(e.target.value)}
          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
        >
          {(modal.type === 'comm_cash'
            ? accounts.filter((x) => x.tab_id === 'cash')
            : accounts.filter((x) => x.tab_id !== 'employees')
          ).map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} ({tabDisplayName(x.tab_id)})
            </option>
          ))}
        </select>
      )}

      {modal.type === 'meat' && (
        <>
          <input type="number" value={a} onChange={(e) => setA(e.target.value)} placeholder="Per kg Rate *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input type="number" value={b} onChange={(e) => setB(e.target.value)} placeholder="Weight (kg) *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input type="number" value={c} onChange={(e) => setC(e.target.value)} placeholder="Per Offal Rate *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input type="number" value={d} onChange={(e) => setD(e.target.value)} placeholder="Number of Offals *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
        </>
      )}

      {modal.type === 'vehicle' && (
        <>
          <input type="text" value={a} onChange={(e) => setA(e.target.value)} placeholder="Vehicle Number *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input type="number" value={b} onChange={(e) => setB(e.target.value)} placeholder="Per Container Price *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
        </>
      )}

      {modal.type === 'company' && (
        <>
          <input type="number" value={a} onChange={(e) => setA(e.target.value)} placeholder="Per kg *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input type="number" value={b} onChange={(e) => setB(e.target.value)} placeholder="kg *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input type="number" value={c} onChange={(e) => setC(e.target.value)} placeholder="Additional Amount" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
        </>
      )}

      {modal.type === 'offals' && (
        <>
          <input type="number" value={a} onChange={(e) => setA(e.target.value)} placeholder="Per Animal Rate *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input type="number" value={b} onChange={(e) => setB(e.target.value)} placeholder="Number of Animals *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input type="number" value={c} onChange={(e) => setC(e.target.value)} placeholder="Kutothy" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
        </>
      )}

      {(modal.type === 'cash_add' ||
        modal.type === 'cash_consumed' ||
        modal.type === 'comm_cash' ||
        modal.type === 'pay_emp') && (
        <input type="number" value={a} onChange={(e) => setA(e.target.value)} placeholder="Amount *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
      )}

      {modal.type === 'party_add' && (
        <>
          <input type="number" value={a} onChange={(e) => setA(e.target.value)} placeholder="Amount *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input type="text" value={b} onChange={(e) => setB(e.target.value)} placeholder="Given *" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
        </>
      )}

      <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />

      <button
        type="button"
        onClick={submit}
        className="w-full py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold cursor-pointer"
      >
        Confirm &amp; Record
      </button>
    </div>
  );
}
