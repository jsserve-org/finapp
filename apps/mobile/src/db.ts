import type { Account, SyncResponse, Transaction } from "@ledgerly/contracts";
import type { Holding } from "./finance";
import * as SQLite from "expo-sqlite";
import { canCheckBalance } from "./easyBalance";

const database = SQLite.openDatabaseSync("ledgerly.db");

export function initializeDatabase() {
  database.execSync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS cache (kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind, id));
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS outbox (mutation_id TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  database.withTransactionSync(() => {
    const legacy = readCache<StoredRecurringPayment>("recurring");
    for (const payment of legacy) {
      const nextDate = recurringDate(payment.nextDate);
      if (!nextDate) continue;
      const normalized = { ...payment, nextDate };
      database.runSync("INSERT OR IGNORE INTO cache(kind, id, value) VALUES ('recurringPayment', ?, ?)", payment.id, JSON.stringify(normalized));
      queueRecurringPayment(normalized);
      database.runSync("DELETE FROM cache WHERE kind = 'recurring' AND id = ?", payment.id);
    }
  });
}

export function readCache<T>(kind: "account" | "transaction" | "recurring" | "recurringPayment" | "stockHolding"): T[] {
  return database.getAllSync<{ value: string }>("SELECT value FROM cache WHERE kind = ?", kind).map((row) => JSON.parse(row.value) as T);
}

export function applySync(result: SyncResponse) {
  database.withTransactionSync(() => {
    for (const change of result.changes) {
      if (change.action === "delete") database.runSync("DELETE FROM cache WHERE kind = ? AND id = ?", change.entity, change.entityId);
      else database.runSync("INSERT OR REPLACE INTO cache(kind, id, value) VALUES (?, ?, ?)", change.entity, change.entityId, JSON.stringify(change.value));
    }
    database.runSync("INSERT OR REPLACE INTO settings(key, value) VALUES ('cursor', ?)", result.cursor);
  });
}

export const cachedAccounts = () => readCache<Account>("account");

