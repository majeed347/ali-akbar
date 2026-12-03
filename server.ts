import crypto from 'crypto';
import express, {type NextFunction, type Request, type Response} from 'express';
import fs from 'fs';
import JSZip from 'jszip';
import {DatabaseSync} from 'node:sqlite';
import path from 'path';

interface ProjectFileEntry {
  path: string;
  name: string;
  size: number;
  group: 'backend' | 'mobile_flutter';
}

interface SandboxUserRow {
  id: string;
  name: string;
  phone: string;
  role: 'admin' | 'user';
  active: number;
  password_hash: string;
  permissions_json: string;
  created_at: string;
}

interface SandboxAccountRow {
  id: string;
  tab_id: string;
  name: string;
  opening: number;
  active: number;
  monthly_salary: number;
  start_date: string;
  pay_day: number | null;
  duration_unit: string;
  duration_value: number;
  next_due_date: string;
  cycles_completed: number;
  last_accrued_date: string;
  deactivated_date: string;
  reactivated_date: string;
  deleted_at: string | null;
  created_at: string;
}

interface SandboxTxRow {
  id: string;
  date: string;
  time: string;
  timestamp: string;
  seq_order: number;
  from_tab_id: string;
  from_account_id: string;
  to_tab_id: string;
  to_account_id: string;
  from_name: string;
  to_name: string;
  original_amount: number;
  commission_percent: number;
  commission_amount: number;
  my_money: number;
  deducted_amount: number;
  receiver_credited: number;
  amount: number;
  sender_before: number;
  sender_after: number;
  receiver_before: number;
  receiver_after: number;
  encrypted_note: string;
  encrypted_details: string;
  tx_type: string;
  deleted_at: string | null;
}

interface AuthenticatedRequest extends Request {
  sandboxUser?: SandboxUserRow;
  sandboxPermissions?: Record<string, string>;
}

const WORKSPACE_ROOT = path.resolve(process.cwd());
const ALLOWED_GROUPS = ['backend', 'mobile_flutter'] as const;
type AllowedGroup = (typeof ALLOWED_GROUPS)[number];

const BASE_TAB_IDS = [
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
];

const CONTROLLABLE_TAB_IDS = ['overview', 'history_tree', ...BASE_TAB_IDS];

const DEDUCTION_ONLY_TABS = new Set([
  'meat_supply',
  'vehicle_dispatch',
  'company_process',
  'cash_consumed',
  'salary_accrual',
  'external',
]);

const IGNORED_NAMES = new Set([
  '__pycache__',
  '.dart_tool',
  '.git',
  '.idea',
  '.venv',
  'venv',
  'build',
  'node_modules',
  '.DS_Store',
]);

function isSafeFilename(name: string): boolean {
  if (IGNORED_NAMES.has(name)) {
    return false;
  }
  if (name === '.env' || name.startsWith('.env.local')) {
    return false;
  }
  if (name.endsWith('.pyc') || name.endsWith('.sqlite3')) {
    return false;
  }
  return true;
}

function collectFiles(group: AllowedGroup): ProjectFileEntry[] {
  const rootDir = path.resolve(WORKSPACE_ROOT, group);
  if (!fs.existsSync(rootDir)) {
    return [];
  }

  const results: ProjectFileEntry[] = [];

  function walk(currentDir: string) {
    const entries = fs.readdirSync(currentDir, {withFileTypes: true});
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (!isSafeFilename(entry.name)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const stat = fs.statSync(fullPath);
        const relPath = path.relative(WORKSPACE_ROOT, fullPath).split(path.sep).join('/');
        results.push({
          path: relPath,
          name: entry.name,
          size: stat.size,
          group,
        });
      }
    }
  }

  walk(rootDir);
  return results;
}

function resolveAllowedFile(requestedPath: string): string | null {
  const normalized = requestedPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const matchedGroup = ALLOWED_GROUPS.find((g) => normalized.startsWith(`${g}/`));
  if (!matchedGroup) {
    return null;
  }

  const parts = normalized.split('/');
  if (parts.some((p) => p === '..' || p === '.' || !isSafeFilename(p))) {
    return null;
  }

  const groupRoot = path.resolve(WORKSPACE_ROOT, matchedGroup);
  const resolved = path.resolve(WORKSPACE_ROOT, normalized);
  if (!resolved.startsWith(groupRoot + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  const stat = fs.lstatSync(resolved);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    return null;
  }
  return resolved;
}

async function buildArchiveBuffer(groups: AllowedGroup[]): Promise<Buffer> {
  const zip = new JSZip();
  for (const group of groups) {
    const files = collectFiles(group);
    for (const file of files) {
      const resolved = resolveAllowedFile(file.path);
      if (!resolved) {
        continue;
      }
      const data = fs.readFileSync(resolved);
      zip.file(file.path, data);
    }
  }
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: {level: 6},
  });
}

// =========================================================================
// SQLite Sandbox Engine (mirrors Django REST + Argon2/Scrypt + AES-256-GCM + RBAC)
// =========================================================================

const SANDBOX_DIR = path.resolve(WORKSPACE_ROOT, '.sandbox-data');
fs.mkdirSync(SANDBOX_DIR, {recursive: true});

function getOrCreateSecrets(): {jwtSecret: Buffer; fieldKey: Buffer} {
  const secretsFile = path.join(SANDBOX_DIR, 'runtime-keys.json');
  if (fs.existsSync(secretsFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
      return {
        jwtSecret: Buffer.from(parsed.jwtSecret, 'base64'),
        fieldKey: Buffer.from(parsed.fieldKey, 'base64'),
      };
    } catch {
      // regenerate below
    }
  }
  const generated = {
    jwtSecret: crypto.randomBytes(32).toString('base64'),
    fieldKey: crypto.randomBytes(32).toString('base64'),
  };
  fs.writeFileSync(secretsFile, JSON.stringify(generated), {mode: 0o600});
  return {
    jwtSecret: Buffer.from(generated.jwtSecret, 'base64'),
    fieldKey: Buffer.from(generated.fieldKey, 'base64'),
  };
}

