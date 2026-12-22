import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";

export const providerIds = ["openai", "anthropic", "xai", "groq", "nvidia", "openrouter", "cohere", "cloudflare", "ollama"] as const;
export type ProviderId = (typeof providerIds)[number];

export type ProviderDetails = {
  providerId: ProviderId;
  enabled: boolean;
  configured: boolean;
  hasCredential: boolean;
  endpoint: string;
  models: string[];
  credentialSource: "environment" | "saved" | "none";
  connectionStatus: "untested" | "connected" | "failed";
  lastTestedAt?: string;
};

type StoredProvider = {
  enabled: boolean;
  endpoint?: string;
  encryptedCredential?: string;
  models: string[];
  connectionStatus?: "untested" | "connected" | "failed";
  lastTestedAt?: string;
};

type DiskState = Partial<Record<ProviderId, StoredProvider>>;

const DEFAULT_ENDPOINTS: Record<ProviderId, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  xai: "https://api.x.ai/v1",
  groq: "https://api.groq.com/openai/v1",
  nvidia: "https://integrate.api.nvidia.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  cohere: "https://api.cohere.ai/compatibility/v1",
  cloudflare: "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1",
  ollama: "http://localhost:11434"
};

export type ProviderPersistenceOperations = {
  writeAndSync: (filePath: string, content: string) => Promise<void>;
  replace: (source: string, destination: string) => Promise<void>;
  remove: (filePath: string) => Promise<void>;
};

