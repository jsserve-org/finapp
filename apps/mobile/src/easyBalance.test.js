import { expect, test } from "bun:test";
import { parseEasyBalance } from "./easyBalance";

test("reads only the selected TWD field, including full-width digits and a wrapped label", () => {
  expect(parseEasyBalance("悠遊付錢包餘額：ＮＴ＄１，２０３．５０", "wallet")).toBe(120350);
  expect(parseEasyBalance("Easy Wallet balance\nTWD 0.29", "wallet")).toBe(29);
  expect(parseEasyBalance("卡片餘額 325元", "card")).toBe(32500);
  expect(parseEasyBalance("交易後餘額：−NT$10", "card")).toBe(-1000);
  expect(parseEasyBalance("EasyCard balance NT$-5", "card")).toBe(-500);
  expect(parseEasyBalance("餘額：0", "wallet")).toBe(0);
  expect(parseEasyBalance(" 125.5 ", "wallet")).toBe(12550);
});

test("keeps card and wallet amounts separate", () => {
  for (const input of ["悠遊卡餘額 125", "Card balance: 125", "-12", "NT$−12"]) {
    expect(parseEasyBalance(input, "wallet")).toBeNull();
  }
  for (const input of ["悠遊付餘額 100", "Wallet balance: $100"]) {
    expect(parseEasyBalance(input, "card")).toBeNull();
  }
});

test("rejects ambiguous, overlong, malformed and non-TWD results without truncation", () => {
  for (const input of [
    "", "NT$", "餘額", "消費金額 30", "USD 50", "US$10", "餘額 35 USD", "12,34", "1.234",
    "−NT$-10", "1e3", "²", "123.", "12\n34", "100 200", "0元\n餘額 250", "餘額 1 餘額 2",
    "20261230", "0000000000000000", "123".padEnd(129), "2026-10-01 12:30 -15 320",
  ]) expect(parseEasyBalance(input, "card")).toBeNull();
});
