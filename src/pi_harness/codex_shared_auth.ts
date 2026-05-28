import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

import { AuthStorage, type AuthCredential, type AuthStatus, type OAuthCredential } from "@earendil-works/pi-coding-agent";

import { extractAccountIdFromAccessToken, OPENAI_CODEX_CLIENT_ID, OPENAI_CODEX_TOKEN_URL } from "./openai_codex_oauth.js";
import { OPENAI_CODEX_PROVIDER, type ProfileId, profileAuthPath } from "./profile_config.js";

export const SHARED_CODEX_AUTH_SOURCE = "codex-shared";

const ACCESS_TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;
const LOCK_RETRY_COUNT = 60;
const LOCK_RETRY_DELAY_MS = 100;
const STALE_LOCK_MS = 60_000;

const DEFAULT_CODEX_HOME_SUFFIX_BY_PROFILE: Record<ProfileId, string> = {
  "pi-1": ".codex",
  "pi-2": ".codex-profiles/1",
  "pi-3": ".codex-profiles/2",
  "pi-4": ".codex-profiles/3",
  "pi-5": ".codex-profiles/4",
  "pi-6": ".codex-profiles/5",
};

type Env = Record<string, string | undefined>;

type CodexAuthJson = {
  auth_mode?: string;
  last_refresh?: string;
  tokens?: {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    account_id?: string;
  };
  [key: string]: unknown;
};

type RefreshResponse = {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  [key: string]: unknown;
};

export type ProfileAuthSummary = {
  configured: boolean;
  source?: string;
  label?: string;
};

export function sharedCodexAuthEnabled(env: Env = process.env): boolean {
  return env.PI_SHARED_CODEX_AUTH !== "0" && env.PI_SHARED_CODEX_AUTH !== "false";
}

export function codexHomeForProfile(profileId: ProfileId, env: Env = process.env): string {
  const override = env[`PI_CODEX_HOME_${profileId.toUpperCase().replace(/-/g, "_")}`];
  if (override) {
    return override;
  }
  return join(homedir(), DEFAULT_CODEX_HOME_SUFFIX_BY_PROFILE[profileId]);
}

export function codexAuthPathForProfile(profileId: ProfileId, env: Env = process.env): string {
  return join(codexHomeForProfile(profileId, env), "auth.json");
}

export function createProfileAuthStorage(profileId: ProfileId): AuthStorage {
  const storage = AuthStorage.create(profileAuthPath(profileId));
  if (!sharedCodexAuthEnabled()) {
    return storage;
  }

  const originalGet = storage.get.bind(storage);
  const originalGetAll = storage.getAll.bind(storage);
  const originalList = storage.list.bind(storage);
  const originalHas = storage.has.bind(storage);
  const originalHasAuth = storage.hasAuth.bind(storage);
  const originalGetAuthStatus = storage.getAuthStatus.bind(storage);
  const originalGetApiKey = storage.getApiKey.bind(storage);

  storage.get = (provider: string): AuthCredential | undefined => {
    if (provider === OPENAI_CODEX_PROVIDER) {
      return readSharedCodexCredentialSync(profileId);
    }
    return originalGet(provider);
  };

  storage.getAll = (): Record<string, AuthCredential> => {
    const { [OPENAI_CODEX_PROVIDER]: _localCodexCredential, ...all } = originalGetAll();
    const credential = readSharedCodexCredentialSync(profileId);
    return credential ? { ...all, [OPENAI_CODEX_PROVIDER]: credential } : all;
  };

  storage.list = (): string[] => {
    const providers = new Set(originalList().filter((provider) => provider !== OPENAI_CODEX_PROVIDER));
    if (readSharedCodexCredentialSync(profileId)) {
      providers.add(OPENAI_CODEX_PROVIDER);
    }
    return [...providers];
  };

  storage.has = (provider: string): boolean => {
    if (provider === OPENAI_CODEX_PROVIDER) {
      return readSharedCodexCredentialSync(profileId) !== undefined;
    }
    return originalHas(provider);
  };

  storage.hasAuth = (provider: string): boolean => {
    if (provider === OPENAI_CODEX_PROVIDER) {
      return readSharedCodexCredentialSync(profileId) !== undefined;
    }
    return originalHasAuth(provider);
  };

  storage.getAuthStatus = (provider: string): AuthStatus => {
    if (provider === OPENAI_CODEX_PROVIDER) {
      const status = getSharedCodexAuthStatus(profileId);
      if (status.configured) {
        return { configured: true, source: "stored", label: `${SHARED_CODEX_AUTH_SOURCE}:${status.label ?? ""}` };
      }
      return { configured: false, source: "stored", label: `${SHARED_CODEX_AUTH_SOURCE}:${status.label ?? ""}` };
    }
    return originalGetAuthStatus(provider);
  };

  storage.getApiKey = async (provider: string, options?: { includeFallback?: boolean }): Promise<string | undefined> => {
    if (provider === OPENAI_CODEX_PROVIDER) {
      return getSharedCodexAccessToken(profileId);
    }
    return originalGetApiKey(provider, options);
  };

  return storage;
}

