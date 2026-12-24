import { expect, test } from "bun:test";
import { activeSubscriptions } from "../../convex/convex/dashboard";

const value = { id: "netflix", name: "Netflix", amountMinor: 1500, currency: "USD", frequency: "monthly", nextDate: "2026-01-31T00:00:00+08:00", accountId: null, category: "Subscriptions", isActive: true };
const now = Date.parse("2026-03-01T12:00:00+08:00");

test("dashboard subscriptions show the next upcoming date and keep month-end schedules", () => {
  expect(activeSubscriptions([{ value, deleted: false }], now)).toEqual([
    { id: "netflix", name: "Netflix", amountMinor: 1500, currency: "USD", frequency: "monthly", nextDate: "2026-03-30T16:00:00.000Z" },
  ]);
});

test("dashboard subscriptions decode Apple reference dates", () => {
  const nextDate = (Date.parse("2026-04-05T00:00:00Z") - Date.UTC(2001, 0, 1)) / 1000;
  expect(activeSubscriptions([{ value: { ...value, nextDate }, deleted: false }], now)[0].nextDate).toBe("2026-04-05T00:00:00.000Z");
});

test("dashboard subscriptions skip paused, deleted and malformed payments", () => {
  expect(activeSubscriptions([
    { value, deleted: true },
    { value: { ...value, isActive: false }, deleted: false },
    { value: { ...value, frequency: "daily" }, deleted: false },
    { value: { ...value, nextDate: "soon" }, deleted: false },
    { value: null, deleted: false },
  ], now)).toEqual([]);
});
