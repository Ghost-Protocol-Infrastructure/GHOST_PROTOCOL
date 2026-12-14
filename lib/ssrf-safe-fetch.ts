import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_HEADER_COUNT = 64;
export const MAX_HEADER_VALUE_CHARS = 32 * 1024;
const MAX_HTTP_HEADER_SIZE = 65_536;
const MAX_CONCURRENT_PER_ORIGIN = 2;

const activeByOrigin = new Map<string, number>();

const ipv4ToInt = (ip: string): number | null => {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value >>> 0;
};

const inCidrV4 = (ipInt: number, baseIp: string, prefixBits: number): boolean => {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt == null) return false;
  const mask = prefixBits === 0 ? 0 : (~0 << (32 - prefixBits)) >>> 0;
  return (ipInt & mask) >>> 0 === (baseInt & mask) >>> 0;
};

export const isPublicRoutableIp = (rawIp: string): boolean => {
  const ip = rawIp.trim().toLowerCase();
  const family = net.isIP(ip);
  if (family === 4) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt == null) return false;
    const blockedCidrs: Array<[string, number]> = [
      ["0.0.0.0", 8],
      ["10.0.0.0", 8],
      ["100.64.0.0", 10],
      ["127.0.0.0", 8],
      ["169.254.0.0", 16],
      ["172.16.0.0", 12],
      ["192.0.0.0", 24],
      ["192.0.2.0", 24],
      ["192.168.0.0", 16],
      ["198.18.0.0", 15],
      ["198.51.100.0", 24],
      ["203.0.113.0", 24],
      ["224.0.0.0", 4],
      ["240.0.0.0", 4],
    ];
    return !blockedCidrs.some(([cidrBase, bits]) => inCidrV4(ipInt, cidrBase, bits));
  }

  if (family === 6) {
    if (ip === "::" || ip === "::1") return false;
    // Block IPv4-mapped / IPv4-compatible IPv6 addresses entirely or validate embedded v4
    if (ip.startsWith("::ffff:")) {
      const embedded = ip.slice("::ffff:".length);
      if (net.isIP(embedded) === 4) {
        return isPublicRoutableIp(embedded);
      }
      return false;
    }
    if (
      ip.startsWith("fc") ||
      ip.startsWith("fd") ||
      ip.startsWith("fe8") ||
      ip.startsWith("fe9") ||
      ip.startsWith("fea") ||
      ip.startsWith("feb") ||
      ip.startsWith("ff") ||
      ip.startsWith("2001:db8:") ||
      ip.startsWith("64:ff9b:") ||
      ip.startsWith("100::")
    ) {
      return false;
    }
    return true;
  }

  return false;
};

export type SafeProbeResponse = {
  ok: true;
  statusCode: number;
  latencyMs: number;
  headers: Record<string, string | undefined>;
  bodyText: string;
  pinnedIp: string;
} | {
  ok: false;
  errorCode: string;
  latencyMs: number;
};

