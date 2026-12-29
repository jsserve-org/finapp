import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function requireSession(ctx: QueryCtx | MutationCtx, tokenHash: string, _now: number) {
  const session = await ctx.db.query("sessions").withIndex("by_token", (q) => q.eq("tokenHash", tokenHash)).unique();
  if (session && !session.revokedAt && session.expiresAt > Date.now()) return { ...session, actor: "user" as const };
  const apiKey = await ctx.db.query("apiKeys").withIndex("by_token", (q) => q.eq("tokenHash", tokenHash)).unique();
  if (!apiKey || apiKey.revokedAt) throw new Error("UNAUTHORIZED");
  return { userId: apiKey.userId, syncSessionId: `api-key:${apiKey._id}`, expiresAt: Number.MAX_SAFE_INTEGER, actor: "automation" as const };
}

export async function addChange(ctx: MutationCtx, userId: Id<"users">, entity: string, entityId: string, action: string, value: unknown) {
  const user = await ctx.db.get(userId);
  if (!user) throw new Error("USER_NOT_FOUND");
  const sequence = user.nextSequence + 1;
  await ctx.db.patch(userId, { nextSequence: sequence });
  await ctx.db.insert("changes", { userId, sequence, entity, entityId, action, value });
}
