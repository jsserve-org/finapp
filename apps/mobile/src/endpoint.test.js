import { expect, test } from "bun:test";
import { assertPrivateOrHttps } from "./endpoint";

test("allows HTTPS anywhere and HTTP only on private networks", () => {
  for (const url of ["https://api.finance.example", "http://localhost:3000", "http://10.0.2.2:3000", "http://192.168.1.10:3000/", "http://172.20.0.4", "http://100.100.1.2:3000", "http://nas:3000", "http://nas.local:3000"]) {
    expect(() => assertPrivateOrHttps(url)).not.toThrow();
  }
  for (const url of ["http://api.finance.example", "http://8.8.8.8:3000", "http://172.32.0.1", "http://100.128.0.1", "http://10.evil.example", "http://192.168.1.10@evil.example", "ftp://nas", "nas:3000"]) {
    expect(() => assertPrivateOrHttps(url)).toThrow();
  }
});
