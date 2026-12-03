export type PermissionLevel = 'hide' | 'view' | 'edit';

export interface TabMeta {
  id: string;
  name: string;
  type: 'overview' | 'tree' | 'party' | 'saraf' | 'account' | 'users';
}

export const BASE_TABS: TabMeta[] = [
  {id: 'parties', name: 'Irani Parties', type: 'party'},
  {id: 'saraf', name: 'Saraf', type: 'saraf'},
  {id: 'myacc', name: 'My Acc', type: 'account'},
  {id: 'commission', name: 'Commission Kar Acc', type: 'account'},
  {id: 'cash', name: 'Cash', type: 'account'},
  {id: 'supplier', name: 'Supplier', type: 'account'},
  {id: 'transport', name: 'Transport', type: 'account'},
  {id: 'clearing', name: 'Clearing', type: 'account'},
  {id: 'company', name: 'Company', type: 'account'},
  {id: 'waste', name: 'Offals', type: 'account'},
  {id: 'expenses', name: 'Expenses', type: 'account'},
  {id: 'employees', name: 'Employees', type: 'account'},
];

export const CONTROLLABLE_TABS: TabMeta[] = [
  {id: 'overview', name: 'Overview', type: 'overview'},
  {id: 'history_tree', name: 'History Tree', type: 'tree'},
  ...BASE_TABS,
];

export interface SandboxUser {
  id: string;
  name: string;
  phone: string;
  role: 'admin' | 'user';
  active: boolean;
  permissions: Record<string, PermissionLevel>;
}

export interface LedgerAccount {
  id: string;
  tab_id: string;
  name: string;
  opening: number;
  active: boolean;
  monthlySalary: number;
  startDate: string;
  payDay: number | null;
  durationUnit: string;
  durationValue: number;
  nextDueDate: string;
  cyclesCompleted: number;
  lastAccruedDate: string;
  deactivatedDate: string;
  reactivatedDate: string;
}

export interface TxEndpoint {
  tabId: string;
  accountId: string;
}

export interface LedgerTransaction {
  id: string;
  date: string;
  time: string;
  timestamp: string;
  seq_order: number;
  from: TxEndpoint;
  to: TxEndpoint;
  fromName: string;
  toName: string;
  originalAmount: number;
  commissionPercent: number;
  commissionAmount: number;
  myMoney: number;
  deductedAmount: number;
  receiverCredited: number;
  amount: number;
  senderBefore: number;
  senderAfter: number;
  receiverBefore: number;
  receiverAfter: number;
  note: string;
  type: string;
  details: Record<string, string>;
}

export interface BrandConfig {
  logoBase64: string;
  logoSize: number;
  simDate: string;
}

export interface SyncQueueItem {
  clientOpId: string;
  entityType: 'account' | 'transaction' | 'brand';
  entityId: string;
  action: 'upsert' | 'delete';
  payload: Record<string, unknown>;
  createdAt: string;
}

export function generateUid(prefix = ''): string {
  const ts = Date.now().toString(36).toUpperCase();
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let rand = '';
  for (let i = 0; i < 4; i++) {
    rand += chars[Math.floor(Math.random() * chars.length)];
  }
  return `${prefix}${ts}${rand}`;
}

export function tabDisplayName(id?: string): string {
  if (!id) return 'All Tabs';
  switch (id) {
    case 'external':
      return 'Cash / Direct Addition';
    case 'meat_supply':
      return 'Meat Supply / Deduction';
    case 'vehicle_dispatch':
      return 'Send to Vehicle / Deduction';
    case 'salary_accrual':
      return 'Monthly Salary Due';
    case 'company_process':
      return 'Company Process';
    case 'cash_consumed':
      return 'Consumed';
    case 'manage_users':
      return 'Manage Users';
    case 'overview':
      return 'Overview';
    case 'history_tree':
      return 'History Tree';
    default:
      return BASE_TABS.find((t) => t.id === id)?.name || 'Unknown';
  }
}

export function fmt(v: number): string {
  const n = Number(v || 0);
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 2,
  }).format(n);
}