const RUNTIME_KEYS = getOrCreateSecrets();
const db = new DatabaseSync(path.join(SANDBOX_DIR, 'sandbox.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS sandbox_users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'user',
    active INTEGER NOT NULL DEFAULT 1,
    password_hash TEXT NOT NULL,
    permissions_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sandbox_accounts (
    id TEXT PRIMARY KEY,
    tab_id TEXT NOT NULL,
    name TEXT NOT NULL,
    opening REAL NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    monthly_salary REAL NOT NULL DEFAULT 0,
    start_date TEXT NOT NULL DEFAULT '',
    pay_day INTEGER,
    duration_unit TEXT NOT NULL DEFAULT 'month',
    duration_value INTEGER NOT NULL DEFAULT 1,
    next_due_date TEXT NOT NULL DEFAULT '',
    cycles_completed INTEGER NOT NULL DEFAULT 0,
    last_accrued_date TEXT NOT NULL DEFAULT '',
    deactivated_date TEXT NOT NULL DEFAULT '',
    reactivated_date TEXT NOT NULL DEFAULT '',
    deleted_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sandbox_transactions (
    id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    time TEXT NOT NULL DEFAULT '',
    timestamp TEXT NOT NULL,
    seq_order INTEGER NOT NULL DEFAULT 0,
    from_tab_id TEXT NOT NULL,
    from_account_id TEXT NOT NULL,
    to_tab_id TEXT NOT NULL,
    to_account_id TEXT NOT NULL,
    from_name TEXT NOT NULL,
    to_name TEXT NOT NULL,
    original_amount REAL NOT NULL DEFAULT 0,
    commission_percent REAL NOT NULL DEFAULT 0,
    commission_amount REAL NOT NULL DEFAULT 0,
    my_money REAL NOT NULL DEFAULT 0,
    deducted_amount REAL NOT NULL DEFAULT 0,
    receiver_credited REAL NOT NULL DEFAULT 0,
    amount REAL NOT NULL DEFAULT 0,
    sender_before REAL NOT NULL DEFAULT 0,
    sender_after REAL NOT NULL DEFAULT 0,
    receiver_before REAL NOT NULL DEFAULT 0,
    receiver_after REAL NOT NULL DEFAULT 0,
    encrypted_note TEXT NOT NULL DEFAULT '',
    encrypted_details TEXT NOT NULL DEFAULT '',
    tx_type TEXT NOT NULL DEFAULT 'Transfer',
    deleted_at TEXT
  );
  CREATE TABLE IF NOT EXISTS sandbox_brand (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    encrypted_logo_base64 TEXT NOT NULL DEFAULT '',
    logo_size INTEGER NOT NULL DEFAULT 36,
    sim_date TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS sandbox_sync_logs (
    client_op_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    processed_at TEXT NOT NULL
  );
  INSERT OR IGNORE INTO sandbox_brand (id, encrypted_logo_base64, logo_size, sim_date) VALUES (1, '', 36, '');
`);

function encryptField(plaintext: string): string {
  if (!plaintext) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', RUNTIME_KEYS.fieldKey, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `gcm:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function decryptField(token: string): string {
  if (!token) return '';
  if (!token.startsWith('gcm:')) return token;
  const parts = token.split(':');
  if (parts.length !== 4) return '';
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const enc = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', RUNTIME_KEYS.fieldKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function signToken(payload: {sub: string; role: string; exp: number}): string {
  const header = Buffer.from(JSON.stringify({alg: 'HS256', typ: 'JWT'})).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', RUNTIME_KEYS.jwtSecret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyToken(token: string): {sub: string; role: string; exp: number} | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', RUNTIME_KEYS.jwtSecret)
    .update(`${header}.${body}`)
    .digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(actualSig, expectedSig)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof decoded.exp !== 'number' || decoded.exp < Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

function uid(prefix = ''): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rnd = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}${ts}${rnd}`;
}

function defaultPerms(preset: 'view' | 'edit' | 'hide' = 'view'): Record<string, string> {
  const p: Record<string, string> = {};
  for (const id of CONTROLLABLE_TAB_IDS) {
    p[id] = preset;
  }
  return p;
}

function parseUserPerms(user: SandboxUserRow): Record<string, string> {
  if (user.role === 'admin') {
    return {...defaultPerms('edit'), manage_users: 'edit'};
  }
  try {
    return JSON.parse(user.permissions_json) as Record<string, string>;
  } catch {
    return defaultPerms('view');
  }
}

function canViewTab(user: SandboxUserRow, tabId: string): boolean {
  if (user.role === 'admin') return true;
  if (tabId === 'manage_users') return false;
  const perms = parseUserPerms(user);
  return (perms[tabId] || 'view') !== 'hide';
}

function canEditTab(user: SandboxUserRow, tabId: string): boolean {
  if (user.role === 'admin') return true;
  if (tabId === 'manage_users') return false;
  const perms = parseUserPerms(user);
  return perms[tabId] === 'edit';
}

function canViewTx(user: SandboxUserRow, tx: SandboxTxRow): boolean {
  if (user.role === 'admin') return true;
  if (canViewTab(user, 'history_tree')) {
    // still check endpoint visibility
  }
  const fOk = DEDUCTION_ONLY_TABS.has(tx.from_tab_id) || canViewTab(user, tx.from_tab_id);
  const tOk = DEDUCTION_ONLY_TABS.has(tx.to_tab_id) || canViewTab(user, tx.to_tab_id);
  return fOk && tOk;
}

function canMutateTxTabs(user: SandboxUserRow, fromTab: string, toTab: string): boolean {
  if (user.role === 'admin') return true;
  if (fromTab && !DEDUCTION_ONLY_TABS.has(fromTab)) {
    return canEditTab(user, fromTab);
  }
  if (toTab && !DEDUCTION_ONLY_TABS.has(toTab)) {
    return canEditTab(user, toTab);
  }
  return false;
}

function serializeUser(u: SandboxUserRow) {
  return {
    id: u.id,
    name: u.name,
    phone: u.phone,
    role: u.role,
    active: u.active === 1,
    permissions: parseUserPerms(u),
  };
}

function serializeAccount(a: SandboxAccountRow) {
  return {
    id: a.id,
    tab_id: a.tab_id,
    name: a.name,
    opening: Number(a.opening || 0),
    active: a.active === 1,
    monthlySalary: Number(a.monthly_salary || 0),
    startDate: a.start_date || '',
    payDay: a.pay_day,
    durationUnit: a.duration_unit || 'month',
    durationValue: Number(a.duration_value || 1),
    nextDueDate: a.next_due_date || '',
    cyclesCompleted: Number(a.cycles_completed || 0),
    lastAccruedDate: a.last_accrued_date || '',
    deactivatedDate: a.deactivated_date || '',
    reactivatedDate: a.reactivated_date || '',
  };
}

function serializeTx(t: SandboxTxRow) {
  let details: Record<string, string> = {};
  const rawDet = decryptField(t.encrypted_details);
  if (rawDet) {
    try {
      details = JSON.parse(rawDet);
    } catch {
      details = {};
    }
  }
  return {
    id: t.id,
    date: t.date,
    time: t.time,
    timestamp: t.timestamp,
    seq_order: t.seq_order,
    from: {tabId: t.from_tab_id, accountId: t.from_account_id},
    to: {tabId: t.to_tab_id, accountId: t.to_account_id},
    fromName: t.from_name,
    toName: t.to_name,
    originalAmount: Number(t.original_amount || 0),
    commissionPercent: Number(t.commission_percent || 0),
    commissionAmount: Number(t.commission_amount || 0),
    myMoney: Number(t.my_money || 0),
    deductedAmount: Number(t.deducted_amount || 0),
    receiverCredited: Number(t.receiver_credited || 0),
    amount: Number(t.amount || 0),
    senderBefore: Number(t.sender_before || 0),
    senderAfter: Number(t.sender_after || 0),
    receiverBefore: Number(t.receiver_before || 0),
    receiverAfter: Number(t.receiver_after || 0),
    note: decryptField(t.encrypted_note),
    type: t.tx_type,
    details,
  };
}

function todayYMD(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addCycleYMD(ymd: string, unit = 'month', count = 1, payDay: number | null = null): string {
  const parts = (ymd || todayYMD()).split('-').map(Number);
  const dt = new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1, 12);
  const c = Math.max(1, count || 1);
  if (unit === 'days') {
    dt.setDate(dt.getDate() + c);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }
  const targetDay = payDay ? Math.min(31, Math.max(1, payDay)) : dt.getDate();
  const firstOfTarget = new Date(dt.getFullYear(), dt.getMonth() + c, 1, 12);
  const daysInMonth = new Date(firstOfTarget.getFullYear(), firstOfTarget.getMonth() + 1, 0).getDate();
  const res = new Date(firstOfTarget.getFullYear(), firstOfTarget.getMonth(), Math.min(targetDay, daysInMonth), 12);
  return `${res.getFullYear()}-${String(res.getMonth() + 1).padStart(2, '0')}-${String(res.getDate()).padStart(2, '0')}`;
}

function isTxDeductionOnly(t: SandboxTxRow): boolean {
  return (
    t.tx_type === 'Meat Purchase' ||
    t.to_tab_id === 'meat_supply' ||
    t.tx_type === 'Vehicle Dispatch' ||
    t.to_tab_id === 'vehicle_dispatch' ||
    t.tx_type === 'Company Process' ||
    t.to_tab_id === 'company_process' ||
    t.tx_type === 'Consumed' ||
    t.to_tab_id === 'cash_consumed'
  );
}

function isTxComm(t: SandboxTxRow): boolean {
  return (
    t.to_tab_id === 'commission' ||
    t.tx_type === 'Commission Transfer' ||
    t.commission_amount > 0 ||
    t.commission_percent > 0
  );
}

function recalculateAllSnapshots() {
  const accounts = db
    .prepare('SELECT * FROM sandbox_accounts WHERE deleted_at IS NULL')
    .all() as unknown as SandboxAccountRow[];
  const txs = db
    .prepare(
      'SELECT * FROM sandbox_transactions WHERE deleted_at IS NULL ORDER BY seq_order ASC, timestamp ASC, id ASC'
    )
    .all() as unknown as SandboxTxRow[];

  const running = new Map<string, number>();
  for (const a of accounts) {
    running.set(`${a.tab_id}:${a.id}`, Number(a.opening || 0));
  }

  const updateStmt = db.prepare(
    'UPDATE sandbox_transactions SET sender_before = ?, sender_after = ?, receiver_before = ?, receiver_after = ? WHERE id = ?'
  );

  for (const tx of txs) {
    const orig = Number(tx.original_amount || tx.deducted_amount || tx.amount || 0);
    const commMoney = isTxComm(tx)
      ? tx.commission_amount > 0
        ? Number(tx.commission_amount)
        : orig * (Number(tx.commission_percent || 0) / 100)
      : 0;
    const myMoney = isTxComm(tx)
      ? tx.my_money > 0 || tx.commission_amount > 0
        ? Number(tx.my_money)
        : Math.max(0, orig - commMoney)
      : Number(tx.amount || 0);
    const senderCut = orig;
    const receiverCredit = isTxComm(tx) ? myMoney : Number(tx.receiver_credited || 0);

    const sKey = `${tx.from_tab_id}:${tx.from_account_id}`;
    const rKey = `${tx.to_tab_id}:${tx.to_account_id}`;

    let sBefore = 0;
    let sAfter = 0;
    let rBefore = 0;
    let rAfter = 0;

    if (tx.tx_type === 'Salary Due' || tx.to_tab_id === 'salary_accrual') {
      sBefore = running.get(sKey) ?? 0;
      sAfter = sBefore - senderCut;
      running.set(sKey, sAfter);
      rBefore = sBefore;
      rAfter = sAfter;
    } else {
      if (tx.from_tab_id !== 'external' && !isTxDeductionOnly(tx)) {
        sBefore = running.get(sKey) ?? 0;
        sAfter = sBefore - senderCut;
        running.set(sKey, sAfter);
      }
      if (tx.to_tab_id !== 'external' && !isTxDeductionOnly(tx)) {
        rBefore = running.get(rKey) ?? 0;
        rAfter = rBefore + receiverCredit;
        running.set(rKey, rAfter);
      }
    }

    updateStmt.run(sBefore, sAfter, rBefore, rAfter, tx.id);
  }
}

function processAllEmployeeCycles(simOverride?: string): number {
  const brand = db.prepare('SELECT * FROM sandbox_brand WHERE id = 1').get() as {
    sim_date: string;
  };
  let refDate = brand?.sim_date || todayYMD();
  if (simOverride !== undefined) {
    db.prepare('UPDATE sandbox_brand SET sim_date = ? WHERE id = 1').run(simOverride);
    refDate = simOverride || todayYMD();
  }

  const emps = db
    .prepare("SELECT * FROM sandbox_accounts WHERE tab_id = 'employees' AND deleted_at IS NULL AND active = 1")
    .all() as unknown as SandboxAccountRow[];

  let triggered = 0;
  for (const emp of emps) {
    const monthlySal = Math.max(0, Number(emp.monthly_salary || 0));
    const unit = emp.duration_unit || 'month';
    const durVal = Math.max(1, Number(emp.duration_value || 1));
    let startDate = emp.start_date || refDate;
    let nextDue = emp.next_due_date || addCycleYMD(startDate, unit, durVal, emp.pay_day);
    let cycles = Number(emp.cycles_completed || 0);
    let lastAccrued = emp.last_accrued_date || '';

    let guard = 0;
    while (nextDue && refDate >= nextDue && guard < 120) {
      guard++;
      const dueDate = nextDue;
      cycles += 1;
      if (monthlySal > 0) {
        const maxSeqRow = db
          .prepare('SELECT COALESCE(MAX(seq_order), 0) AS m FROM sandbox_transactions')
          .get() as {m: number};
        const txId = uid('SAL_');
        const note = encryptField(`Salary due for completed period (${dueDate} Cycle #${cycles})`);
        const details = encryptField(
          JSON.stringify({
            Employee: emp.name,
            'Period Completed': dueDate,
            'Monthly Salary': String(monthlySal),
            Cycle: `#${cycles}`,
          })
        );
        db.prepare(
          `INSERT INTO sandbox_transactions (
            id, date, time, timestamp, seq_order,
            from_tab_id, from_account_id, to_tab_id, to_account_id, from_name, to_name,
            original_amount, commission_percent, commission_amount, my_money, deducted_amount,
            receiver_credited, amount, encrypted_note, encrypted_details, tx_type
          ) VALUES (?, ?, ?, ?, ?, 'employees', ?, 'salary_accrual', ?, ?, ?, ?, 0, 0, ?, ?, 0, ?, ?, ?, 'Salary Due')`
        ).run(
          txId,
          dueDate,
          new Date().toLocaleTimeString('en-US'),
          new Date().toISOString(),
          (maxSeqRow?.m || 0) + 1,
          emp.id,
          emp.id,
          emp.name,
          `Monthly Salary Due (${dueDate})`,
          monthlySal,
          monthlySal,
          monthlySal,
          monthlySal,
          note,
          details
        );
        triggered += 1;
      }
      lastAccrued = dueDate;
      nextDue = addCycleYMD(dueDate, unit, durVal, emp.pay_day);
    }

    db.prepare(
      'UPDATE sandbox_accounts SET start_date = ?, next_due_date = ?, cycles_completed = ?, last_accrued_date = ? WHERE id = ?'
    ).run(startDate, nextDue, cycles, lastAccrued, emp.id);
  }
  recalculateAllSnapshots();
  return triggered;
}

