import type { IncomingHttpHeaders } from "node:http";

type LocalHost = {
  hostname: string;
  port: number;
};

type HeaderSource = {
  headers: IncomingHttpHeaders;
  rawHeaders: string[];
};

export type SecurityHeaders = {
  host?: string;
  origin?: string;
  csrf?: string;
};

export function readSecurityHeaders(
  source: HeaderSource,
): SecurityHeaders | undefined {
  const host = readSingleHeader(source, "host");
  const origin = readSingleHeader(source, "origin");
  const csrf = readSingleHeader(source, "x-coe-csrf");
  if (host === null || origin === null || csrf === null) return undefined;
  return {
    ...(host !== undefined ? { host } : {}),
    ...(origin !== undefined ? { origin } : {}),
    ...(csrf !== undefined ? { csrf } : {}),
  };
}

export function isAllowedLocalHost(
  value: string | undefined,
  applicationPort?: number,
): boolean {
  const parsed = parseLocalHost(value);
  return Boolean(
    parsed &&
    (applicationPort === undefined || parsed.port === applicationPort),
  );
}

export function isAllowedLocalOrigin(
  origin: string | undefined,
  host: string | undefined,
  applicationPort?: number,
): boolean {
  if (!origin || origin === "null") return false;

  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (
    url.protocol !== "http:" ||
    url.username ||
    url.password ||
    origin !== url.origin
  )
    return false;

  const originHost = parseLocalHost(url.host);
  const requestHost = parseLocalHost(host);
  return Boolean(
    originHost &&
    requestHost &&
    originHost.hostname === requestHost.hostname &&
    originHost.port === requestHost.port &&
    (applicationPort === undefined || requestHost.port === applicationPort),
  );
}

function readSingleHeader(
  source: HeaderSource,
  name: string,
): string | undefined | null {
  const normalized = source.headers[name];
  if (normalized !== undefined && typeof normalized !== "string") return null;

  const values: string[] = [];
  for (let index = 0; index < source.rawHeaders.length; index += 2) {
    if (source.rawHeaders[index]?.toLowerCase() === name) {
      values.push(source.rawHeaders[index + 1] ?? "");
    }
  }
  if (values.length > 1) return null;
  if (values.length === 0) return normalized;
  if (values[0] !== normalized) return null;
  return values[0] || null;
}

function parseLocalHost(value: string | undefined): LocalHost | undefined {
  if (!value) return undefined;
  const match = /^(localhost|127\.0\.0\.1)(?::([0-9]{1,5}))?$/i.exec(value);
  if (!match) return undefined;

  const hostname = match[1].toLowerCase();
  const port = match[2] ? Number(match[2]) : 80;
  if (port < 1 || port > 65535) return undefined;
  return { hostname, port };
}
