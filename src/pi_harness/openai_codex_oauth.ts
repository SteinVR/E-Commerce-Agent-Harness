import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";

import { OAUTH_CALLBACK_HOST, OAUTH_CALLBACK_PORTS } from "./profile_config.js";

export const OPENAI_CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const OPENAI_CODEX_AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize";
export const OPENAI_CODEX_TOKEN_URL = "https://auth.openai.com/oauth/token";
export const OPENAI_CODEX_OAUTH_SCOPE = "openid profile email offline_access api.connectors.read api.connectors.invoke";

const JWT_CLAIM_PATH = "https://api.openai.com/auth";
const DEFAULT_ORIGINATOR = "bitgn-pi";

export type CodexOAuthCredentials = {
  access: string;
  refresh: string;
  expires: number;
  accountId: string;
};

export type OAuthAuthInfo = {
  url: string;
  instructions?: string;
  redirectUri: string;
  port: number;
};

type OAuthPrompt = {
  message: string;
  placeholder?: string;
  allowEmpty?: boolean;
};

type AuthorizationInput = {
  code?: string;
  state?: string;
};

type TokenSuccess = {
  type: "success";
  access: string;
  refresh: string;
  expires: number;
};

type TokenFailure = {
  type: "failed";
  message: string;
  status?: number;
};

type TokenResult = TokenSuccess | TokenFailure;

type JwtPayload = {
  [JWT_CLAIM_PATH]?: {
    chatgpt_account_id?: string;
  };
  [key: string]: unknown;
};

type OAuthServerResult = {
  code?: string;
  error?: Error;
};

type OAuthServerInfo = {
  port: number;
  redirectUri: string;
  close: () => void;
  cancelWait: () => void;
  waitForCode: () => Promise<OAuthServerResult | null>;
};

export type AuthorizeUrlOptions = {
  redirectUri: string;
  state: string;
  codeChallenge: string;
  originator?: string;
  scope?: string;
  clientId?: string;
};

