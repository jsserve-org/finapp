import { expect, it, mock } from "bun:test";
import { Database } from "bun:sqlite";

const sqlite = new Database(":memory:");
mock.module("expo-sqlite", () => ({ openDatabaseSync: () => ({
  execSync: (sql) => sqlite.exec(sql),
  runSync: (sql, ...params) => sqlite.query(sql).run(...params),
  getAllSync: (sql, ...params) => sqlite.query(sql).all(...params),
  getFirstSync: (sql, ...params) => sqlite.query(sql).get(...params),
  withTransactionSync: (callback) => sqlite.transaction(callback)(),
}) }));
const db = await import("./db");

it("queues recurring payments atomically and reads server dates", () => {
  db.initializeDatabase();
  const payment = db.createRecurringPayment({ name: "Rent", amountMinor: 100, currency: "USD", frequency: "monthly", nextDate: "2026-11-01T00:00:00.000Z", category: "Bills" });
  expect(db.cachedRecurringPayments()).toEqual([payment]);
  const operation = db.pendingOperations()[0];
  expect(operation.entity).toBe("recurringPayment");
  expect(operation.value.nextDate).toBe((Date.parse(payment.nextDate) - Date.UTC(2001, 0, 1)) / 1000);
  db.applySync({ cursor: "1", acceptedMutationIds: [], changes: [{ sequence: 1, entity: "recurringPayment", entityId: payment.id, action: "upsert", value: operation.value }] });
  expect(db.cachedRecurringPayments()[0]?.nextDate).toBe(payment.nextDate);
});

it("migrates legacy recurring payments once and preserves them", () => {
  const payment = { id: "legacy", name: "Legacy", nextDate: "2026-11-01T00:00:00.000Z" };
  sqlite.query("INSERT INTO cache VALUES ('recurring', ?, ?)").run(payment.id, JSON.stringify(payment));
  db.initializeDatabase();
  db.initializeDatabase();
  expect(db.cachedRecurringPayments().some((item) => item.id === "legacy")).toBe(true);
  expect(db.pendingOperations().filter((operation) => operation.entityId === "legacy")).toHaveLength(1);
});

it("migrates numeric reference dates and retains invalid legacy rows without syncing null", () => {
  for (const payment of [{ id: "numeric", nextDate: 812851200 }, { id: "invalid-date", nextDate: "garbage" }]) {
    sqlite.query("INSERT INTO cache VALUES ('recurring', ?, ?)").run(payment.id, JSON.stringify(payment));
  }
  db.initializeDatabase();
  const numeric = db.pendingOperations().find((operation) => operation.entityId === "numeric");
  expect(numeric.value.nextDate).toBe(812851200);
  expect(db.cachedRecurringPayments().find((payment) => payment.id === "numeric").nextDate).toBe(new Date(Date.UTC(2001, 0, 1) + 812851200000).toISOString());
  expect(db.pendingOperations().some((operation) => operation.entityId === "invalid-date")).toBe(false);
  expect(sqlite.query("SELECT id FROM cache WHERE kind = 'recurring'").all()).toEqual([{ id: "invalid-date" }]);
});

it("records a transaction and its account balance in one local transaction", () => {
  const account = db.createLocalAccount({ name: "Cash", institution: "Manual", kind: "cash", amountMinor: 10000, currency: "TWD" });
  const transaction = db.createLocalTransaction({ accountId: account.id, description: "Lunch", amountMinor: -1250 });
  expect(transaction.amount).toEqual({ amountMinor: -1250, currency: "TWD" });
  expect(transaction.balanceImpactMinor).toBe(-1250);
  expect(db.cachedAccounts().find(item => item.id === account.id).balance.amountMinor).toBe(8750);
  expect(db.cachedTransactions().some(item => item.id === transaction.id)).toBe(true);
  const queued = db.pendingOperations().filter(item => item.mutationId.includes(transaction.id));
  expect(queued.map(item => item.entity)).toEqual(["account", "transaction"]);
});

it("only reads the requested account and rejects missing or mismatched IDs", () => {
  db.initializeDatabase();
  sqlite.exec("SAVEPOINT lookup");
  try {
    const account = db.createLocalAccount({ name: "Cash", institution: "Manual", kind: "cash", amountMinor: 10000, currency: "TWD" });
    sqlite.query("INSERT INTO cache VALUES ('account', 'wrong', ?)").run(JSON.stringify(account));
    sqlite.exec("INSERT INTO cache VALUES ('account', 'unrelated', 'invalid JSON')");
    const record = accountId => db.createLocalTransaction({ accountId, description: "Lunch", amountMinor: -1250 });
    expect(() => record("missing")).toThrow("Choose an existing account");
    expect(() => record("wrong")).toThrow("Choose an existing account");
    expect(record(account.id).accountId).toBe(account.id);
  } finally {
    sqlite.exec("ROLLBACK TO lookup; RELEASE lookup");
  }
});