const persistenceOperations: ProviderPersistenceOperations = {
  async writeAndSync(filePath, content) {
    const file = await open(filePath, "wx", 0o600);
    try {
      await file.writeFile(content, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
  },
  replace: rename,
  remove: unlink
};

export class ProviderRegistry {
  private readonly filePath: string;
  private state: DiskState = {};
  private readonly encryptionKey?: Buffer;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(
    directory = path.resolve(process.cwd(), "data", "providers"),
    secret = process.env.COE_CREDENTIAL_ENCRYPTION_KEY,
    private readonly persistence = persistenceOperations
  ) {
    this.filePath = path.join(directory, "registry.json");
    if (secret) {
      if (Buffer.byteLength(secret) < 32) {
        throw new Error("COE_CREDENTIAL_ENCRYPTION_KEY must contain at least 32 bytes of random material.");
      }
      this.encryptionKey = createHash("sha256").update(secret).digest();
    }
  }

  get encryptionConfigured(): boolean {
    return Boolean(this.encryptionKey);
  }

  async initialize(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const content = await readFile(this.filePath, "utf8");
      this.state = JSON.parse(content) as DiskState;
      const encryptedCredentials = Object.values(this.state)
        .flatMap((item) => item?.encryptedCredential ? [item.encryptedCredential] : []);
      if (encryptedCredentials.length && !this.encryptionKey) {
        throw new Error("COE_CREDENTIAL_ENCRYPTION_KEY is required to read saved provider credentials.");
      }
      for (const credential of encryptedCredentials) this.decrypt(credential);
    } catch (error) {
      if (isMissingFile(error)) return;
      throw error;
    }
  }

  list(runtime: {
    openAiKey?: string;
    anthropicKey?: string;
    xAiKey?: string;
    groqKey?: string;
    nvidiaKey?: string;
    openrouterKey?: string;
    cohereKey?: string;
    cloudflareKey?: string;
    ollamaUrl: string;
    openAiModel: string;
    anthropicModel: string;
    xAiModel: string;
    groqModel?: string;
    nvidiaModel?: string;
    openrouterModel?: string;
    cohereModel?: string;
    cloudflareModel?: string;
  }): ProviderDetails[] {
    return providerIds.map((providerId) => {
      const saved = this.state[providerId];
      const env = this.environmentCredential(providerId, runtime);
      const hasCredential = providerId === "ollama" || Boolean(saved?.encryptedCredential || env);
      const configured = providerId === "ollama" ? saved?.enabled !== false : hasCredential && saved?.enabled !== false;
      return {
        providerId,
        enabled: saved?.enabled !== false,
        configured,
        hasCredential: providerId !== "ollama" && hasCredential,
        endpoint: saved?.endpoint ?? (providerId === "ollama" ? runtime.ollamaUrl : DEFAULT_ENDPOINTS[providerId]),
        models: saved?.models?.length ? [...saved.models] : this.defaultModels(providerId, runtime),
        credentialSource: saved?.encryptedCredential ? "saved" : env ? "environment" : "none",
        connectionStatus: saved?.connectionStatus ?? "untested",
        ...(saved?.lastTestedAt ? { lastTestedAt: saved.lastTestedAt } : {})
      };
    });
  }

  get(providerId: ProviderId, runtime: {
    openAiKey?: string;
    anthropicKey?: string;
    xAiKey?: string;
    groqKey?: string;
    nvidiaKey?: string;
    openrouterKey?: string;
    ollamaUrl: string;
    openAiModel: string;
    anthropicModel: string;
    xAiModel: string;
    groqModel?: string;
    nvidiaModel?: string;
    openrouterModel?: string;
  }): { endpoint: string; apiKey?: string; enabled: boolean } {
    const saved = this.state[providerId];
    return {
      endpoint: saved?.endpoint ?? (providerId === "ollama" ? runtime.ollamaUrl : DEFAULT_ENDPOINTS[providerId]),
      apiKey: saved?.encryptedCredential
        ? this.decrypt(saved.encryptedCredential)
        : this.environmentCredential(providerId, runtime),
      enabled: saved?.enabled !== false
    };
  }

  async save(providerId: ProviderId, input: {
    apiKey?: string;
    endpoint?: string;
    enabled?: boolean;
    confirmEndpointChange?: boolean;
  }): Promise<void> {
    const apiKey = input.apiKey?.trim();
    if (apiKey && providerId !== "ollama" && !this.encryptionKey) {
      throw new Error("Set COE_CREDENTIAL_ENCRYPTION_KEY before saving API keys.");
    }
    const requestedEndpoint = input.endpoint === undefined ? undefined : validateEndpoint(input.endpoint);
    await this.mutate((state) => {
      const existing = state[providerId] ?? { enabled: true, models: [] };
      const endpoint = requestedEndpoint === undefined ? existing.endpoint : requestedEndpoint;
      const effectiveEndpoint = existing.endpoint ?? DEFAULT_ENDPOINTS[providerId];
      const endpointChanged = endpoint !== undefined && endpoint !== effectiveEndpoint;
      if (endpointChanged && existing.encryptedCredential && !apiKey && input.confirmEndpointChange !== true) {
        throw new Error("Re-enter the provider API key or explicitly confirm the endpoint change.");
      }
      const changed = Boolean(apiKey) || endpointChanged;
      return {
        ...state,
        [providerId]: {
          enabled: input.enabled ?? existing.enabled,
          ...(endpoint ? { endpoint } : {}),
          ...(apiKey
            ? { encryptedCredential: this.encrypt(apiKey) }
            : existing.encryptedCredential ? { encryptedCredential: existing.encryptedCredential } : {}),
          models: endpointChanged ? [] : existing.models,
          connectionStatus: changed ? "untested" : existing.connectionStatus,
          ...(changed ? {} : existing.lastTestedAt ? { lastTestedAt: existing.lastTestedAt } : {})
        }
      };
    });
  }

  async removeCredential(providerId: ProviderId): Promise<boolean> {
    let removed = false;
    await this.mutate((state) => {
      const existing = state[providerId];
      if (!existing?.encryptedCredential) return state;
      removed = true;
      const { encryptedCredential: _encryptedCredential, lastTestedAt: _lastTestedAt, ...rest } = existing;
      return { ...state, [providerId]: { ...rest, connectionStatus: "untested" } };
    });
    return removed;
  }

  async updateModels(providerId: ProviderId, models: string[]): Promise<void> {
    await this.mutate((state) => {
      const existing = state[providerId] ?? { enabled: true, models: [] };
      return {
        ...state,
        [providerId]: {
          ...existing,
          models: [...new Set(models)].slice(0, 500),
          connectionStatus: "connected",
          lastTestedAt: new Date().toISOString()
        }
      };
    });
  }

  async recordConnectionTest(providerId: ProviderId, succeeded: boolean): Promise<void> {
    await this.mutate((state) => {
      const existing = state[providerId] ?? { enabled: true, models: [] };
      return {
        ...state,
        [providerId]: {
          ...existing,
          connectionStatus: succeeded ? "connected" : "failed",
          lastTestedAt: new Date().toISOString()
        }
      };
    });
  }

  private environmentCredential(providerId: ProviderId, runtime: {
    groqKey?: string;
    nvidiaKey?: string;
    openrouterKey?: string;
    cohereKey?: string; cloudflareKey?: string;
    openAiKey?: string; anthropicKey?: string; xAiKey?: string;
  }): string | undefined {
    switch (providerId) {
      case "openai": return runtime.openAiKey;
      case "anthropic": return runtime.anthropicKey;
      case "xai": return runtime.xAiKey;
      case "groq": return runtime.groqKey;
      case "nvidia": return runtime.nvidiaKey;
      case "openrouter": return runtime.openrouterKey;
      case "cohere": return runtime.cohereKey;
      case "cloudflare": return runtime.cloudflareKey;
      case "ollama": return undefined;
    }
  }

  private defaultModels(providerId: ProviderId, runtime: {
    groqModel?: string;
    nvidiaModel?: string;
    openrouterModel?: string;
    cohereModel?: string; cloudflareModel?: string;
    openAiModel: string; anthropicModel: string; xAiModel: string;
  }): string[] {
    switch (providerId) {
      case "openai": return [runtime.openAiModel];
      case "anthropic": return [runtime.anthropicModel];
      case "xai": return [runtime.xAiModel];
      case "groq": return [runtime.groqModel ?? "openai/gpt-oss-120b"];
      case "nvidia": return [runtime.nvidiaModel ?? "nvidia/nemotron-nano-9b-v2"];
      case "openrouter": return [runtime.openrouterModel ?? "openrouter/auto"];
      case "cohere": return [runtime.cohereModel ?? "command-a-plus-05-2026"];
      case "cloudflare": return [runtime.cloudflareModel ?? "@cf/zai-org/glm-4.7-flash"];
      case "ollama": return [];
    }
  }

  private encrypt(value: string): string {
    if (!this.encryptionKey) throw new Error("Set COE_CREDENTIAL_ENCRYPTION_KEY before saving API keys.");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.encryptionKey, iv);
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(".");
  }

  private decrypt(value: string): string {
    if (!this.encryptionKey) throw new Error("COE_CREDENTIAL_ENCRYPTION_KEY is required to read saved provider credentials.");
    const [iv, tag, ciphertext] = value.split(".");
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.encryptionKey, Buffer.from(iv, "base64"));
      decipher.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8");
    } catch {
      throw new Error("Saved provider credentials could not be decrypted. Check COE_CREDENTIAL_ENCRYPTION_KEY.");
    }
  }

  private mutate(change: (state: DiskState) => DiskState): Promise<void> {
    const operation = this.mutationQueue.then(async () => {
      const nextState = change(this.state);
      await this.persist(nextState);
      this.state = nextState;
    });
    this.mutationQueue = operation.catch(() => undefined);
    return operation;
  }

  private async persist(state: DiskState): Promise<void> {
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    let replaced = false;
    try {
      await this.persistence.writeAndSync(temporaryPath, JSON.stringify(state, null, 2));
      await this.persistence.replace(temporaryPath, this.filePath);
      replaced = true;
    } catch (error) {
      throw new Error("Provider settings could not be saved safely.", { cause: error });
    } finally {
      if (!replaced) {
        try {
          await this.persistence.remove(temporaryPath);
        } catch {
          // The temporary file may not have been created or may already be gone.
        }
      }
    }
  }
}