export function localDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function localTime(): string {
  return new Date().toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function parseYMD(ymd: string): Date {
  const parts = (ymd || '').split('-').map((x) => Number(x));
  if (parts.length !== 3 || parts.some((x) => !Number.isFinite(x))) {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  }
  return new Date(parts[0], parts[1] - 1, parts[2], 12);
}

export function formatYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addCycleDuration(
  ymd: string,
  unit = 'month',
  count = 1,
  payDay: number | null = null
): string {
  const dt = parseYMD(ymd);
  const c = Math.max(1, count || 1);
  if (unit === 'days') {
    const next = new Date(dt.getTime());
    next.setDate(next.getDate() + c);
    return formatYMD(next);
  }
  const targetDay = payDay ? Math.min(31, Math.max(1, payDay)) : dt.getDate();
  const firstOfTargetMonth = new Date(dt.getFullYear(), dt.getMonth() + c, 1, 12);
  const daysInMonth = new Date(
    firstOfTargetMonth.getFullYear(),
    firstOfTargetMonth.getMonth() + 1,
    0
  ).getDate();
  return formatYMD(
    new Date(
      firstOfTargetMonth.getFullYear(),
      firstOfTargetMonth.getMonth(),
      Math.min(targetDay, daysInMonth),
      12
    )
  );
}

export function isCommissionTx(tx: LedgerTransaction): boolean {
  return (
    tx.to.tabId === 'commission' ||
    tx.type === 'Commission Transfer' ||
    tx.commissionAmount > 0 ||
    tx.commissionPercent > 0
  );
}

export function isDeductionOnlyTx(tx: LedgerTransaction): boolean {
  return (
    tx.type === 'Meat Purchase' ||
    tx.to.tabId === 'meat_supply' ||
    tx.type === 'Vehicle Dispatch' ||
    tx.to.tabId === 'vehicle_dispatch' ||
    tx.type === 'Company Process' ||
    tx.to.tabId === 'company_process' ||
    tx.type === 'Consumed' ||
    tx.to.tabId === 'cash_consumed'
  );
}

export function isSalaryDueTx(tx: LedgerTransaction): boolean {
  return tx.type === 'Salary Due' || tx.to.tabId === 'salary_accrual';
}

export function isHideSenderTransfer(tx: LedgerTransaction): boolean {
  return !isDeductionOnlyTx(tx) && tx.from.tabId !== 'external';
}

export function txOriginalAmount(tx: LedgerTransaction): number {
  return tx.originalAmount !== 0
    ? tx.originalAmount
    : tx.deductedAmount !== 0
      ? tx.deductedAmount
      : tx.amount;
}

export function txCommissionMoney(tx: LedgerTransaction): number {
  if (!isCommissionTx(tx)) return 0;
  if (tx.commissionAmount > 0) return tx.commissionAmount;
  return txOriginalAmount(tx) * (tx.commissionPercent / 100);
}

export function txMyMoney(tx: LedgerTransaction): number {
  if (!isCommissionTx(tx)) return tx.amount;
  if (tx.myMoney > 0 || tx.commissionAmount > 0) return tx.myMoney;
  return Math.max(0, txOriginalAmount(tx) - txCommissionMoney(tx));
}

export function txSenderCut(tx: LedgerTransaction): number {
  return txOriginalAmount(tx);
}

export function txReceiverCredit(tx: LedgerTransaction): number {
  if (isCommissionTx(tx)) return txMyMoney(tx);
  return tx.receiverCredited;
}

export function txSentAmount(tx: LedgerTransaction): number {
  if (isCommissionTx(tx)) return txOriginalAmount(tx);
  return tx.amount !== 0
    ? tx.amount
    : tx.receiverCredited !== 0
      ? tx.receiverCredited
      : txOriginalAmount(tx);
}

export function recalculateAllBalancesAndSnapshots(
  accounts: LedgerAccount[],
  transactions: LedgerTransaction[]
): void {
  const running = new Map<string, number>();
  for (const a of accounts) {
    running.set(`${a.tab_id}:${a.id}`, a.opening || 0);
  }

  for (const tx of transactions) {
    const sKey = `${tx.from.tabId}:${tx.from.accountId}`;
    const rKey = `${tx.to.tabId}:${tx.to.accountId}`;

    if (isSalaryDueTx(tx)) {
      const sBefore = running.get(sKey) ?? 0;
      const sAfter = sBefore - txSenderCut(tx);
      tx.senderBefore = sBefore;
      tx.senderAfter = sAfter;
      running.set(sKey, sAfter);
      tx.receiverBefore = sBefore;
      tx.receiverAfter = sAfter;
      continue;
    }

    if (tx.from.tabId !== 'external' && !isDeductionOnlyTx(tx)) {
      const sBefore = running.get(sKey) ?? 0;
      const sAfter = sBefore - txSenderCut(tx);
      tx.senderBefore = sBefore;
      tx.senderAfter = sAfter;
      running.set(sKey, sAfter);
    } else {
      tx.senderBefore = 0;
      tx.senderAfter = 0;
    }

    if (tx.to.tabId !== 'external' && !isDeductionOnlyTx(tx)) {
      const rBefore = running.get(rKey) ?? 0;
      const rAfter = rBefore + txReceiverCredit(tx);
      tx.receiverBefore = rBefore;
      tx.receiverAfter = rAfter;
      running.set(rKey, rAfter);
    } else {
      tx.receiverBefore = 0;
      tx.receiverAfter = 0;
    }
  }
}

export function getAccountBalance(
  tabId: string,
  accountId: string,
  accounts: LedgerAccount[],
  transactions: LedgerTransaction[]
): number {
  const acc = accounts.find((a) => a.tab_id === tabId && a.id === accountId);
  if (!acc) return 0;
  let b = acc.opening || 0;
  for (const tx of transactions) {
    if (tx.to.tabId === tabId && tx.to.accountId === accountId) {
      b += txReceiverCredit(tx);
    }
    if (tx.from.tabId === tabId && tx.from.accountId === accountId) {
      b -= txSenderCut(tx);
    }
  }
  return b;
}

export function getEffectiveAccountBalance(
  tabId: string,
  accountId: string,
  accounts: LedgerAccount[],
  transactions: LedgerTransaction[],
  includeExpenses = false,
  includeCash = true
): number {
  const raw = getAccountBalance(tabId, accountId, accounts, transactions);
  if (tabId === 'expenses') {
    return includeExpenses ? -Math.abs(raw) : 0;
  }
  if (tabId === 'cash') {
    return includeCash ? raw : 0;
  }
  return raw;
}

export function getEmployeeSummary(
  emp: LedgerAccount,
  accounts: LedgerAccount[],
  transactions: LedgerTransaction[]
) {
  const netBal = getAccountBalance('employees', emp.id, accounts, transactions);
  const monthlySalary = Math.max(0, emp.monthlySalary || 0);
  let totalPaid = 0;
  let totalDue = 0;
  for (const tx of transactions) {
    if (tx.to.tabId === 'employees' && tx.to.accountId === emp.id) {
      totalPaid += txReceiverCredit(tx);
    }
    if (
      tx.from.tabId === 'employees' &&
      tx.from.accountId === emp.id &&
      tx.type === 'Salary Due'
    ) {
      totalDue += txSenderCut(tx);
    }
  }
  return {
    netBal,
    monthlySalary,
    totalPaid,
    totalSalaryDueAccrued: totalDue,
    advanceSaved: netBal > 0 ? netBal : 0,
    salaryOwed: netBal < 0 ? Math.abs(netBal) : 0,
  };
}

export function processEmployeeCyclesLocally(
  accounts: LedgerAccount[],
  transactions: LedgerTransaction[],
  refDate: string
): LedgerTransaction[] {
  const created: LedgerTransaction[] = [];
  const emps = accounts.filter((a) => a.tab_id === 'employees');
  for (const emp of emps) {
    if (!emp.active) continue;
    const monthlySal = Math.max(0, emp.monthlySalary || 0);
    const unit = emp.durationUnit || 'month';
    const durVal = Math.max(1, emp.durationValue || 1);
    if (!emp.startDate) emp.startDate = refDate;
    if (!emp.nextDueDate) {
      emp.nextDueDate = addCycleDuration(emp.startDate, unit, durVal, emp.payDay);
    }

    let guard = 0;
    while (emp.nextDueDate && refDate >= emp.nextDueDate && guard < 120) {
      guard++;
      const dueDate = emp.nextDueDate;
      const cycleIndex = (emp.cyclesCompleted || 0) + 1;
      const cycleLabel = `${dueDate} (Cycle #${cycleIndex})`;

      if (monthlySal > 0) {
        const tx: LedgerTransaction = {
          id: generateUid(),
          date: dueDate,
          time: localTime(),
          timestamp: new Date().toISOString(),
          seq_order: transactions.length + 1,
          from: {tabId: 'employees', accountId: emp.id},
          to: {tabId: 'salary_accrual', accountId: emp.id},
          fromName: emp.name,
          toName: `Monthly Salary Due (${dueDate})`,
          originalAmount: monthlySal,
          commissionPercent: 0,
          commissionAmount: 0,
          myMoney: monthlySal,
          deductedAmount: monthlySal,
          receiverCredited: 0,
          amount: monthlySal,
          senderBefore: 0,
          senderAfter: 0,
          receiverBefore: 0,
          receiverAfter: 0,
          note: `Salary due for completed period (${cycleLabel})`,
          type: 'Salary Due',
          details: {
            Employee: emp.name,
            'Period Completed': dueDate,
            'Monthly Salary': fmt(monthlySal),
            Cycle: `#${cycleIndex}`,
          },
        };
        transactions.push(tx);
        created.push(tx);
      }

      emp.cyclesCompleted = cycleIndex;
      emp.lastAccruedDate = dueDate;
      emp.nextDueDate = addCycleDuration(dueDate, unit, durVal, emp.payDay);
    }
  }
  recalculateAllBalancesAndSnapshots(accounts, transactions);
  return created;
}