export function buildAuthorizeUrl(options: AuthorizeUrlOptions): string {
  const url = new URL(OPENAI_CODEX_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", options.clientId ?? OPENAI_CODEX_CLIENT_ID);
  url.searchParams.set("redirect_uri", options.redirectUri);
  url.searchParams.set("scope", options.scope ?? OPENAI_CODEX_OAUTH_SCOPE);
  url.searchParams.set("code_challenge", options.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", options.state);
  url.searchParams.set("id_token_add_organizations", "true");
  url.searchParams.set("codex_cli_simplified_flow", "true");
  url.searchParams.set("originator", options.originator ?? DEFAULT_ORIGINATOR);
  return url.toString();
}

export function parseAuthorizationInput(input: string): AuthorizationInput {
  const value = input.trim();
  if (!value) {
    return {};
  }

  try {
    const url = new URL(value);
    return authorizationInput(url.searchParams.get("code"), url.searchParams.get("state"));
  } catch {
    // Continue with non-URL forms.
  }

  if (value.includes("#")) {
    const [code, state] = value.split("#", 2);
    return authorizationInput(code, state);
  }

  if (value.includes("code=")) {
    const query = value.startsWith("?") ? value.slice(1) : value;
    const params = new URLSearchParams(query);
    return authorizationInput(params.get("code"), params.get("state"));
  }

  return { code: value };
}

function authorizationInput(code: string | null | undefined, state: string | null | undefined): AuthorizationInput {
  const result: AuthorizationInput = {};
  if (code) {
    result.code = code;
  }
  if (state) {
    result.state = state;
  }
  return result;
}

export function extractAccountIdFromAccessToken(accessToken: string): string | null {
  const payload = decodeJwt(accessToken);
  const authClaim = payload?.[JWT_CLAIM_PATH];
  const accountId = authClaim?.chatgpt_account_id;
  return typeof accountId === "string" && accountId.length > 0 ? accountId : null;
}

export async function loginCurrentOpenAICodex(options: {
  onAuth: (info: OAuthAuthInfo) => void;
  onPrompt: (prompt: OAuthPrompt) => Promise<string>;
  onManualCodeInput?: () => Promise<string>;
  onProgress?: (message: string) => void;
  originator?: string;
  callbackHost?: string;
  callbackPorts?: readonly number[];
}): Promise<CodexOAuthCredentials> {
  const verifier = createCodeVerifier();
  const challenge = createCodeChallenge(verifier);
  const state = createState();
  const server = await startLocalOAuthServer(state, {
    host: options.callbackHost ?? OAUTH_CALLBACK_HOST,
    ports: options.callbackPorts ?? OAUTH_CALLBACK_PORTS,
  });

  const authorizeOptions: AuthorizeUrlOptions = {
    redirectUri: server.redirectUri,
    state,
    codeChallenge: challenge,
  };
  if (options.originator) {
    authorizeOptions.originator = options.originator;
  }
  const url = buildAuthorizeUrl(authorizeOptions);

  options.onAuth({
    url,
    redirectUri: server.redirectUri,
    port: server.port,
    instructions: "A browser window should open. Complete login to finish.",
  });

  try {
    const waitOptions: {
      server: OAuthServerInfo;
      state: string;
      onPrompt: (prompt: OAuthPrompt) => Promise<string>;
      onManualCodeInput?: () => Promise<string>;
    } = {
      server,
      state,
      onPrompt: options.onPrompt,
    };
    if (options.onManualCodeInput) {
      waitOptions.onManualCodeInput = options.onManualCodeInput;
    }
    const code = await waitForAuthorizationCode(waitOptions);
    options.onProgress?.("Exchanging OpenAI Codex authorization code.");

    const tokenResult = await exchangeAuthorizationCode(code, verifier, server.redirectUri);
    if (tokenResult.type !== "success") {
      throw new Error(tokenResult.message);
    }

    const accountId = extractAccountIdFromAccessToken(tokenResult.access);
    if (!accountId) {
      throw new Error("Failed to extract OpenAI account id from access token");
    }

    return {
      access: tokenResult.access,
      refresh: tokenResult.refresh,
      expires: tokenResult.expires,
      accountId,
    };
  } finally {
    server.close();
  }
}

async function waitForAuthorizationCode(options: {
  server: OAuthServerInfo;
  state: string;
  onPrompt: (prompt: OAuthPrompt) => Promise<string>;
  onManualCodeInput?: () => Promise<string>;
}): Promise<string> {
  let manualError: Error | undefined;
  const serverPromise = options.server.waitForCode().then((result) => {
    if (result?.error) {
      throw result.error;
    }
    return result?.code ? { type: "code" as const, code: result.code } : null;
  });
  const manualPromise = options.onManualCodeInput
    ? options
        .onManualCodeInput()
        .then((input) => {
          options.server.cancelWait();
          return input.trim() ? { type: "manual" as const, input } : null;
        })
        .catch((error: unknown) => {
          manualError = error instanceof Error ? error : new Error(String(error));
          options.server.cancelWait();
          return null;
        })
    : undefined;

  const firstResult = manualPromise ? await Promise.race([serverPromise, manualPromise]) : await serverPromise;
  if (manualError) {
    throw manualError;
  }
  const code = authorizationCodeFromRaceResult(firstResult, options.state);
  if (code) {
    return code;
  }

  const fallbackInput = await options.onPrompt({
    message: "Paste the authorization code or full redirect URL:",
  });
  const parsed = parseAuthorizationInput(fallbackInput);
  validateState(parsed.state, options.state);
  if (!parsed.code) {
    throw new Error("Missing authorization code");
  }
  return parsed.code;
}

function authorizationCodeFromRaceResult(
  result: { type: "code"; code: string } | { type: "manual"; input: string } | null,
  expectedState: string,
): string | undefined {
  if (!result) {
    return undefined;
  }
  if (result.type === "code") {
    return result.code;
  }

  const parsed = parseAuthorizationInput(result.input);
  validateState(parsed.state, expectedState);
  return parsed.code;
}

function validateState(actual: string | undefined, expected: string): void {
  if (actual && actual !== expected) {
    throw new Error("OpenAI Codex OAuth state mismatch");
  }
}

async function exchangeAuthorizationCode(code: string, verifier: string, redirectUri: string): Promise<TokenResult> {
  const response = await fetch(OPENAI_CODEX_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: OPENAI_CODEX_CLIENT_ID,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    return {
      type: "failed",
      status: response.status,
      message: `OpenAI Codex token exchange failed (${response.status}): ${text || response.statusText}`,
    };
  }

  const json = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };

  if (!json.access_token || !json.refresh_token || typeof json.expires_in !== "number") {
    return {
      type: "failed",
      message: `OpenAI Codex token exchange response missing fields: ${JSON.stringify(json)}`,
    };
  }

  return {
    type: "success",
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000,
  };
}

async function startLocalOAuthServer(
  state: string,
  options: { host: string; ports: readonly number[] },
): Promise<OAuthServerInfo> {
  let settleWait: ((value: OAuthServerResult | null) => void) | undefined;
  let waitSettled = false;
  const waitForCodePromise = new Promise<OAuthServerResult | null>((resolve) => {
    settleWait = (value) => {
      if (waitSettled) {
        return;
      }
      waitSettled = true;
      resolve(value);
    };
  });

  let lastError: Error | undefined;
  for (const port of options.ports) {
    const server = createOAuthServer(state, (result) => settleWait?.(result));
    try {
      await listen(server, options.host, port);
      return {
        port,
        redirectUri: `http://localhost:${port}/auth/callback`,
        close: () => {
          closeServer(server);
        },
        cancelWait: () => {
          settleWait?.(null);
        },
        waitForCode: () => waitForCodePromise,
      };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      closeServer(server);
    }
  }

  settleWait?.(null);
  const detail = lastError ? `: ${lastError.message}` : "";
  throw new Error(`No OpenAI Codex OAuth callback port available (${options.ports.join(", ")})${detail}`);
}

function closeServer(server: Server): void {
  try {
    server.close();
  } catch {
    // Server may have failed before entering the listening state.
  }
}

function createOAuthServer(state: string, settle: (result: OAuthServerResult) => void): Server {
  return createServer((request, response) => {
    try {
      const url = new URL(request.url ?? "", "http://localhost");
      if (url.pathname !== "/auth/callback") {
        writeOAuthPage(response, 404, "Authentication failed", "Callback route not found.");
        return;
      }

      if (url.searchParams.get("state") !== state) {
        const error = new Error("OpenAI Codex OAuth state mismatch");
        writeOAuthPage(response, 400, "Authentication failed", error.message);
        settle({ error });
        return;
      }

      const code = url.searchParams.get("code");
      if (!code) {
        const error = new Error("Missing OpenAI Codex authorization code");
        writeOAuthPage(response, 400, "Authentication failed", error.message);
        settle({ error });
        return;
      }

      writeOAuthPage(response, 200, "Authentication successful", "OpenAI Codex authentication completed. You can close this window.");
      settle({ code });
    } catch (error) {
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      writeOAuthPage(response, 500, "Authentication failed", normalizedError.message);
      settle({ error: normalizedError });
    }
  });
}

async function listen(server: Server, host: string, port: number): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const cleanup = () => {
      server.off("error", onError);
      server.off("listening", onListening);
    };
    const onError = (error: Error) => {
      cleanup();
      rejectPromise(error);
    };
    const onListening = () => {
      cleanup();
      resolvePromise();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function createCodeVerifier(): string {
  return base64Url(randomBytes(32));
}

function createCodeChallenge(verifier: string): string {
  return base64Url(createHash("sha256").update(verifier).digest());
}

function createState(): string {
  return randomBytes(16).toString("hex");
}

function decodeJwt(token: string): JwtPayload | null {
  try {
    const parts = token.split(".");
    const payload = parts[1];
    if (parts.length !== 3 || !payload) {
      return null;
    }
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as JwtPayload;
  } catch {
    return null;
  }
}

function base64Url(value: Buffer): string {
  return value.toString("base64url");
}

function writeOAuthPage(response: ServerResponse, statusCode: number, heading: string, message: string): void {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(heading)}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: #09090b;
      color: #fafafa;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      text-align: center;
    }
    main { max-width: 560px; }
    h1 { margin: 0 0 10px; font-size: 28px; line-height: 1.15; }
    p { margin: 0; color: #a1a1aa; line-height: 1.6; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(heading)}</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