it("rolls back the balance and transaction if queueing fails", () => {
  const account = db.createLocalAccount({ name: "Atomic", institution: "Manual", kind: "cash", amountMinor: 10000, currency: "TWD" });
  const before = db.pendingOperations().length;
  sqlite.exec("CREATE TRIGGER fail_transaction_outbox BEFORE INSERT ON outbox WHEN NEW.mutation_id LIKE 'transaction-%' BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  try { expect(() => db.createLocalTransaction({ accountId: account.id, description: "Fail", amountMinor: -100 })).toThrow(); }
  finally { sqlite.exec("DROP TRIGGER fail_transaction_outbox"); }
  expect(db.cachedAccounts().find(item => item.id === account.id).balance.amountMinor).toBe(10000);
  expect(db.cachedTransactions().some(item => item.accountId === account.id)).toBe(false);
  expect(db.pendingOperations()).toHaveLength(before);
});

it("reads only the oldest 100 operations for sync and keeps the rest for later", () => {
  sqlite.exec("SAVEPOINT batch");
  try {
    sqlite.exec("CREATE TEMP TABLE outbox (mutation_id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const ids = Array.from({ length: 105 }, (_, i) => `mutation-${105 - i}`);
    for (const mutationId of ids) sqlite.query("INSERT INTO outbox VALUES (?, ?)").run(mutationId, JSON.stringify({ mutationId }));
    const pending = () => db.pendingOperations().map(item => item.mutationId);
    const first = pending();
    expect(first).toEqual(ids.slice(0, 100));
    expect(pending()).toEqual(first);
    db.acceptMutations(first);
    expect(pending()).toEqual(ids.slice(100));
  } finally {
    sqlite.exec("ROLLBACK TO batch; RELEASE batch");
  }
});

it("applies a reviewed TWD balance once without creating a transaction or losing account details", () => {
  db.initializeDatabase();
  const account = db.createLocalAccount({ name: "Test wallet", institution: "Manual", kind: "cash", amountMinor: 3000, currency: "TWD" });
  const before = db.pendingOperations().length;
  const transactions = db.cachedTransactions();
  expect(db.applyEasyBalance(account, 3000)).toBe("unchanged");
  expect(db.applyEasyBalance(account, 0)).toBe("saved");
  expect(db.applyEasyBalance(account, 0)).toBe("stale");
  const updated = db.cachedAccounts().find(item => item.id === account.id);
  expect(updated).toEqual({ ...account, balance: { amountMinor: 0, currency: "TWD" }, updatedAt: expect.any(String) });
  expect(db.applyEasyBalance(updated, 0)).toBe("unchanged");
  expect(db.cachedTransactions()).toEqual(transactions);
  expect(db.pendingOperations().slice(before)).toEqual([
    expect.objectContaining({ entity: "account", action: "upsert", entityId: account.id, value: updated }),
  ]);
});

it("refuses a stale balance after a purchase, a sync edit or a deletion", () => {
  db.initializeDatabase();
  const account = db.createLocalAccount({ name: "Test card", institution: "Manual", kind: "cash", amountMinor: 1000, currency: "TWD" });
  db.createLocalTransaction({ accountId: account.id, description: "Test purchase", amountMinor: -100 });
  const pending = db.pendingOperations();
  expect(db.applyEasyBalance(account, 500)).toBe("stale");
  const afterPurchase = db.cachedAccounts().find(item => item.id === account.id);
  expect(afterPurchase.balance.amountMinor).toBe(900);
  const renamed = { ...afterPurchase, name: "Updated" };
  const sync = (action, value) => db.applySync({ cursor: "2", acceptedMutationIds: [], changes: [
    { sequence: 2, entity: "account", entityId: account.id, action, value },
  ] });
  sync("upsert", renamed);
  expect(db.applyEasyBalance(afterPurchase, 500)).toBe("stale");
  expect(db.cachedAccounts()).toContainEqual(renamed);
  sync("delete", null);
  expect(db.applyEasyBalance(renamed, 500)).toBe("stale");
  expect(db.cachedAccounts().some(item => item.id === account.id)).toBe(false);
  expect(db.pendingOperations()).toEqual(pending);
});

it("rejects invalid balance changes and rolls back when queueing fails", () => {
  db.initializeDatabase();
  const account = db.createLocalAccount({ name: "Rollback", institution: "Manual", kind: "cash", amountMinor: 5000, currency: "TWD" });
  const before = db.pendingOperations();
  expect(() => db.applyEasyBalance({ ...account, balance: { ...account.balance, currency: "USD" } }, 100)).toThrow();
  for (const amount of [NaN, Infinity, 1.2, -Number.MAX_SAFE_INTEGER]) {
    expect(() => db.applyEasyBalance(account, amount)).toThrow();
  }
  sqlite.exec("CREATE TRIGGER fail_balance BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  try { expect(() => db.applyEasyBalance(account, 2500)).toThrow(); }
  finally { sqlite.exec("DROP TRIGGER fail_balance"); }
  expect(db.cachedAccounts()).toContainEqual(account);
  expect(db.pendingOperations()).toEqual(before);
});