function upsertAccountPayload(data: Record<string, unknown>): SandboxAccountRow {
  const id = String(data.id || uid('ACC_')).trim();
  const tabId = String(data.tab_id || data.tabId || '').trim();
  if (!BASE_TAB_IDS.includes(tabId)) {
    throw new Error(`Invalid tab_id: ${tabId}`);
  }
  const name = String(data.name || '').trim();
  if (!name) {
    throw new Error('Account name is required.');
  }
  const existing = db.prepare('SELECT id FROM sandbox_accounts WHERE id = ?').get(id);
  const opening = Number(data.opening || 0);
  const active = data.active === false || data.active === 0 ? 0 : 1;
  const monthlySalary = Number(data.monthlySalary || 0);
  const startDate = String(data.startDate || '');
  const payDay = data.payDay !== undefined && data.payDay !== null ? Number(data.payDay) : null;
  const durationUnit = String(data.durationUnit || 'month');
  const durationValue = Math.max(1, Number(data.durationValue || 1));
  const nextDueDate = String(data.nextDueDate || '');
  const cyclesCompleted = Number(data.cyclesCompleted || 0);
  const lastAccruedDate = String(data.lastAccruedDate || '');
  const deactivatedDate = String(data.deactivatedDate || '');
  const reactivatedDate = String(data.reactivatedDate || '');

  if (existing) {
    db.prepare(
      `UPDATE sandbox_accounts SET
        tab_id = ?, name = ?, opening = ?, active = ?, monthly_salary = ?, start_date = ?,
        pay_day = ?, duration_unit = ?, duration_value = ?, next_due_date = ?,
        cycles_completed = ?, last_accrued_date = ?, deactivated_date = ?, reactivated_date = ?, deleted_at = NULL
       WHERE id = ?`
    ).run(
      tabId,
      name,
      opening,
      active,
      monthlySalary,
      startDate,
      payDay,
      durationUnit,
      durationValue,
      nextDueDate,
      cyclesCompleted,
      lastAccruedDate,
      deactivatedDate,
      reactivatedDate,
      id
    );
  } else {
    db.prepare(
      `INSERT INTO sandbox_accounts (
        id, tab_id, name, opening, active, monthly_salary, start_date, pay_day,
        duration_unit, duration_value, next_due_date, cycles_completed, last_accrued_date,
        deactivated_date, reactivated_date, deleted_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
    ).run(
      id,
      tabId,
      name,
      opening,
      active,
      monthlySalary,
      startDate,
      payDay,
      durationUnit,
      durationValue,
      nextDueDate,
      cyclesCompleted,
      lastAccruedDate,
      deactivatedDate,
      reactivatedDate,
      new Date().toISOString()
    );
  }
  return db.prepare('SELECT * FROM sandbox_accounts WHERE id = ?').get(id) as unknown as SandboxAccountRow;
}

function upsertTransactionPayload(data: Record<string, unknown>): SandboxTxRow {
  const id = String(data.id || uid('TX_')).trim();
  const fromObj = (data.from as Record<string, unknown>) || {};
  const toObj = (data.to as Record<string, unknown>) || {};
  const fromTabId = String(fromObj.tabId || data.from_tab_id || '').trim();
  const fromAccountId = String(fromObj.accountId || data.from_account_id || '').trim();
  const toTabId = String(toObj.tabId || data.to_tab_id || '').trim();
  const toAccountId = String(toObj.accountId || data.to_account_id || '').trim();

  const existing = db.prepare('SELECT seq_order FROM sandbox_transactions WHERE id = ?').get(id) as
    | {seq_order: number}
    | undefined;
  const maxSeqRow = db
    .prepare('SELECT COALESCE(MAX(seq_order), 0) AS m FROM sandbox_transactions')
    .get() as {m: number};
  const seqOrder = Number(data.seq_order || existing?.seq_order || (maxSeqRow?.m || 0) + 1);

  const noteStr = String(data.note || '');
  const detailsObj = data.details && typeof data.details === 'object' ? data.details : {};
  const encNote = noteStr ? encryptField(noteStr) : '';
  const encDetails = Object.keys(detailsObj).length > 0 ? encryptField(JSON.stringify(detailsObj)) : '';

  const date = String(data.date || todayYMD());
  const time = String(data.time || '');
  const timestamp = String(data.timestamp || new Date().toISOString());
  const fromName = String(data.fromName || '');
  const toName = String(data.toName || '');
  const originalAmount = Number(data.originalAmount || 0);
  const commissionPercent = Number(data.commissionPercent || 0);
  const commissionAmount = Number(data.commissionAmount || 0);
  const myMoney = Number(data.myMoney || 0);
  const deductedAmount = Number(data.deductedAmount || 0);
  const receiverCredited = Number(data.receiverCredited || 0);
  const amount = Number(data.amount || 0);
  const txType = String(data.type || 'Transfer');

  if (existing) {
    db.prepare(
      `UPDATE sandbox_transactions SET
        date = ?, time = ?, timestamp = ?, seq_order = ?,
        from_tab_id = ?, from_account_id = ?, to_tab_id = ?, to_account_id = ?,
        from_name = ?, to_name = ?, original_amount = ?, commission_percent = ?,
        commission_amount = ?, my_money = ?, deducted_amount = ?, receiver_credited = ?,
        amount = ?, encrypted_note = ?, encrypted_details = ?, tx_type = ?, deleted_at = NULL
       WHERE id = ?`
    ).run(
      date,
      time,
      timestamp,
      seqOrder,
      fromTabId,
      fromAccountId,
      toTabId,
      toAccountId,
      fromName,
      toName,
      originalAmount,
      commissionPercent,
      commissionAmount,
      myMoney,
      deductedAmount,
      receiverCredited,
      amount,
      encNote,
      encDetails,
      txType,
      id
    );
  } else {
    db.prepare(
      `INSERT INTO sandbox_transactions (
        id, date, time, timestamp, seq_order,
        from_tab_id, from_account_id, to_tab_id, to_account_id,
        from_name, to_name, original_amount, commission_percent,
        commission_amount, my_money, deducted_amount, receiver_credited,
        amount, encrypted_note, encrypted_details, tx_type, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    ).run(
      id,
      date,
      time,
      timestamp,
      seqOrder,
      fromTabId,
      fromAccountId,
      toTabId,
      toAccountId,
      fromName,
      toName,
      originalAmount,
      commissionPercent,
      commissionAmount,
      myMoney,
      deductedAmount,
      receiverCredited,
      amount,
      encNote,
      encDetails,
      txType
    );
  }
  return db.prepare('SELECT * FROM sandbox_transactions WHERE id = ?').get(id) as unknown as SandboxTxRow;
}

function seedInitialLedgerRecordsIfEmpty() {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM sandbox_accounts').get() as {c: number}).c;
  if (count > 0) return;

  const sampleAccounts = [
    {id: 'ACC_PARTY_1', tab_id: 'parties', name: 'Tehran Meat Co', opening: 0},
    {id: 'ACC_SARAF_1', tab_id: 'saraf', name: 'Al-Noor Saraf', opening: 500000},
    {id: 'ACC_MY_1', tab_id: 'myacc', name: 'Main Business Acc', opening: 250000},
    {id: 'ACC_COMM_1', tab_id: 'commission', name: 'Karachi Commission Agent', opening: 0},
    {id: 'ACC_CASH_1', tab_id: 'cash', name: 'Office Cash Drawer', opening: 150000},
    {id: 'ACC_SUP_1', tab_id: 'supplier', name: 'Bilal Livestock Supplier', opening: 200000},
    {id: 'ACC_TRANS_1', tab_id: 'transport', name: 'Pak-Iran Freight Lines', opening: 80000},
    {id: 'ACC_CLR_1', tab_id: 'clearing', name: 'Taftan Customs Clearing', opening: 60000},
    {id: 'ACC_CMP_1', tab_id: 'company', name: 'Al-Kareem Processing', opening: 120000},
    {id: 'ACC_WST_1', tab_id: 'waste', name: 'City Offals Buyer', opening: 0},
    {id: 'ACC_EXP_1', tab_id: 'expenses', name: 'Office & Fuel Expenses', opening: 0},
  ];
  for (const a of sampleAccounts) {
    upsertAccountPayload(a);
  }
  const today = todayYMD();
  upsertAccountPayload({
    id: 'ACC_EMP_1',
    tab_id: 'employees',
    name: 'Imran Khan (Manager)',
    opening: 0,
    active: true,
    monthlySalary: 65000,
    startDate: today,
    payDay: new Date().getDate(),
    durationUnit: 'month',
    durationValue: 1,
    nextDueDate: addCycleYMD(today, 'month', 1, new Date().getDate()),
  });
  recalculateAllSnapshots();
}

seedInitialLedgerRecordsIfEmpty();

function requireSandboxAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) {
    res.status(401).json({detail: 'Authentication credentials were not provided.'});
    return;
  }
  const token = auth.slice(7).trim();
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({detail: 'Invalid or expired JWT token.'});
    return;
  }
  const user = db.prepare('SELECT * FROM sandbox_users WHERE id = ?').get(payload.sub) as
    | SandboxUserRow
    | undefined;
  if (!user || user.active !== 1) {
    res.status(403).json({detail: 'Account disabled or not found.'});
    return;
  }
  req.sandboxUser = user;
  req.sandboxPermissions = parseUserPerms(user);
  next();
}

function requireSandboxAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.sandboxUser || req.sandboxUser.role !== 'admin') {
    res.status(403).json({detail: 'Admin access required.'});
    return;
  }
  next();
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api/sandbox', express.json({limit: '4mb'}));

  // Source Explorer & ZIP Endpoints
  app.get('/api/project/files', (_req: Request, res: Response) => {
    const backend = collectFiles('backend');
    const mobile_flutter = collectFiles('mobile_flutter');
    res.json({backend, mobile_flutter});
  });

  app.get('/api/project/file', (req: Request, res: Response) => {
    const rawPath = req.query.path;
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      res.status(400).json({error: 'Missing file path parameter.'});
      return;
    }

    const resolved = resolveAllowedFile(rawPath);
    if (!resolved) {
      res.status(404).json({error: 'Requested file not found.'});
      return;
    }

    const content = fs.readFileSync(resolved, 'utf8');
    const stat = fs.statSync(resolved);
    res.json({
      path: rawPath.replace(/\\/g, '/').replace(/^\/+/, ''),
      size: stat.size,
      content,
    });
  });

  app.get('/api/download/backend.zip', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const buffer = await buildArchiveBuffer(['backend']);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="haji-ali-akbar-django-backend.zip"'
      );
      res.send(buffer);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/download/flutter.zip', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const buffer = await buildArchiveBuffer(['mobile_flutter']);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="haji-ali-akbar-flutter-app.zip"'
      );
      res.send(buffer);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/download/all.zip', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const buffer = await buildArchiveBuffer(['backend', 'mobile_flutter']);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="haji-ali-akbar-mobile-django-suite.zip"'
      );
      res.send(buffer);
    } catch (error) {
      next(error);
    }
  });

  // =========================================================================
  // Live Django-Compatible API Routes (SQLite + RBAC + Encrypted Fields)
  // =========================================================================

  app.get('/api/sandbox/bootstrap-status/', (_req: Request, res: Response) => {
    const admin = db.prepare("SELECT id, name, phone FROM sandbox_users WHERE role = 'admin'").get() as
      | {id: string; name: string; phone: string}
      | undefined;
    res.json({
      adminConfigured: Boolean(admin),
      adminPhoneHint: admin ? admin.phone : null,
    });
  });

  app.post('/api/sandbox/bootstrap-admin/', (req: Request, res: Response) => {
    const existingAdmin = db.prepare("SELECT id FROM sandbox_users WHERE role = 'admin'").get();
    if (existingAdmin) {
      res.status(409).json({detail: 'Admin is already configured. Sign in with your Admin credentials.'});
      return;
    }
    const name = String(req.body?.name || '').trim();
    const phone = String(req.body?.phone || '').trim();
    const password = String(req.body?.password || '');
    if (!name || !phone || password.length < 6) {
      res.status(400).json({detail: 'Admin Name, Phone Number, and Password (min 6 chars) are required.'});
      return;
    }
    const pwHash = hashPassword(password);
    const perms = JSON.stringify({...defaultPerms('edit'), manage_users: 'edit'});
    db.prepare(
      `INSERT INTO sandbox_users (id, name, phone, role, active, password_hash, permissions_json, created_at)
       VALUES ('ADMIN_ROOT', ?, ?, 'admin', 1, ?, ?, ?)`
    ).run(name, phone, pwHash, perms, new Date().toISOString());

    const user = db.prepare("SELECT * FROM sandbox_users WHERE id = 'ADMIN_ROOT'").get() as unknown as SandboxUserRow;
    const access = signToken({sub: user.id, role: user.role, exp: Date.now() + 86400_000});
    res.status(201).json({
      access,
      user: serializeUser(user),
      visibleTabs: CONTROLLABLE_TAB_IDS.concat('manage_users'),
    });
  });

  app.post('/api/sandbox/auth/login/', (req: Request, res: Response) => {
    const phone = String(req.body?.phone || '').trim();
    const password = String(req.body?.password || '');
    if (!phone || !password) {
      res.status(400).json({detail: 'Phone number and password are required.'});
      return;
    }
    const user = db
      .prepare('SELECT * FROM sandbox_users WHERE lower(phone) = lower(?)')
      .get(phone) as unknown as SandboxUserRow | undefined;
    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({detail: 'Invalid phone number or password.'});
      return;
    }
    if (user.active !== 1) {
      res.status(403).json({detail: 'This user account has been disabled by Admin.'});
      return;
    }
    const access = signToken({sub: user.id, role: user.role, exp: Date.now() + 86400_000});
    const visibleTabs =
      user.role === 'admin'
        ? [...CONTROLLABLE_TAB_IDS, 'manage_users']
        : CONTROLLABLE_TAB_IDS.filter((t) => canViewTab(user, t));
    res.json({
      access,
      user: serializeUser(user),
      visibleTabs,
    });
  });

  app.get('/api/sandbox/users/', requireSandboxAuth, requireSandboxAdmin, (_req: AuthenticatedRequest, res: Response) => {
    const users = db
      .prepare("SELECT * FROM sandbox_users WHERE role != 'admin' ORDER BY created_at ASC")
      .all() as unknown as SandboxUserRow[];
    res.json(users.map(serializeUser));
  });

  app.post('/api/sandbox/users/', requireSandboxAuth, requireSandboxAdmin, (req: AuthenticatedRequest, res: Response) => {
    const name = String(req.body?.name || '').trim();
    const phone = String(req.body?.phone || '').trim();
    const password = String(req.body?.password || '');
    const permissions = req.body?.permissions || defaultPerms('view');

    if (!name || !phone || password.length < 6) {
      res.status(400).json({detail: 'Name, Phone Number, and Password (min 6 chars) are required.'});
      return;
    }
    const dup = db.prepare('SELECT id FROM sandbox_users WHERE lower(phone) = lower(?)').get(phone);
    if (dup) {
      res.status(400).json({detail: 'Another account already uses this phone number.'});
      return;
    }
    const id = uid('USR_');
    const cleanPerms: Record<string, string> = {};
    for (const tabId of CONTROLLABLE_TAB_IDS) {
      const val = permissions[tabId];
      cleanPerms[tabId] = val === 'hide' || val === 'view' || val === 'edit' ? val : 'view';
    }
    db.prepare(
      `INSERT INTO sandbox_users (id, name, phone, role, active, password_hash, permissions_json, created_at)
       VALUES (?, ?, ?, 'user', 1, ?, ?, ?)`
    ).run(id, name, phone, hashPassword(password), JSON.stringify(cleanPerms), new Date().toISOString());

    const created = db.prepare('SELECT * FROM sandbox_users WHERE id = ?').get(id) as unknown as SandboxUserRow;
    res.status(201).json(serializeUser(created));
  });

  app.patch('/api/sandbox/users/:userId/', requireSandboxAuth, requireSandboxAdmin, (req: AuthenticatedRequest, res: Response) => {
    const user = db
      .prepare("SELECT * FROM sandbox_users WHERE id = ? AND role = 'user'")
      .get(req.params.userId) as unknown as SandboxUserRow | undefined;
    if (!user) {
      res.status(404).json({detail: 'User not found.'});
      return;
    }
    const name = req.body?.name !== undefined ? String(req.body.name).trim() : user.name;
    const phone = req.body?.phone !== undefined ? String(req.body.phone).trim() : user.phone;
    const dup = db
      .prepare('SELECT id FROM sandbox_users WHERE lower(phone) = lower(?) AND id != ?')
      .get(phone, user.id);
    if (dup) {
      res.status(400).json({detail: 'Another account already uses this phone number.'});
      return;
    }
    const active = req.body?.active !== undefined ? (req.body.active ? 1 : 0) : user.active;
    let permsJson = user.permissions_json;
    if (req.body?.permissions) {
      const cleanPerms: Record<string, string> = {};
      for (const tabId of CONTROLLABLE_TAB_IDS) {
        const val = req.body.permissions[tabId];
        cleanPerms[tabId] = val === 'hide' || val === 'view' || val === 'edit' ? val : 'view';
      }
      permsJson = JSON.stringify(cleanPerms);
    }
    const pwHash =
      req.body?.password && String(req.body.password).length >= 6
        ? hashPassword(String(req.body.password))
        : user.password_hash;

    db.prepare(
      'UPDATE sandbox_users SET name = ?, phone = ?, active = ?, password_hash = ?, permissions_json = ? WHERE id = ?'
    ).run(name, phone, active, pwHash, permsJson, user.id);

    const updated = db.prepare('SELECT * FROM sandbox_users WHERE id = ?').get(user.id) as unknown as SandboxUserRow;
    res.json(serializeUser(updated));
  });

  app.post('/api/sandbox/users/:userId/toggle-active/', requireSandboxAuth, requireSandboxAdmin, (req: AuthenticatedRequest, res: Response) => {
    const user = db
      .prepare("SELECT * FROM sandbox_users WHERE id = ? AND role = 'user'")
      .get(req.params.userId) as unknown as SandboxUserRow | undefined;
    if (!user) {
      res.status(404).json({detail: 'User not found.'});
      return;
    }
    const nextActive = user.active === 1 ? 0 : 1;
    db.prepare('UPDATE sandbox_users SET active = ? WHERE id = ?').run(nextActive, user.id);
    const updated = db.prepare('SELECT * FROM sandbox_users WHERE id = ?').get(user.id) as unknown as SandboxUserRow;
    res.json(serializeUser(updated));
  });

  app.delete('/api/sandbox/users/:userId/', requireSandboxAuth, requireSandboxAdmin, (req: AuthenticatedRequest, res: Response) => {
    db.prepare("DELETE FROM sandbox_users WHERE id = ? AND role = 'user'").run(req.params.userId);
    res.status(204).end();
  });

  app.post('/api/sandbox/employees/process-cycles/', requireSandboxAuth, (req: AuthenticatedRequest, res: Response) => {
    if (!canEditTab(req.sandboxUser!, 'employees')) {
      res.status(403).json({detail: 'Access denied: cannot modify employee cycles.'});
      return;
    }
    const action = String(req.body?.action || 'process');
    const brand = db.prepare('SELECT sim_date FROM sandbox_brand WHERE id = 1').get() as {sim_date: string};
    let triggered = 0;
    if (action === 'reset') {
      triggered = processAllEmployeeCycles('');
    } else if (action === 'advance') {
      const curSim = brand?.sim_date || todayYMD();
      const empId = req.body?.employeeId ? String(req.body.employeeId) : '';
      let nextSim = addCycleYMD(curSim, 'month', 1, null);
      if (empId) {
        const emp = db
          .prepare("SELECT * FROM sandbox_accounts WHERE id = ? AND tab_id = 'employees' AND deleted_at IS NULL")
          .get(empId) as unknown as SandboxAccountRow | undefined;
        if (emp && emp.next_due_date && emp.next_due_date > curSim) {
          nextSim = emp.next_due_date;
        } else if (emp) {
          nextSim = addCycleYMD(curSim, emp.duration_unit, emp.duration_value, emp.pay_day);
        }
      }
      triggered = processAllEmployeeCycles(nextSim);
    } else {
      triggered = processAllEmployeeCycles();
    }
    const updatedBrand = db.prepare('SELECT sim_date FROM sandbox_brand WHERE id = 1').get() as {sim_date: string};
    res.json({triggered, simDate: updatedBrand?.sim_date || ''});
  });

  app.post('/api/sandbox/sync/push/', requireSandboxAuth, (req: AuthenticatedRequest, res: Response) => {
    const ops = Array.isArray(req.body?.operations) ? req.body.operations : [];
    const results: Array<{clientOpId: string; status: string; reason?: string}> = [];
    const user = req.sandboxUser!;

    for (const op of ops) {
      const opId = String(op.clientOpId || '');
      const entityType = String(op.entityType || '');
      const entityId = String(op.entityId || '');
      const action = String(op.action || '');
      const payload = (op.payload || {}) as Record<string, unknown>;
      if (!opId) continue;

      const exists = db.prepare('SELECT client_op_id FROM sandbox_sync_logs WHERE client_op_id = ?').get(opId);
      if (exists) {
        results.push({clientOpId: opId, status: 'already_synced'});
        continue;
      }

      try {
        if (entityType === 'account') {
          if (action === 'delete') {
            const acc = db.prepare('SELECT * FROM sandbox_accounts WHERE id = ?').get(entityId) as
              | SandboxAccountRow
              | undefined;
            if (acc) {
              if (!canEditTab(user, acc.tab_id)) {
                throw new Error('Access denied for account delete.');
              }
              db.prepare('UPDATE sandbox_accounts SET deleted_at = ? WHERE id = ?').run(
                new Date().toISOString(),
                entityId
              );
            }
          } else {
            const tabId = String(payload.tab_id || payload.tabId || '');
            if (!canEditTab(user, tabId)) {
              throw new Error('Access denied for account write.');
            }
            upsertAccountPayload({...payload, id: entityId || payload.id});
          }
        } else if (entityType === 'transaction') {
          if (action === 'delete') {
            const tx = db.prepare('SELECT * FROM sandbox_transactions WHERE id = ?').get(entityId) as
              | SandboxTxRow
              | undefined;
            if (tx) {
              if (!canMutateTxTabs(user, tx.from_tab_id, tx.to_tab_id)) {
                throw new Error('Access denied for transaction delete.');
              }
              db.prepare('UPDATE sandbox_transactions SET deleted_at = ? WHERE id = ?').run(
                new Date().toISOString(),
                entityId
              );
            }
          } else {
            const fromRef = (payload.from as Record<string, unknown>) || {};
            const toRef = (payload.to as Record<string, unknown>) || {};
            const ft = String(fromRef.tabId || payload.from_tab_id || '');
            const tt = String(toRef.tabId || payload.to_tab_id || '');
            if (!canMutateTxTabs(user, ft, tt)) {
              throw new Error('Access denied for transaction write.');
            }
            upsertTransactionPayload({...payload, id: entityId || payload.id});
          }
        } else if (entityType === 'brand') {
          if (user.role !== 'admin') {
            throw new Error('Only Admin can modify brand settings.');
          }
          if (payload.logoBase64 !== undefined) {
            const val = String(payload.logoBase64 || '');
            db.prepare('UPDATE sandbox_brand SET encrypted_logo_base64 = ? WHERE id = 1').run(
              val ? encryptField(val) : ''
            );
          }
          if (payload.logoSize !== undefined) {
            const sz = Math.max(22, Math.min(96, Number(payload.logoSize || 36)));
            db.prepare('UPDATE sandbox_brand SET logo_size = ? WHERE id = 1').run(sz);
          }
          if (payload.simDate !== undefined) {
            db.prepare('UPDATE sandbox_brand SET sim_date = ? WHERE id = 1').run(String(payload.simDate || ''));
          }
        }

        db.prepare(
          'INSERT INTO sandbox_sync_logs (client_op_id, user_id, entity_type, entity_id, action, processed_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(opId, user.id, entityType, entityId, action, new Date().toISOString());
        results.push({clientOpId: opId, status: 'synced'});
      } catch (err) {
        results.push({
          clientOpId: opId,
          status: 'rejected',
          reason: err instanceof Error ? err.message : 'Sync failed',
        });
      }
    }

    processAllEmployeeCycles();
    recalculateAllSnapshots();
    res.json({results, serverTime: new Date().toISOString()});
  });

  app.get('/api/sandbox/sync/pull/', requireSandboxAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.sandboxUser!;
    processAllEmployeeCycles();
    recalculateAllSnapshots();

    const allowedTabs = BASE_TAB_IDS.filter((t) => canViewTab(user, t));
    const allAccounts = db
      .prepare('SELECT * FROM sandbox_accounts WHERE deleted_at IS NULL ORDER BY created_at ASC, id ASC')
      .all() as unknown as SandboxAccountRow[];
    const accounts = allAccounts.filter((a) => allowedTabs.includes(a.tab_id)).map(serializeAccount);

    const allTxs = db
      .prepare(
        'SELECT * FROM sandbox_transactions WHERE deleted_at IS NULL ORDER BY seq_order ASC, timestamp ASC, id ASC'
      )
      .all() as unknown as SandboxTxRow[];
    const transactions = allTxs.filter((tx) => canViewTx(user, tx)).map(serializeTx);

    const brandRow = db.prepare('SELECT * FROM sandbox_brand WHERE id = 1').get() as {
      encrypted_logo_base64: string;
      logo_size: number;
      sim_date: string;
    };

    const visibleTabs =
      user.role === 'admin'
        ? [...CONTROLLABLE_TAB_IDS, 'manage_users']
        : CONTROLLABLE_TAB_IDS.filter((t) => canViewTab(user, t));

    const payload: Record<string, unknown> = {
      user: serializeUser(user),
      visibleTabs,
      accounts,
      transactions,
      brand: {
        logoBase64: decryptField(brandRow?.encrypted_logo_base64 || ''),
        logoSize: Number(brandRow?.logo_size || 36),
        simDate: brandRow?.sim_date || '',
      },
      serverTime: new Date().toISOString(),
    };

    if (user.role === 'admin') {
      const subUsers = db
        .prepare("SELECT * FROM sandbox_users WHERE role != 'admin' ORDER BY created_at ASC")
        .all() as unknown as SandboxUserRow[];
      payload.users = subUsers.map(serializeUser);
    }

    res.json(payload);
  });

  app.post('/api/sandbox/reset/', requireSandboxAuth, requireSandboxAdmin, (_req: AuthenticatedRequest, res: Response) => {
    db.exec(`
      DELETE FROM sandbox_sync_logs;
      DELETE FROM sandbox_transactions;
      DELETE FROM sandbox_accounts;
      UPDATE sandbox_brand SET encrypted_logo_base64 = '', logo_size = 36, sim_date = '' WHERE id = 1;
    `);
    seedInitialLedgerRecordsIfEmpty();
    res.json({reset: true});
  });

  if (process.env.NODE_ENV !== 'production') {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(WORKSPACE_ROOT, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Server error:', err.message);
    res.status(500).json({error: 'Internal server error.'});
  });

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
