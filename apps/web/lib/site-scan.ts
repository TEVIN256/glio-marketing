import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { type LookupFunction, isIP } from "node:net";
import { Readable } from "node:stream";

/**
 * SERVER ONLY. Fetch a client's public store page for the onboarding tag scan (ADR-049).
 *
 * The address is typed by a team member, so it is treated as untrusted: https only (port 443), the
 * host must resolve to public IP addresses only (no loopback, private, link-local or metadata
 * ranges), at most 3 redirects (each checked again), 8 seconds and 1.5 MB at most. Only the HTML
 * text is returned; GLIO keeps the tag ids it finds, never the page.
 *
 * The connection itself uses the addresses that passed the check (ADR-077): checking a name and
 * then letting the request look it up again would let a site answer "public" to the check and
 * "private" to the connection (DNS rebinding).
 */

const MAX_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 8000;

export class ScanError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

/** True for addresses a server must never be pointed at (IPv4 and IPv6, including IPv4-mapped). */
export function isPrivateAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, "");
  if (isIP(v) === 4) {
    const [a, b] = v.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))
      || a >= 224;
  }
  if (isIP(v) === 6) {
    return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9")
      || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
  }
  return true; // not an IP at all: refuse
}

type Resolver = (host: string) => Promise<string[]>;
const defaultResolver: Resolver = async (host) => (await lookup(host, { all: true })).map((r) => r.address);

type FetchLike = (url: string, init: { redirect: "manual"; signal: AbortSignal; headers: Record<string, string> }) => Promise<Response>;

/**
 * A DNS lookup for the connection that resolves once, refuses any non-public answer and hands
 * the socket exactly those addresses. Handles both forms Node asks for (one address, or all).
 */
export function checkedLookup(resolve: Resolver): LookupFunction {
  return ((hostname: string, options: { all?: boolean }, callback: (err: Error | null, address?: unknown, family?: number) => void) => {
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
          callback(new ScanError("The website resolves to a non-public address", "SCAN_BAD_URL"));
          return;
        }
        const list = addresses.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
        if (options?.all) callback(null, list);
        else callback(null, list[0]!.address, list[0]!.family);
      },
      () => callback(new ScanError("The website's address didn't resolve", "SCAN_DNS_FAILED")),
    );
  }) as unknown as LookupFunction;
}

/** GET over https whose connection can only reach checked public addresses. Never follows redirects. */
export function pinnedFetch(resolve: Resolver): FetchLike {
  return (url, init) => new Promise<Response>((ok, fail) => {
    const req = request(url, {
      method: "GET", headers: { ...init.headers, "Accept-Encoding": "identity" }, lookup: checkedLookup(resolve), signal: init.signal,
    }, (res) => {
      const headers = new Headers();
      for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
      const status = res.statusCode ?? 0;
      if (status < 200 || status > 599) {
        res.destroy();
        fail(new ScanError(`The website answered HTTP ${status}`, "SCAN_HTTP_ERROR"));
        return;
      }
      const empty = status === 204 || status === 205 || status === 304;
      if (empty) res.resume();
      ok(new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), { status, headers }));
    });
    req.on("error", fail);
    req.end();
  });
}

async function checkUrl(raw: string, resolve: Resolver): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ScanError("Not a website address", "SCAN_BAD_URL");
  }
  if (u.protocol !== "https:" || (u.port && u.port !== "443") || u.username || u.password) {
    throw new ScanError("Only public https addresses can be scanned", "SCAN_BAD_URL");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) || !host.includes(".") || /(^|\.)(localhost|local|internal)$/i.test(host)) {
    throw new ScanError("Only public website addresses can be scanned", "SCAN_BAD_URL");
  }
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new ScanError("The website's address didn't resolve", "SCAN_DNS_FAILED");
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new ScanError("The website resolves to a non-public address", "SCAN_BAD_URL");
  }
  return u;
}

export async function fetchStorePage(
  url: string,
  deps: { fetch?: FetchLike; resolve?: Resolver } = {},
): Promise<{ html: string; host: string }> {
  const resolve = deps.resolve ?? defaultResolver;
  const fetchImpl = deps.fetch ?? pinnedFetch(resolve);
  let current = await checkUrl(url, resolve);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let res: Response;
    try {
      res = await fetchImpl(current.toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Accept: "text/html", "User-Agent": "GLIO onboarding check (+https://www.glioagency.org)" },
      });
    } catch (err) {
      if (err instanceof ScanError) throw err;
      throw new ScanError("The website didn't answer in time", "SCAN_UNREACHABLE");
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      const location = res.headers.get("location");
      if (!location || hop === MAX_REDIRECTS) throw new ScanError("Too many redirects", "SCAN_REDIRECTS");
      current = await checkUrl(new URL(location, current).toString(), resolve);
      continue;
    }
    if (res.status !== 200) throw new ScanError(`The website answered HTTP ${res.status}`, "SCAN_HTTP_ERROR");
    const type = res.headers.get("content-type") ?? "";
    if (type && !/text\/html|application\/xhtml/i.test(type)) throw new ScanError("The address isn't a web page", "SCAN_NOT_HTML");
    return { html: await readCapped(res), host: current.hostname };
  }
  throw new ScanError("Too many redirects", "SCAN_REDIRECTS");
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    chunks.push(value);
    if (size >= MAX_BYTES) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, MAX_BYTES));
}