/** Replace only the balance that was reviewed. A purchase or sync invalidates the review. */
export function applyEasyBalance(reviewed: Account, amountMinor: number) {
  if (!canCheckBalance(reviewed) || !Number.isSafeInteger(amountMinor) ||
      !Number.isSafeInteger(amountMinor - reviewed.balance.amountMinor)) {
    throw new Error("Invalid TWD balance");
  }
  if (amountMinor === reviewed.balance.amountMinor) return "unchanged";

  const updated: Account = {
    ...reviewed, balance: { ...reviewed.balance, amountMinor }, updatedAt: new Date().toISOString(),
  };
  const mutationId = `balance-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const operation = { mutationId, entity: "account", action: "upsert", entityId: reviewed.id, value: updated, baseVersion: 0 };
  let saved = false;
  database.withTransactionSync(() => {
    const result = database.runSync(
      "UPDATE cache SET value = ? WHERE kind = 'account' AND id = ? AND value = ?",
      JSON.stringify(updated), reviewed.id, JSON.stringify(reviewed),
    );
    if (!result.changes) return;
    database.runSync("INSERT INTO outbox(mutation_id, value) VALUES (?, ?)", mutationId, JSON.stringify(operation));
    saved = true;
  });
  return saved ? "saved" : "stale";
}

export const cachedTransactions = () => readCache<Transaction>("transaction");
export const cursor = () => database.getFirstSync<{ value: string }>("SELECT value FROM settings WHERE key = 'cursor'")?.value;
export type RecurringPayment = {
  id: string;
  name: string;
  amountMinor: number;
  currency: string;
  frequency: "weekly" | "everyTwoWeeks" | "monthly" | "yearly" | "everyTwoYears";
  nextDate: string;
  accountId?: string;
  category: string;
  isActive: boolean;
};
type StoredRecurringPayment = Omit<RecurringPayment, "nextDate"> & { nextDate: string | number };
function recurringDate(value: string | number): string | undefined {
  const timestamp = typeof value === "number" ? Date.UTC(2001, 0, 1) + value * 1000 : Date.parse(value);
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}
export const cachedRecurringPayments = () => readCache<StoredRecurringPayment>("recurringPayment").map((payment) => ({
  ...payment,
  nextDate: recurringDate(payment.nextDate) ?? "",
}));
function queueRecurringPayment(payment: RecurringPayment) {
  const nextDate = recurringDate(payment.nextDate);
  if (!nextDate) throw new Error("Recurring payment has an invalid next date");
  const value = { ...payment, nextDate: (Date.parse(nextDate) - Date.UTC(2001, 0, 1)) / 1000 };
  const operation = { mutationId: `mutation-${payment.id}`, entity: "recurringPayment", action: "upsert", entityId: payment.id, value, baseVersion: 0 };
  database.runSync("INSERT OR IGNORE INTO outbox(mutation_id, value) VALUES (?, ?)", operation.mutationId, JSON.stringify(operation));
}
export function createRecurringPayment(input: Omit<RecurringPayment, "id" | "isActive">) {
  const payment: RecurringPayment = { ...input, id: `recurring-${Date.now()}-${Math.random().toString(36).slice(2)}`, isActive: true };
  database.withTransactionSync(() => {
    database.runSync("INSERT INTO cache(kind, id, value) VALUES ('recurringPayment', ?, ?)", payment.id, JSON.stringify(payment));
    queueRecurringPayment(payment);
  });
  return payment;
}
export function createLocalAccount(input: { name: string; institution: string; kind: Account["kind"]; amountMinor: number; currency: string }) {
  const account: Account = { id: `local-${Date.now()}-${Math.random().toString(36).slice(2)}`, name: input.name, institution: input.institution || "Manual", kind: input.kind, balance: { amountMinor: input.amountMinor, currency: input.currency.toUpperCase() }, updatedAt: new Date().toISOString() };
  database.runSync("INSERT INTO cache(kind, id, value) VALUES ('account', ?, ?)", account.id, JSON.stringify(account));
  const operation = { mutationId: `mutation-${account.id}`, entity: "account", action: "upsert", entityId: account.id, value: account, baseVersion: 0 };
  database.runSync("INSERT OR REPLACE INTO outbox(mutation_id, value) VALUES (?, ?)", operation.mutationId, JSON.stringify(operation));
  return account;
}
// Match sync.exchange's 100-operation limit and keep dependent writes in insertion order.
export const pendingOperations = () => database.getAllSync<{ value: string }>("SELECT value FROM outbox ORDER BY rowid LIMIT 100").map((row) => JSON.parse(row.value));
export function acceptMutations(ids: string[]) { database.withTransactionSync(() => { for (const id of ids) database.runSync("DELETE FROM outbox WHERE mutation_id = ?", id); }); }

export const cachedHoldings = () => readCache<Holding>("stockHolding");
export const readSetting = (key: string) => database.getFirstSync<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value;
export function writeSetting(key: string, value: string) { database.runSync("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)", key, value); }

export function createLocalTransaction(input: { accountId: string; description: string; amountMinor: number }) {
  if (!input.description.trim() || !Number.isSafeInteger(input.amountMinor) || input.amountMinor === 0) throw new Error("Enter a description and valid amount");
  const row = database.getFirstSync<{ value: string }>("SELECT value FROM cache WHERE kind = 'account' AND id = ?", input.accountId);
  const account: Account | null = row ? JSON.parse(row.value) : null;
  if (!account || account.id !== input.accountId) throw new Error("Choose an existing account");
  const balance = account.balance.amountMinor + input.amountMinor;
  if (!Number.isSafeInteger(balance)) throw new Error("Account balance is too large");
  const now = new Date().toISOString();
  const id = `manual-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const transaction: Transaction & { balanceImpactMinor: number } = { id, accountId: account.id, description: input.description.trim(), amount: { amountMinor: input.amountMinor, currency: account.balance.currency }, bookedAt: now, updatedAt: now, pending: false, source: "manual", balanceImpactMinor: input.amountMinor };
  const updatedAccount: Account = { ...account, balance: { ...account.balance, amountMinor: balance }, updatedAt: now };
  database.withTransactionSync(() => {
    database.runSync("INSERT OR REPLACE INTO cache(kind, id, value) VALUES ('account', ?, ?)", account.id, JSON.stringify(updatedAccount));
    database.runSync("INSERT INTO cache(kind, id, value) VALUES ('transaction', ?, ?)", id, JSON.stringify(transaction));
    const accountOp = { mutationId: `account-${id}`, entity: "account", action: "upsert", entityId: account.id, value: updatedAccount, baseVersion: 0 };
    const transactionOp = { mutationId: `transaction-${id}`, entity: "transaction", action: "upsert", entityId: id, value: transaction, baseVersion: 0 };
    database.runSync("INSERT INTO outbox(mutation_id, value) VALUES (?, ?), (?, ?)",
      accountOp.mutationId, JSON.stringify(accountOp),
      transactionOp.mutationId, JSON.stringify(transactionOp));
  });
  return transaction;
}
