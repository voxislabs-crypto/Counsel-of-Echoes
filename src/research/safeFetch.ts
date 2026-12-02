import http from "node:http";
import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
const TIMEOUT_MS = 8_000;
const MAX_BYTES = 800_000;
const MAX_REDIRECTS = 3;

const REQUEST_HEADERS = {
  "User-Agent": "CounselOfEchoes/0.1 (research; local)",
  Accept: "application/json, text/html, text/plain;q=0.9",
  "Accept-Encoding": "identity"
};

export class SafeFetchError extends Error {
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(message: string, details?: { status?: number; retryAfterMs?: number }) {
    super(message);
    this.name = "SafeFetchError";
    this.status = details?.status;
    this.retryAfterMs = details?.retryAfterMs;
  }
}

export type SafeFetchInit = {
  method?: "GET" | "POST";
  body?: string;
};

export type ResearchFetch = (
  url: string,
  headers: Record<string, string>,
  init?: SafeFetchInit
) => Promise<string>;

export type SafeFetchResult = {
  finalUrl: string;
  contentType: string;
  text: string;
};

const MAX_RETRY_AFTER_MS = 60_000;
const MAX_POST_BYTES = 16_384;

export function retryAfterToMs(value: string | undefined, nowMs: number): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return undefined;
    return Math.min(Math.round(seconds * 1000), MAX_RETRY_AFTER_MS);
  }
  const date = Date.parse(trimmed);
  if (!Number.isFinite(date)) return undefined;
  return Math.min(Math.max(0, date - nowMs), MAX_RETRY_AFTER_MS);
}

export async function fetchPublicText(
  url: string,
  headers?: Record<string, string>,
  init?: SafeFetchInit
): Promise<string> {
  const response = await safeFetch(url, undefined, headers, init);
  return response.text;
}

export async function safeFetch(
  rawUrl: string,
  parentSignal?: AbortSignal,
  headers?: Record<string, string>,
  init?: SafeFetchInit
): Promise<SafeFetchResult> {
  const method = init?.method ?? "GET";
  const body = method === "POST" ? init?.body ?? "" : undefined;
  if (body !== undefined && Buffer.byteLength(body) > MAX_POST_BYTES) {
    throw new SafeFetchError("Request body exceeded the size cap");
  }

  let current = rawUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const target = await assertPublicHttpUrl(current);
    const response = await requestOnce(target, parentSignal, { ...REQUEST_HEADERS, ...headers }, method, body);

    if (response.status >= 300 && response.status < 400) {
      if (method === "POST") {
        throw new SafeFetchError("POST redirect was not followed", { status: response.status });
      }
      const location = response.location;
      if (!location || hop === MAX_REDIRECTS) {
        throw new SafeFetchError("Redirect cap exceeded");
      }
      current = new URL(location, target.url).toString();
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      throw new SafeFetchError(`Fetch failed with ${response.status}`, {
        status: response.status,
        retryAfterMs: retryAfterToMs(response.retryAfter, Date.now())
      });
    }

    const text = response.contentType.includes("html") ? htmlToText(response.body) : response.body;
    return {
      finalUrl: target.url.toString(),
      contentType: response.contentType,
      text
    };
  }

  throw new SafeFetchError("Redirect cap exceeded");
}

export function htmlToText(value: string): string {
  return decodeEntities(value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim());
}

export function clampExcerpt(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= 800) {
    return compact;
  }

  const window = compact.slice(0, 800);
  const boundary = window.lastIndexOf(" ");
  const clipped = boundary >= 500 ? window.slice(0, boundary) : window;
  return clipped.trim();
}

export function isBlockedAddress(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) {
    return isBlockedAddress(mapped[1]);
  }

  if (normalized.includes(".")) {
    const parts = normalized.split(".").map((part) => Number(part));
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return true;
    }

    const [first, second] = parts;
    if (first === 10 || first === 127) {
      return true;
    }
    if (first === 192 && second === 168) {
      return true;
    }
    if (first === 172 && second >= 16 && second <= 31) {
      return true;
    }
    if (first === 169 && second === 254) {
      return true;
    }
    return false;
  }

  if (normalized === "::1" || normalized === "::") {
    return true;
  }
  if (/^fe[89ab]/i.test(normalized)) {
    return true;
  }
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return true;
  }
  return false;
}

type VettedUrl = {
  url: URL;
  address: string;
};

async function assertPublicHttpUrl(rawUrl: string): Promise<VettedUrl> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SafeFetchError("URL is not valid");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SafeFetchError("Only http and https URLs are allowed");
  }
  if (url.username || url.password) {
    throw new SafeFetchError("URLs with credentials are not allowed");
  }

  const addresses = await resolveAddresses(url.hostname);
  if (addresses.length === 0 || addresses.some((address) => isBlockedAddress(address))) {
    throw new SafeFetchError("Resolved address is not public");
  }

  return {
    url,
    address: addresses[0]
  };
}

async function resolveAddresses(hostname: string): Promise<string[]> {
  const literal = isIP(hostname);
  if (literal) {
    return [hostname];
  }

  try {
    const records = await lookup(hostname, { all: true, verbatim: true });
    return records.map((record) => record.address);
  } catch {
    throw new SafeFetchError("DNS resolution failed");
  }
}

type FetchResponse = {
  status: number;
  location?: string;
  contentType: string;
  body: string;
  retryAfter?: string;
};

function requestOnce(
  target: VettedUrl,
  parentSignal: AbortSignal | undefined,
  headers: Record<string, string>,
  method: "GET" | "POST",
  body: string | undefined
): Promise<FetchResponse> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
  const lib = target.url.protocol === "https:" ? https : http;
  const family = isIP(target.address) as 4 | 6;
  const requestHeaders = { ...headers };
  if (body !== undefined) {
    requestHeaders["Content-Length"] = String(Buffer.byteLength(body));
  }

  return new Promise((resolve, reject) => {
    const request = lib.request({
      protocol: target.url.protocol,
      hostname: target.url.hostname,
      port: target.url.port || undefined,
      path: `${target.url.pathname}${target.url.search}`,
      method,
      headers: requestHeaders,
      servername: target.url.hostname,
      // Node calls this with all:true when it races address families.
      // A bare address string is then read as an address object and comes out undefined.
      lookup: (_hostname, options, callback) => {
        const done = typeof options === "function" ? options : callback;
        if (typeof options === "object" && options !== null && "all" in options && options.all) {
          done(null, [{ address: target.address, family }]);
          return;
        }
        done(null, target.address, family);
      }
    }, (response) => {
      const chunks: Buffer[] = [];
      let total = 0;
      const fail = (error: Error) => {
        response.destroy();
        reject(error);
      };

      response.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BYTES) {
          fail(new SafeFetchError("Response exceeded the size cap"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        resolve({
          status: response.statusCode ?? 0,
          location: headerString(response.headers.location),
          contentType: String(response.headers["content-type"] ?? ""),
          body: Buffer.concat(chunks).toString("utf8"),
          retryAfter: headerString(response.headers["retry-after"])
        });
      });
      response.on("error", fail);
    });

    const abort = () => {
      request.destroy(new SafeFetchError("Fetch timed out"));
    };
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    request.on("error", reject);
    request.on("close", () => signal.removeEventListener("abort", abort));
    if (body !== undefined) request.write(body);
    request.end();
  });
}

function headerString(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'");
}
