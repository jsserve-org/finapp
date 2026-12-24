import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

declare const process: { env: Record<string, string | undefined> };

/** Convex functions are reachable by anyone who can open the Convex port, so every public one must prove it was called by the API. */
export function requireGateway(secret: string) {
  if (!process.env.API_SERVICE_SECRET || secret !== process.env.API_SERVICE_SECRET) throw new Error("UNAUTHORIZED");
}

export async function requireSession(ctx: QueryCtx | MutationCtx, { tokenHash, serviceSecret }: { tokenHash: string; serviceSecret: string }) {
  requireGateway(serviceSecret);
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
  return sequence;
}
