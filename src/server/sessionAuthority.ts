import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

export type SessionIdentity = {
  userId: string;
  sessionId: string;
  issuedAt: string;
  expiresAt: string;
};

export type IssuedLocalSession = {
  identity: SessionIdentity;
  cookieValue: string;
  csrfToken: string;
};

export interface SessionAuthority {
  issue(): IssuedLocalSession;
  resolve(cookieValue: string | undefined): SessionIdentity | undefined;
  getCsrfToken(identity: SessionIdentity): string | undefined;
  verifyCsrf(identity: SessionIdentity, suppliedToken: string | undefined): boolean;
  revoke(identity: SessionIdentity): void;
}

type StoredSession = {
  identity: SessionIdentity;
  secretHash: Buffer;
  csrfHash: Buffer;
  csrfToken: string;
};

/**
 * Local bootstrap authority for the initial single-user deployment.
 * The authority contract is user/session separated so a future account or
 * external identity provider can replace this implementation without changing
 * route or audit contracts.
 */
export class LocalSessionAuthority implements SessionAuthority {
  private readonly sessions = new Map<string, StoredSession>();

  constructor(
    private readonly userId = "local-user",
    private readonly lifetimeMs = 12 * 60 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/.test(userId)) {
      throw new Error("Local session user ID is invalid.");
    }
    if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs < 60_000) {
      throw new Error("Session lifetime must be at least one minute.");
    }
  }

  issue(): IssuedLocalSession {
    const issuedAtMs = this.now();
    const identity: SessionIdentity = {
      userId: this.userId,
      sessionId: randomUUID(),
      issuedAt: new Date(issuedAtMs).toISOString(),
      expiresAt: new Date(issuedAtMs + this.lifetimeMs).toISOString(),
    };
    const secret = randomBytes(32).toString("hex");
    const csrfToken = randomBytes(32).toString("hex");
    this.sessions.set(identity.sessionId, {
      identity,
      secretHash: digest(secret),
      csrfHash: digest(csrfToken),
      csrfToken,
    });
    return { identity, cookieValue: `${identity.sessionId}.${secret}`, csrfToken };
  }

  resolve(cookieValue: string | undefined): SessionIdentity | undefined {
    if (!cookieValue) return undefined;
    const separator = cookieValue.indexOf(".");
    if (separator <= 0 || separator !== cookieValue.lastIndexOf(".")) return undefined;
    const sessionId = cookieValue.slice(0, separator);
    const secret = cookieValue.slice(separator + 1);
    if (!/^[a-f0-9-]{36}$/i.test(sessionId) || !/^[a-f0-9]{64}$/i.test(secret)) return undefined;
    const stored = this.sessions.get(sessionId);
    if (!stored || Date.parse(stored.identity.expiresAt) <= this.now()) {
      this.sessions.delete(sessionId);
      return undefined;
    }
    return safeEqual(stored.secretHash, digest(secret)) ? { ...stored.identity } : undefined;
  }

  getCsrfToken(identity: SessionIdentity): string | undefined {
    const stored = this.sessions.get(identity.sessionId);
    if (!stored || stored.identity.userId !== identity.userId) return undefined;
    if (Date.parse(stored.identity.expiresAt) <= this.now()) {
      this.sessions.delete(identity.sessionId);
      return undefined;
    }
    return stored.csrfToken;
  }

  verifyCsrf(identity: SessionIdentity, suppliedToken: string | undefined): boolean {
    if (!suppliedToken || !/^[a-f0-9]{64}$/i.test(suppliedToken)) return false;
    const stored = this.sessions.get(identity.sessionId);
    if (!stored || stored.identity.userId !== identity.userId) return false;
    if (Date.parse(stored.identity.expiresAt) <= this.now()) {
      this.sessions.delete(identity.sessionId);
      return false;
    }
    return safeEqual(stored.csrfHash, digest(suppliedToken));
  }

  revoke(identity: SessionIdentity): void {
    const stored = this.sessions.get(identity.sessionId);
    if (stored?.identity.userId === identity.userId) this.sessions.delete(identity.sessionId);
  }
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function safeEqual(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && timingSafeEqual(left, right);
}
