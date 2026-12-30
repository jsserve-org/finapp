import type { SyncResponse } from "@ledgerly/contracts";
import { acceptMutations, applySync, cursor, pendingCount, pendingOperations } from "./db";
import * as SecureStore from "expo-secure-store";
import { assertPrivateOrHttps } from "./endpoint";
import { endpoint, type AuthResponse } from "./session";

const defaultApiUrl = process.env.EXPO_PUBLIC_API_URL ?? "http://10.0.2.2:3000";

export async function serverConfig(apiUrl: string): Promise<{ registrationEnabled: boolean; convexUrl: string }> {
  const response = await fetch(`${apiUrl.replace(/\/$/, "")}/v1/config`);
  if (!response.ok) throw new Error("Server configuration unavailable");
  return response.json();
}

export async function authenticate(apiUrl: string, convexUrl: string, username: string, password: string, register = false): Promise<AuthResponse | null> {
  assertPrivateOrHttps(apiUrl);
  const response = await fetch(`${apiUrl.replace(/\/$/, "")}/v1/auth/${register ? "register" : "login"}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password, convexUrl }) });
  if (!response.ok) throw new Error(response.status === 401 ? "Invalid username or password" : `Server rejected the request (${response.status})`);
  if (register) return null;
  const body = await response.json() as AuthResponse;
  assertPrivateOrHttps(body.context.apiUrl);
  return body;
}

export async function syncNow(): Promise<SyncResponse> {
  const apiUrl = await endpoint("api-url", defaultApiUrl);
  const token = await SecureStore.getItemAsync("session-token");
  if (!token) throw new Error("Not logged in");
  const sentCursor = cursor();
  const response = await fetch(`${apiUrl}/v1/sync`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ protocolVersion: 2, cursor: sentCursor, operations: pendingOperations() }),
  });
  if (!response.ok) throw new Error(`Sync failed (${response.status})`);
  const body = await response.json() as SyncResponse;
  if (body.acceptedMutationIds.length !== 0) acceptMutations(body.acceptedMutationIds);
  if (body.changes.length !== 0 || body.cursor !== sentCursor || sentCursor === undefined) applySync(body);
  return body;
}

/** Uploads everything queued on this phone. Returns how many changes the server has still not accepted. */
export async function flushPending(): Promise<number> {
  let remaining = pendingCount();
  while (remaining > 0) {
    try { await syncNow(); } catch { break; }
    const left = pendingCount();
    if (left >= remaining) break;
    remaining = left;
  }
  return remaining;
}
