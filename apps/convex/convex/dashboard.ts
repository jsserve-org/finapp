import { query } from "./_generated/server";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { requireSession } from "./lib";
import { nextOccurrence, recurringDate } from "./recurring";

type RecurringPayment = Pick<Doc<"recurringPayments">, "value" | "deleted">;

/** Active payments with their next upcoming date. Bills without an account are never advanced by the cron, so it is done here. */
export function activeSubscriptions(payments: RecurringPayment[], now: number) {
  return payments.flatMap(({ value, deleted }) => {
    let due = recurringDate(value?.nextDate);
    if (deleted || !value?.isActive || !due || !["weekly", "everyTwoWeeks", "monthly", "yearly", "everyTwoYears"].includes(value.frequency)) return [];
    const anchorDay = value.scheduleAnchorDay ?? new Date(due.getTime() + 8 * 3600_000).getUTCDate();
    while (due.getTime() <= now) due = nextOccurrence(due, value.frequency, anchorDay);
    return [{ id: value.id, name: value.name, amountMinor: value.amountMinor, currency: value.currency, frequency: value.frequency, nextDate: due.toISOString() }];
  });
}

export const snapshot = query({
  args: { tokenHash: v.string(), serviceSecret: v.string(), now: v.number() },
  handler: async (ctx, args) => {
    const session = await requireSession(ctx, args);
    const [accounts, transactions, holdings, payments] = await Promise.all([
      ctx.db.query("accounts").withIndex("by_user", (q) => q.eq("userId", session.userId)).collect(),
      ctx.db.query("transactions").withIndex("by_user", (q) => q.eq("userId", session.userId)).collect(),
      ctx.db.query("stockHoldings").withIndex("by_user", (q) => q.eq("userId", session.userId)).collect(),
      ctx.db.query("recurringPayments").withIndex("by_user", (q) => q.eq("userId", session.userId)).collect(),
    ]);
    return {
      accounts: accounts.map((item) => item.value),
      transactions: transactions.filter((item) => !item.deleted).map((item) => item.value),
      holdings: holdings.filter((item) => !item.deleted).map((item) => item.value),
      subscriptions: activeSubscriptions(payments, args.now),
    };
  },
});
