type LocalHost = {
  hostname: string;
  port: number;
};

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

function parseLocalHost(value: string | undefined): LocalHost | undefined {
  if (!value) return undefined;
  const match = /^(localhost|127\.0\.0\.1)(?::([0-9]{1,5}))?$/i.exec(value);
  if (!match) return undefined;

  const hostname = match[1].toLowerCase();
  const port = match[2] ? Number(match[2]) : 80;
  if (port < 1 || port > 65535) return undefined;
  return { hostname, port };
}