export function getProfileAuthSummary(profileId: ProfileId): ProfileAuthSummary {
  if (sharedCodexAuthEnabled()) {
    return getSharedCodexAuthStatus(profileId);
  }

  const storage = AuthStorage.create(profileAuthPath(profileId));
  const status = storage.getAuthStatus(OPENAI_CODEX_PROVIDER);
  const summary: ProfileAuthSummary = {
    configured: status.configured,
  };
  if (status.source) {
    summary.source = status.source;
  }
  if (status.label) {
    summary.label = status.label;
  }
  return summary;
}

export function hasProfileAuth(profileId: ProfileId): boolean {
  return getProfileAuthSummary(profileId).configured;
}

export function getSharedCodexAuthStatus(profileId: ProfileId): ProfileAuthSummary {
  const authPath = codexAuthPathForProfile(profileId);
  const auth = readCodexAuthSync(authPath);
  if (!auth?.tokens?.access_token || !auth.tokens.account_id) {
    return { configured: false, source: SHARED_CODEX_AUTH_SOURCE, label: authPath };
  }
  return { configured: true, source: SHARED_CODEX_AUTH_SOURCE, label: authPath };
}

export async function getSharedCodexAccessToken(profileId: ProfileId): Promise<string | undefined> {
  const authPath = codexAuthPathForProfile(profileId);
  const auth = await readCodexAuth(authPath);
  if (!auth?.tokens?.access_token) {
    return undefined;
  }
  if (!shouldRefreshAccessToken(auth.tokens.access_token)) {
    return auth.tokens.access_token;
  }

  return withFileLock(`${authPath}.pi-shared.lock`, async () => {
    const latest = await readCodexAuth(authPath);
    const latestAccessToken = latest?.tokens?.access_token;
    if (!latestAccessToken) {
      return undefined;
    }
    if (!shouldRefreshAccessToken(latestAccessToken)) {
      return latestAccessToken;
    }
    const refreshed = await refreshCodexAuth(authPath, latest);
    return refreshed.tokens?.access_token;
  });
}

