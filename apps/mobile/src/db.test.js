import { expect, it, mock, spyOn } from "bun:test";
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

const upsert = (sequence, id = String(sequence)) => ({
  sequence, entity: "transaction", entityId: id, action: "upsert", value: { id, sequence },
});

it("applies a full sync page in five cache writes, keeping the last value across batches", () => {
  db.initializeDatabase();
  sqlite.exec("SAVEPOINT page");
  const query = spyOn(sqlite, "query");
  try {
    const changes = Array.from({ length: 500 }, (_, i) => upsert(i + 1));
    changes[100] = upsert(101, "100");
    db.applySync({ changes, cursor: "500", acceptedMutationIds: [] });
    expect(query.mock.calls.filter(([sql]) => sql.startsWith("INSERT OR REPLACE INTO cache"))).toHaveLength(5);
    expect(db.cachedTransactions().find(row => row.id === "100").sequence).toBe(101);
    expect(db.cursor()).toBe("500");
  } finally {
    query.mockRestore();
    sqlite.exec("ROLLBACK TO page; RELEASE page");
  }
});

it("keeps deletes in order and rolls back the whole page on a later write failure", () => {
  db.initializeDatabase();
  sqlite.exec("SAVEPOINT ordered");
  try {
    const remove = (sequence, id) => ({ ...upsert(sequence, id), action: "delete", value: null });
    const changes = [upsert(1, "a"), upsert(2, "b"), remove(3, "a"), remove(4, "b"), upsert(5, "b")];
    db.applySync({ changes, cursor: "5", acceptedMutationIds: [] });
    expect(db.cachedTransactions()).toEqual([{ id: "b", sequence: 5 }]);
    sqlite.exec("CREATE TRIGGER fail_sync BEFORE INSERT ON cache WHEN NEW.id = 'fail' BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    const next = [remove(6, "b"), ...Array.from({ length: 100 }, (_, i) => upsert(i + 7)), upsert(107, "fail")];
    expect(() => db.applySync({ changes: next, cursor: "107", acceptedMutationIds: [] })).toThrow();
    expect(db.cachedTransactions()).toEqual([{ id: "b", sequence: 5 }]);
    expect(db.cursor()).toBe("5");
  } finally {
    sqlite.exec("ROLLBACK TO ordered; RELEASE ordered");
  }
});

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

it("acknowledges only matching outbox IDs and rolls back across batches", () => {
  sqlite.exec("SAVEPOINT acknowledgments");
  try {
    sqlite.exec("CREATE TEMP TABLE outbox (mutation_id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const ids = [...Array.from({ length: 100 }, (_, i) => "op-" + i), "final", "it's a ?"];
    for (const id of [...ids, "keep"]) sqlite.query("INSERT INTO outbox VALUES (?, ?)").run(id, id);
    sqlite.exec("CREATE TEMP TRIGGER fail_ack BEFORE DELETE ON outbox WHEN OLD.mutation_id = 'final' BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    expect(() => db.acceptMutations(ids)).toThrow("test failure");
    expect(sqlite.query("SELECT COUNT(*) AS n FROM outbox").get().n).toBe(ids.length + 1);
    sqlite.exec("DROP TRIGGER fail_ack");
    db.acceptMutations([...ids, "missing", ids[0]]);
    expect(sqlite.query("SELECT mutation_id FROM outbox").all()).toEqual([{ mutation_id: "keep" }]);
  } finally {
    sqlite.exec("ROLLBACK TO acknowledgments; RELEASE acknowledgments");
  }
});
