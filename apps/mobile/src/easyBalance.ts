import type { Account } from "@ledgerly/contracts";
import { parseMoney } from "./finance";

export type BalanceSource = "wallet" | "card";

export function canCheckBalance(account: Account) {
  return account.balance?.currency === "TWD" && Number.isSafeInteger(account.balance.amountMinor);
}

// Accept a selected balance field, never guess among statement rows or payment totals.
const labels = {
  wallet: /^(?:悠遊付(?:錢包|帳戶)?餘額|錢包餘額|帳戶餘額|(?:easy\s*)?wallet balance)/i,
  card: /^(?:悠遊卡餘額|卡片餘額|卡內餘額|票卡餘額|交易後餘額|(?:easy\s*)?card balance)/i,
};
const generic = /^(?:餘額|(?:available |current )?balance)/i;
const amount = /^(-?)\s*(?:NT\$|TWD|新台幣|\$)?\s*(-?)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*(?:元|TWD)?$/i;

export function parseEasyBalance(input: string, source: BalanceSource): number | null {
  if (input.length > 128) return null;
  let text = input.trim().replace(/[！-～]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0)).replace(/−/g, "-");
  const label = labels[source].exec(text) ?? generic.exec(text);
  if (label) text = text.slice(label[0].length).trim().replace(/^:/, "").trim();

  const match = amount.exec(text);
  if (!match || (match[1] && match[2])) return null;
  const sign = match[1] || match[2];
  if (source === "wallet" && sign) return null;
  const digits = match[3].replace(/,/g, "");
  // Keep long numeric IDs, card numbers and date stamps out of the amount field.
  if (digits.split(".")[0].length > 7) return null;
  return parseMoney(sign + digits);
}