async function refreshCodexAuth(authPath: string, auth: CodexAuthJson): Promise<CodexAuthJson> {
  const refreshToken = auth.tokens?.refresh_token;
  if (!refreshToken) {
    throw new Error(`Shared Codex auth is missing refresh_token: ${authPath}`);
  }

  const response = await fetch(OPENAI_CODEX_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: OPENAI_CODEX_CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Shared Codex token refresh failed (${response.status}): ${body || response.statusText}`);
  }

  const json = (await response.json()) as RefreshResponse;
  const nextTokens = { ...auth.tokens };
  if (json.access_token) {
    nextTokens.access_token = json.access_token;
    const accountId = extractAccountIdFromAccessToken(json.access_token);
    if (accountId) {
      nextTokens.account_id = accountId;
    }
  }
  if (json.refresh_token) {
    nextTokens.refresh_token = json.refresh_token;
  }
  if (json.id_token) {
    nextTokens.id_token = json.id_token;
  }

  if (!nextTokens.access_token || !nextTokens.refresh_token) {
    throw new Error(`Shared Codex token refresh response missing token fields: ${authPath}`);
  }

  const next: CodexAuthJson = {
    ...auth,
    auth_mode: auth.auth_mode ?? "chatgpt",
    tokens: nextTokens,
    last_refresh: new Date().toISOString(),
  };
  await mkdir(dirname(authPath), { recursive: true });
  await writeFile(authPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  await chmod(authPath, 0o600);
  return next;
}

function readSharedCodexCredentialSync(profileId: ProfileId): OAuthCredential | undefined {
  const auth = readCodexAuthSync(codexAuthPathForProfile(profileId));
  const accessToken = auth?.tokens?.access_token;
  const accountId = auth?.tokens?.account_id ?? (accessToken ? extractAccountIdFromAccessToken(accessToken) : undefined);
  if (!accessToken || !auth?.tokens?.refresh_token || !accountId) {
    return undefined;
  }
  return {
    type: "oauth",
    access: accessToken,
    refresh: auth.tokens.refresh_token,
    expires: accessTokenExpiresAt(accessToken) ?? Date.now() + ACCESS_TOKEN_REFRESH_SKEW_MS,
    accountId,
  };
}

async function readCodexAuth(path: string): Promise<CodexAuthJson | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as CodexAuthJson;
  } catch {
    return undefined;
  }
}

function readCodexAuthSync(path: string): CodexAuthJson | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as CodexAuthJson;
  } catch {
    return undefined;
  }
}

function shouldRefreshAccessToken(accessToken: string): boolean {
  const expiresAt = accessTokenExpiresAt(accessToken);
  return expiresAt !== undefined && Date.now() + ACCESS_TOKEN_REFRESH_SKEW_MS >= expiresAt;
}

function accessTokenExpiresAt(accessToken: string): number | undefined {
  const exp = jwtNumberClaim(accessToken, "exp");
  return exp === undefined ? undefined : exp * 1000;
}

function jwtNumberClaim(token: string, claim: string): number | undefined {
  try {
    const payload = token.split(".")[1];
    if (!payload) {
      return undefined;
    }
    const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    const value = json[claim];
    return typeof value === "number" ? value : undefined;
  } catch {
    return undefined;
  }
}

async function withFileLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  const release = await acquireFileLock(lockPath);
  try {
    return await fn();
  } finally {
    await release();
  }
}

async function acquireFileLock(lockPath: string): Promise<() => Promise<void>> {
  await mkdir(dirname(lockPath), { recursive: true });
  const token = createHash("sha256").update(`${process.pid}:${Date.now()}:${Math.random()}`).digest("hex");

  for (let attempt = 0; attempt < LOCK_RETRY_COUNT; attempt += 1) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      await handle.writeFile(`${token}\n`);
      await handle.close();
      return async () => {
        await unlink(lockPath).catch(() => undefined);
      };
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
      if (code !== "EEXIST") {
        throw error;
      }
      await removeStaleLock(lockPath);
      await sleep(LOCK_RETRY_DELAY_MS);
    }
  }

  throw new Error(`Timed out acquiring shared Codex auth lock: ${lockPath}`);
}

async function removeStaleLock(lockPath: string): Promise<void> {
  if (!existsSync(lockPath)) {
    return;
  }
  const lockStat = await stat(lockPath).catch(() => undefined);
  if (lockStat && Date.now() - lockStat.mtimeMs > STALE_LOCK_MS) {
    await unlink(lockPath).catch(() => undefined);
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