export async function testCloudflareConnection(endpoint: string, apiKey: string, model: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const base = validateEndpoint(endpoint).replace(/\/$/, "");
  let response: Response;
  try {
    response = await fetchImpl(`${base}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with the single word OK." }], max_tokens: 8, stream: false }),
      signal: AbortSignal.timeout(20_000)
    });
  } catch { throw new Error("Could not connect to the Cloudflare Workers AI endpoint."); }
  if (!response.ok) throw new Error(`Cloudflare Workers AI request failed (HTTP ${response.status}). Check token permissions, account access, model availability, and billing.`);
  let body: unknown;
  try { body = await response.json(); } catch { throw new Error("Cloudflare returned an invalid chat-completions response."); }
  if (!body || typeof body !== "object" || !Array.isArray((body as { choices?: unknown }).choices) || (body as { choices: unknown[] }).choices.length === 0) throw new Error("Cloudflare returned no chat completion choices.");
}

export async function discoverProviderModels(
  providerId: ProviderId,
  endpoint: string,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch
): Promise<string[]> {
  const base = validateEndpoint(endpoint).replace(/\/$/, "");
  const url = providerId === "ollama"
    ? `${base}/api/tags`
    : providerId === "anthropic" ? `${base}/models?limit=100` : `${base}/models`;
  const headers: Record<string, string> = {};
  if (providerId === "anthropic" && apiKey) {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  let response: Response;
  try {
    response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new Error("Could not connect to the provider endpoint.");
  }
  if (!response.ok) throw new Error(`Provider connection failed (HTTP ${response.status}). Check the endpoint and credentials.`);
  let body: Record<string, unknown>;
  try {
    body = await response.json() as Record<string, unknown>;
  } catch {
    throw new Error("Provider returned an invalid model catalog.");
  }
  const rows = providerId === "ollama" ? body.models : Array.isArray(body.data) ? body.data : body.models;
  if (!Array.isArray(rows)) throw new Error("Provider returned an invalid model catalog.");
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const model = row as Record<string, unknown>;
    const id = typeof model.id === "string" ? model.id : typeof model.name === "string" ? model.name : "";
    return id ? [id] : [];
  }).slice(0, 500);
}

function validateEndpoint(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Endpoint must be a valid HTTP or HTTPS URL.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error("Endpoint must be an HTTP or HTTPS URL without embedded credentials or fragments.");
  }
  return url.toString().replace(/\/$/, "");
}

function isMissingFile(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