export const ssrfSafeProbeHttps = async (input: {
  url: string;
  method?: "GET" | "HEAD" | "POST";
  timeoutMs?: number;
  maxBytes?: number;
  acceptHeader?: string;
}): Promise<SafeProbeResponse> => {
  const startedAt = Date.now();
  const timeoutMs = Math.max(500, Math.min(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, 10_000));
  const maxBytes = Math.max(1024, Math.min(input.maxBytes ?? MAX_RESPONSE_BYTES, 1024 * 1024));

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.url);
  } catch {
    return { ok: false, errorCode: "SSRF_INVALID_URL", latencyMs: Date.now() - startedAt };
  }

  if (parsedUrl.protocol !== "https:") {
    return { ok: false, errorCode: "SSRF_NON_HTTPS_BLOCKED", latencyMs: Date.now() - startedAt };
  }
  if (parsedUrl.username || parsedUrl.password) {
    return { ok: false, errorCode: "SSRF_CREDENTIALS_BLOCKED", latencyMs: Date.now() - startedAt };
  }
  if (parsedUrl.port && parsedUrl.port !== "443") {
    return { ok: false, errorCode: "SSRF_PORT_BLOCKED", latencyMs: Date.now() - startedAt };
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    return { ok: false, errorCode: "SSRF_HOST_BLOCKED", latencyMs: Date.now() - startedAt };
  }

  // Concurrency guard per origin
  const originKey = parsedUrl.origin.toLowerCase();
  const currentInFlight = activeByOrigin.get(originKey) ?? 0;
  if (currentInFlight >= MAX_CONCURRENT_PER_ORIGIN) {
    return { ok: false, errorCode: "ORIGIN_CONCURRENCY_LIMIT", latencyMs: Date.now() - startedAt };
  }
  activeByOrigin.set(originKey, currentInFlight + 1);

  try {
    let resolvedRecords: Array<{ address: string; family: number }>;
    if (net.isIP(hostname)) {
      resolvedRecords = [{ address: hostname, family: net.isIP(hostname) }];
    } else {
      try {
        resolvedRecords = await dns.lookup(hostname, { all: true, verbatim: true });
      } catch {
        return { ok: false, errorCode: "DNS_LOOKUP_FAILED", latencyMs: Date.now() - startedAt };
      }
    }

    if (resolvedRecords.length === 0) {
      return { ok: false, errorCode: "DNS_EMPTY", latencyMs: Date.now() - startedAt };
    }

    // Every resolved record must be publicly routable (rejects split/rebinding records)
    for (const rec of resolvedRecords) {
      if (!isPublicRoutableIp(rec.address)) {
        return { ok: false, errorCode: "SSRF_PRIVATE_IP_BLOCKED", latencyMs: Date.now() - startedAt };
      }
    }

    const pinned = resolvedRecords[0];
    const agent = new https.Agent({
      keepAlive: false,
      maxSockets: 1,
      lookup: (_host, opts, cb) => {
        const allFlag = typeof opts === "object" && opts !== null && Boolean((opts as { all?: boolean }).all);
        if (allFlag) {
          cb(null, [{ address: pinned.address, family: pinned.family }]);
        } else {
          cb(null, pinned.address, pinned.family);
        }
      },
    });

    return await new Promise<SafeProbeResponse>((resolve) => {
      let settled = false;
      const finish = (res: SafeProbeResponse) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        agent.destroy();
        resolve(res);
      };

      const deadline = setTimeout(() => {
        req.destroy();
        finish({ ok: false, errorCode: "PROBE_TIMEOUT", latencyMs: Date.now() - startedAt });
      }, timeoutMs);

      const requestMethod = input.method ?? "GET";
      const isPost = requestMethod === "POST";
      const postBody = isPost ? "{}" : null;
      const requestHeaders: Record<string, string> = {
        Accept: input.acceptHeader ?? "application/json",
        "User-Agent": "GhostProtocolRouteSampler/1.0 (+https://ghostprotocol.cc)",
        ...(isPost
          ? {
              "Content-Type": "application/json",
              "Content-Length": "2",
            }
          : {}),
      };

      const req = https.request(
        {
          protocol: "https:",
          hostname,
          servername: net.isIP(hostname) ? undefined : hostname,
          port: 443,
          path: `${parsedUrl.pathname}${parsedUrl.search}`,
          method: requestMethod,
          maxHeaderSize: MAX_HTTP_HEADER_SIZE,
          agent,
          headers: requestHeaders,
        },
        (res) => {
          const statusCode = res.statusCode ?? 0;
          // Do not follow redirects; return status directly
          if (statusCode >= 300 && statusCode < 400) {
            res.resume();
            finish({ ok: false, errorCode: `REDIRECT_BLOCKED_${statusCode}`, latencyMs: Date.now() - startedAt });
            return;
          }

          const headers: Record<string, string | undefined> = {};
          const entries = Object.entries(res.headers).slice(0, MAX_HEADER_COUNT);
          for (const [k, v] of entries) {
            if (typeof v === "string") headers[k.toLowerCase()] = v.slice(0, MAX_HEADER_VALUE_CHARS);
            else if (Array.isArray(v) && v.length > 0) {
              headers[k.toLowerCase()] = v[0].slice(0, MAX_HEADER_VALUE_CHARS);
            }
          }

          const chunks: Buffer[] = [];
          let totalBytes = 0;

          res.on("data", (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) {
              req.destroy();
              finish({ ok: false, errorCode: "RESPONSE_TOO_LARGE", latencyMs: Date.now() - startedAt });
              return;
            }
            chunks.push(chunk);
          });

          res.on("end", () => {
            finish({
              ok: true,
              statusCode,
              latencyMs: Date.now() - startedAt,
              headers,
              bodyText: Buffer.concat(chunks).toString("utf8"),
              pinnedIp: pinned.address,
            });
          });

          res.on("error", () => {
            finish({ ok: false, errorCode: "RESPONSE_STREAM_ERROR", latencyMs: Date.now() - startedAt });
          });
        },
      );

      req.on("error", () => {
        finish({ ok: false, errorCode: "SOCKET_ERROR", latencyMs: Date.now() - startedAt });
      });

      if (postBody !== null) {
        req.end(postBody);
      } else {
        req.end();
      }
    });
  } finally {
    const after = (activeByOrigin.get(originKey) ?? 1) - 1;
    if (after <= 0) activeByOrigin.delete(originKey);
    else activeByOrigin.set(originKey, after);
  }
};
