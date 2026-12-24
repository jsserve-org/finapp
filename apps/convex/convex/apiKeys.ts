import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireSession } from "./lib";

export const list = query({
  args: { tokenHash: v.string(), serviceSecret: v.string(), now: v.number() },
  handler: async (ctx, args) => {
    const identity = await requireSession(ctx, args);
    if (identity.actor !== "user") throw new Error("FORBIDDEN_API_KEY_MANAGEMENT");
    const keys = await ctx.db.query("apiKeys").withIndex("by_user", (q) => q.eq("userId", identity.userId)).collect();
    return keys.filter((key) => !key.revokedAt).map((key) => ({
      id: key._id,
      name: key.name,
      prefix: key.prefix,
      createdAt: key.createdAt,
      readOnly: key.readOnly === true,
    }));
  },
});

export const create = mutation({
  args: { tokenHash: v.string(), serviceSecret: v.string(), now: v.number(), name: v.string(), keyHash: v.string(), prefix: v.string(), readOnly: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const identity = await requireSession(ctx, args);
    if (identity.actor !== "user") throw new Error("FORBIDDEN_API_KEY_MANAGEMENT");
    const createdAt = Date.now();
    const id = await ctx.db.insert("apiKeys", {
      userId: identity.userId,
      name: args.name,
      prefix: args.prefix,
      tokenHash: args.keyHash,
      createdAt,
      readOnly: args.readOnly === true,
    });
    return { id, name: args.name, prefix: args.prefix, createdAt, readOnly: args.readOnly === true };
  },
});

export const revoke = mutation({
  args: { tokenHash: v.string(), serviceSecret: v.string(), now: v.number(), id: v.id("apiKeys") },
  handler: async (ctx, args) => {
    const identity = await requireSession(ctx, args);
    if (identity.actor !== "user") throw new Error("FORBIDDEN_API_KEY_MANAGEMENT");
    const key = await ctx.db.get(args.id);
    if (!key || key.userId !== identity.userId) throw new Error("API_KEY_NOT_FOUND");
    await ctx.db.patch(args.id, { revokedAt: Date.now() });
  },
});
