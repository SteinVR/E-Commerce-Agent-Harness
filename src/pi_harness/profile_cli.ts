import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { access, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { join } from "node:path";

import { AuthStorage, type AuthStatus, type OAuthCredential } from "@earendil-works/pi-coding-agent";

import {
  codexAuthPathForProfile,
  codexHomeForProfile,
  getProfileAuthSummary,
  sharedCodexAuthEnabled,
  SHARED_CODEX_AUTH_SOURCE,
} from "./codex_shared_auth.js";
import { loginCurrentOpenAICodex } from "./openai_codex_oauth.js";
import {
  DEFAULT_MODEL,
  DEFAULT_THINKING,
  OAUTH_CALLBACK_HOST,
  OAUTH_CALLBACK_PORTS,
  OPENAI_CODEX_PROVIDER,
  PROFILE_IDS,
  type ProfileId,
  assertProfileId,
  piBinPath,
  profileAuthPath,
  profileModelsPath,
  projectRoot,
  profileRoot,
  profileSessionsDir,
  profileSettingsPath,
} from "./profile_config.js";

type Command =
  | "setup"
  | "status"
  | "doctor"
  | "auth-phase"
  | "login"
  | "login-all"
  | "pi";

type CliOptions = {
  noOpen: boolean;
};

const settingsTemplate = {
  defaultProvider: OPENAI_CODEX_PROVIDER,
  defaultModel: DEFAULT_MODEL,
  defaultThinkingLevel: DEFAULT_THINKING,
  enableInstallTelemetry: false,
};

async function main(): Promise<void> {
  const [commandInput, ...rest] = process.argv.slice(2);
  const command = parseCommand(commandInput);

  switch (command) {
    case "setup":
      await setupProfiles();
      break;
    case "status":
      await printStatus();
      break;
    case "doctor":
      await doctor();
      break;
    case "auth-phase":
      await runAuthPhase(assertProfileId(rest[0]));
      break;
    case "login":
      await loginProfile(assertProfileId(rest[0]), parseOptions(rest.slice(1)));
      break;
    case "login-all":
      await loginAll(parseOptions(rest));
      break;
    case "pi":
      await runPi(assertProfileId(rest[0]), stripSeparator(rest.slice(1)));
      break;
  }
}

function parseCommand(inputCommand: string | undefined): Command {
  const commands: Command[] = ["setup", "status", "doctor", "auth-phase", "login", "login-all", "pi"];
  if (inputCommand && commands.includes(inputCommand as Command)) {
    return inputCommand as Command;
  }

  throw new Error(`Usage: tsx src/pi_harness/profile_cli.ts <${commands.join("|")}>`);
}

function parseOptions(args: string[]): CliOptions {
  return {
    noOpen: args.includes("--no-open"),
  };
}

function stripSeparator(args: string[]): string[] {
  return args[0] === "--" ? args.slice(1) : args;
}

async function setupProfiles(): Promise<void> {
  for (const profileId of PROFILE_IDS) {
    await ensureProfile(profileId);
  }
  console.log(`SETUP_OK profiles=${PROFILE_IDS.join(",")}`);
}

async function ensureProfile(profileId: ProfileId): Promise<void> {
  const root = profileRoot(profileId);
  await mkdir(profileSessionsDir(profileId), { recursive: true });
  await writeFileIfMissing(profileAuthPath(profileId), "{}\n", 0o600);
  await writeFileIfMissing(`${root}/.gitkeep`, "");
  await mergeProfileSettings(profileId);
  await mergeProfileModels(profileId);
}

async function writeFileIfMissing(path: string, content: string, mode?: number): Promise<void> {
  try {
    await access(path, fsConstants.F_OK);
    if (mode !== undefined) {
      await chmod(path, mode);
    }
  } catch {
    await writeFile(path, content, { mode });
  }
}

async function mergeProfileSettings(profileId: ProfileId): Promise<void> {
  const settingsPath = profileSettingsPath(profileId);
  let current: Record<string, unknown> = {};

  try {
    current = JSON.parse(await readFile(settingsPath, "utf8")) as Record<string, unknown>;
  } catch {
    current = {};
  }

  const merged = { ...settingsTemplate, ...current };
  await writeFile(settingsPath, `${JSON.stringify(merged, null, 2)}\n`);
}

async function mergeProfileModels(profileId: ProfileId): Promise<void> {
  const modelsPath = profileModelsPath(profileId);
  const current = await readJsonObject(modelsPath);
  const providers = jsonObject(current.providers);
  const providerConfig = jsonObject(providers[OPENAI_CODEX_PROVIDER]);
  const modelOverrides = jsonObject(providerConfig.modelOverrides);

  const mergedProvider = {
    ...providerConfig,
    apiKey: sharedCodexApiKeyCommand(profileId),
    modelOverrides: {
      ...modelOverrides,
      [DEFAULT_MODEL]: jsonObject(modelOverrides[DEFAULT_MODEL]),
    },
  };
  const merged = {
    ...current,
    providers: {
      ...providers,
      [OPENAI_CODEX_PROVIDER]: mergedProvider,
    },
  };
  await writeFile(modelsPath, `${JSON.stringify(merged, null, 2)}\n`);
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  try {
    return parseJsonObject(await readFile(path, "utf8"));
  } catch {
    return {};
  }
}

function jsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function sharedCodexApiKeyCommand(profileId: ProfileId): string {
  return [
    `!cd ${shellQuote(projectRoot())}`,
    `${shellQuote(join(projectRoot(), "node_modules", ".bin", "tsx"))} ${shellQuote(join(projectRoot(), "src", "pi_harness", "codex_token_cli.ts"))} ${profileId}`,
  ].join(" && ");
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

async function printStatus(): Promise<void> {
  await ensureAllProfilesQuietly();
  for (const profileId of PROFILE_IDS) {
    const authStatus = readAuthStatus(profileId);
    const state = authStatus.configured ? "authenticated" : "not-authenticated";
    const source = authStatus.source ? ` source=${authStatus.source}` : "";
    const label = authStatus.label ? ` label=${authStatus.label}` : "";
    console.log(`${profileId}: ${state}${source}${label} auth=${profileAuthPath(profileId)}`);
  }
}

async function doctor(): Promise<void> {
  await ensureAllProfilesQuietly();
  await assertPiInstalled();
  await assertAnyCallbackPortAvailable();

  for (const profileId of PROFILE_IDS) {
    await assertWritable(profileRoot(profileId));
    await assertWritable(profileSessionsDir(profileId));
    await assertWritable(profileAuthPath(profileId));
  }

  console.log(
    `DOCTOR_OK provider=${OPENAI_CODEX_PROVIDER} profiles=${PROFILE_IDS.length} sharedAuth=${sharedCodexAuthEnabled() ? "enabled" : "disabled"} callbackPorts=${OAUTH_CALLBACK_PORTS.join(",")}`,
  );
}

async function ensureAllProfilesQuietly(): Promise<void> {
  for (const profileId of PROFILE_IDS) {
    await ensureProfile(profileId);
  }
}

async function assertPiInstalled(): Promise<void> {
  await access(piBinPath(), fsConstants.X_OK);
}

async function assertWritable(path: string): Promise<void> {
  await access(path, fsConstants.W_OK);
}

async function assertAnyCallbackPortAvailable(): Promise<void> {
  const errors: string[] = [];
  for (const port of OAUTH_CALLBACK_PORTS) {
    try {
      await assertCallbackPortAvailable(port);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${port}: ${message}`);
    }
  }

  throw new Error(`No OAuth callback port available on ${OAUTH_CALLBACK_HOST} (${errors.join("; ")})`);
}

async function assertCallbackPortAvailable(port: number): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const server = createServer();
    server.once("error", (error) => rejectPromise(error));
    server.listen(port, OAUTH_CALLBACK_HOST, () => {
      server.close(() => resolvePromise());
    });
  });
}

function readAuthStatus(profileId: ProfileId): AuthStatus {
  return getProfileAuthSummary(profileId) as AuthStatus;
}

async function runAuthPhase(profileId: ProfileId): Promise<void> {
  await ensureProfile(profileId);
  if (sharedCodexAuthEnabled()) {
    throw new Error(
      `auth-phase would create a separate PI OAuth grant. Shared auth is enabled; run profiles:login -- ${profileId} to login the mapped Codex profile, or set PI_SHARED_CODEX_AUTH=0 for local PI OAuth.`,
    );
  }

  await loginCurrentOpenAICodex({
    originator: "bitgn-pi",
    onAuth: (auth) => {
      console.log(`AUTH_PHASE_OK profile=${profileId} provider=${OPENAI_CODEX_PROVIDER} callback=${auth.redirectUri}`);
      console.log(`AUTH_URL ${auth.url}`);
      process.exitCode = 0;
      setTimeout(() => process.exit(0), 0);
    },
    onPrompt: async () => {
      throw new Error("auth-phase should exit before prompting for a manual code");
    },
  });
}

async function loginProfile(profileId: ProfileId, options: CliOptions): Promise<void> {
  await ensureProfile(profileId);
  if (sharedCodexAuthEnabled()) {
    await loginSharedCodexProfile(profileId);
    return;
  }

  const authStorage = await AuthStorage.create(profileAuthPath(profileId));
  const readline = createInterface({ input, output });

  try {
    const credentials = await loginCurrentOpenAICodex({
      originator: "bitgn-pi",
      onAuth: (auth) => {
        console.log(`LOGIN_URL profile=${profileId}`);
        console.log(auth.url);
        if (!options.noOpen) {
          openBrowser(auth.url);
        }
      },
      onPrompt: async (prompt) => readline.question(`${prompt.message}\n> `),
      onManualCodeInput: async () => readline.question("Browser callback is active. Paste callback URL/code here only if automatic callback fails:\n> "),
    });
    const credential: OAuthCredential = {
      type: "oauth",
      ...credentials,
    };
    authStorage.set(OPENAI_CODEX_PROVIDER, credential);
  } finally {
    readline.close();
  }

  const status = readAuthStatus(profileId);
  if (!status.configured) {
    throw new Error(`Login finished but ${profileId} is still not authenticated`);
  }

  console.log(`LOGIN_OK profile=${profileId} auth=${profileAuthPath(profileId)}`);
}

async function loginSharedCodexProfile(profileId: ProfileId): Promise<void> {
  const codexHome = codexHomeForProfile(profileId);
  await mkdir(codexHome, { recursive: true });
  console.log(`LOGIN_SHARED profile=${profileId} source=${SHARED_CODEX_AUTH_SOURCE} codexHome=${codexHome}`);

  const child = spawn("codex", ["login"], {
    env: {
      ...process.env,
      CODEX_HOME: codexHome,
    },
    stdio: "inherit",
  });

  const exitCode = await new Promise<number>((resolvePromise) => {
    child.on("exit", (code) => resolvePromise(code ?? 1));
  });
  if (exitCode !== 0) {
    throw new Error(`codex login failed for ${profileId} with exit code ${exitCode}`);
  }

  const status = readAuthStatus(profileId);
  if (!status.configured) {
    throw new Error(`Codex login finished but ${profileId} cannot read shared auth at ${codexAuthPathForProfile(profileId)}`);
  }
  console.log(`LOGIN_OK profile=${profileId} source=${SHARED_CODEX_AUTH_SOURCE} auth=${codexAuthPathForProfile(profileId)}`);
}

async function loginAll(options: CliOptions): Promise<void> {
  for (const profileId of PROFILE_IDS) {
    console.log(`LOGIN_NEXT profile=${profileId}`);
    await loginProfile(profileId, options);
  }
  console.log(`LOGIN_ALL_OK profiles=${PROFILE_IDS.length}`);
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // Invalid auth storage should not block recovery; setup will keep a valid JSON file.
  }
  return {};
}

function openBrowser(url: string): void {
  if (process.platform !== "darwin") {
    return;
  }

  const child = spawn("open", [url], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

async function runPi(profileId: ProfileId, args: string[]): Promise<void> {
  await ensureProfile(profileId);
  await assertPiInstalled();

  const child = spawn(piBinPath(), args, {
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: profileRoot(profileId),
      PI_CODING_AGENT_SESSION_DIR: profileSessionsDir(profileId),
    },
    stdio: "inherit",
  });

  const exitCode = await new Promise<number>((resolvePromise) => {
    child.on("exit", (code) => resolvePromise(code ?? 1));
  });

  process.exitCode = exitCode;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`ERROR ${message}`);
  process.exitCode = 1;
});
