const privateHost = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

/** Android can't limit plain HTTP to private networks, so refuse to send credentials over it to any other host. */
export function assertPrivateOrHttps(value: string) {
  const match = value.match(/^(https?):\/\/([^/:?#@]+)(:\d+)?(\/|$)/i);
  if (!match) throw new Error("Enter a valid HTTP(S) server address");
  const [, scheme, rawHost] = match;
  const host = rawHost.toLowerCase();
  const isPrivate = !host.includes(".") || host.endsWith(".local") || (/^[\d.]+$/.test(host) && privateHost.test(host));
  if (scheme.toLowerCase() !== "https" && !isPrivate) throw new Error("Use HTTPS for servers outside your own network");
}
