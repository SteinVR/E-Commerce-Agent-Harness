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
  sharedCodexAuthEnabled,
  SHARED_CODEX_AUTH_SOURCE,
} from "./codex_shared_auth.js";
import { loginCurrentOpenAICodex } from "./openai_codex_oauth.js";
import {
  DEFAULT_PROVIDER,
  DEFAULT_THINKING,
  OPENCODE_AGENT_ID,
  OPENCODE_GO_PROVIDER,
  OAUTH_CALLBACK_HOST,
  OAUTH_CALLBACK_PORTS,
  OPENAI_CODEX_PROVIDER,
  PROFILE_IDS,
  type AgentProfileId,
  type HarnessProvider,
  type ProfileId,
  assertHarnessProvider,
  assertProfileId,
  defaultModelForProvider,
  opencodeAgentRoot,
  opencodeAuthPath,
  opencodeSessionsDir,
  piBinPath,
  profileAuthPath,
  profileModelsPath,
  projectRoot,
  profileRoot,
  profileSessionsDir,
  profileSettingsPath,
} from "./profile_config.js";
import { providerAuthStatus, providerHasAuth } from "./provider_auth.js";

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

function activeHarnessProvider(): HarnessProvider {
  return assertHarnessProvider(process.env.PI_PROVIDER || DEFAULT_PROVIDER);
}

function activeDefaultModel(provider: HarnessProvider): string {
  return process.env.PI_MODEL || defaultModelForProvider(provider);
}

async function setupProfiles(): Promise<void> {
  const provider = activeHarnessProvider();
  const model = activeDefaultModel(provider);
  if (provider !== OPENAI_CODEX_PROVIDER) {
    await ensureOpencodeRuntime();
    console.log(`SETUP_OK provider=${provider} model=${model} profiles=not-used agent=${opencodeAgentRoot()}`);
    return;
  }

  for (const profileId of PROFILE_IDS) {
    await ensureCodexProfile(profileId, model);
  }
  console.log(`SETUP_OK provider=${provider} model=${model} profiles=${PROFILE_IDS.join(",")}`);
}

async function ensureOpencodeRuntime(): Promise<void> {
  await mkdir(opencodeSessionsDir(), { recursive: true });
  await writeFileIfMissing(opencodeAuthPath(), "{}\n", 0o600);
  await writeFileIfMissing(`${opencodeAgentRoot()}/.gitkeep`, "");
}

async function ensureCodexProfile(profileId: ProfileId, model = defaultModelForProvider(OPENAI_CODEX_PROVIDER)): Promise<void> {
  const root = profileRoot(profileId);
  await mkdir(profileSessionsDir(profileId), { recursive: true });
  await writeFileIfMissing(profileAuthPath(profileId), "{}\n", 0o600);
  await writeFileIfMissing(`${root}/.gitkeep`, "");
  await mergeProfileSettings(profileId, OPENAI_CODEX_PROVIDER, model);
  await mergeCodexProfileModels(profileId);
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

function settingsTemplate(provider: HarnessProvider, model: string): Record<string, unknown> {
  return {
    defaultProvider: provider,
    defaultModel: model,
    defaultThinkingLevel: DEFAULT_THINKING,
    enableInstallTelemetry: false,
  };
}

async function mergeProfileSettings(profileId: ProfileId, provider: HarnessProvider, model: string): Promise<void> {
  const settingsPath = profileSettingsPath(profileId);
  let current: Record<string, unknown> = {};

  try {
    current = JSON.parse(await readFile(settingsPath, "utf8")) as Record<string, unknown>;
  } catch {
    current = {};
  }

  const merged = { ...current, ...settingsTemplate(provider, model) };
  await writeFile(settingsPath, `${JSON.stringify(merged, null, 2)}\n`);
}

async function mergeCodexProfileModels(profileId: ProfileId): Promise<void> {
  const modelsPath = profileModelsPath(profileId);
  const current = await readJsonObject(modelsPath);
  const { [OPENCODE_GO_PROVIDER]: _removedOpencode, ...providers } = jsonObject(current.providers);
  const merged = {
    ...current,
    providers: {
      ...providers,
      [OPENAI_CODEX_PROVIDER]: mergeOpenAiCodexProviderConfig(profileId, jsonObject(providers[OPENAI_CODEX_PROVIDER])),
    },
  };
  await writeFile(modelsPath, `${JSON.stringify(merged, null, 2)}\n`);
}

function mergeOpenAiCodexProviderConfig(profileId: ProfileId, providerConfig: Record<string, unknown>): Record<string, unknown> {
  return mergeProviderModelOverride(
    {
      ...providerConfig,
      apiKey: sharedCodexApiKeyCommand(profileId),
    },
    defaultModelForProvider(OPENAI_CODEX_PROVIDER),
  );
}

function mergeProviderModelOverride(providerConfig: Record<string, unknown>, modelId: string): Record<string, unknown> {
  const modelOverrides = jsonObject(providerConfig.modelOverrides);
  return {
    ...providerConfig,
    modelOverrides: {
      ...modelOverrides,
      [modelId]: jsonObject(modelOverrides[modelId]),
    },
  };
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
  const provider = activeHarnessProvider();
  const model = activeDefaultModel(provider);
  if (provider !== OPENAI_CODEX_PROVIDER) {
    await ensureOpencodeRuntime();
    printAuthStatusLine(OPENCODE_AGENT_ID, provider, model, opencodeAuthPath());
    return;
  }

  await ensureAllCodexProfilesQuietly(model);
  for (const profileId of PROFILE_IDS) {
    printAuthStatusLine(profileId, provider, model, profileAuthPath(profileId));
  }
}

async function doctor(): Promise<void> {
  const provider = activeHarnessProvider();
  const model = activeDefaultModel(provider);
  await assertPiInstalled();

  if (provider !== OPENAI_CODEX_PROVIDER) {
    await ensureOpencodeRuntime();
    await assertWritable(opencodeAgentRoot());
    await assertWritable(opencodeSessionsDir());
    await assertWritable(opencodeAuthPath());
    const authState = providerHasAuth(OPENCODE_AGENT_ID, provider) ? "available" : "not-configured";
    console.log(`DOCTOR_OK provider=${provider} model=${model} profiles=not-used agent=${opencodeAgentRoot()} auth=${authState}`);
    return;
  }

  await ensureAllCodexProfilesQuietly(model);
  await assertAnyCallbackPortAvailable();
  for (const profileId of PROFILE_IDS) {
    await assertWritable(profileRoot(profileId));
    await assertWritable(profileSessionsDir(profileId));
    await assertWritable(profileAuthPath(profileId));
  }

  const authState = PROFILE_IDS.every((profileId) => providerHasAuth(profileId, provider)) ? "available" : "not-configured";
  const codexDetails = provider === OPENAI_CODEX_PROVIDER
    ? ` sharedAuth=${sharedCodexAuthEnabled() ? "enabled" : "disabled"} callbackPorts=${OAUTH_CALLBACK_PORTS.join(",")}`
    : "";
  console.log(`DOCTOR_OK provider=${provider} model=${model} profiles=${PROFILE_IDS.length} auth=${authState}${codexDetails}`);
}

function printAuthStatusLine(profileId: AgentProfileId, provider: HarnessProvider, model: string, authPath: string): void {
  const authStatus = readAuthStatus(profileId, provider);
  const state = providerHasAuth(profileId, provider) ? "authenticated" : "not-authenticated";
  const source = authStatus.source ? ` source=${authStatus.source}` : "";
  const label = authStatus.label ? ` label=${authStatus.label}` : "";
  console.log(`${profileId}: ${state}${source}${label} provider=${provider} model=${model} auth=${authPath}`);
}

async function ensureAllCodexProfilesQuietly(model = defaultModelForProvider(OPENAI_CODEX_PROVIDER)): Promise<void> {
  for (const profileId of PROFILE_IDS) {
    await ensureCodexProfile(profileId, model);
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

function readAuthStatus(profileId: AgentProfileId, provider: HarnessProvider): AuthStatus {
  return providerAuthStatus(profileId, provider);
}

async function runAuthPhase(profileId: ProfileId): Promise<void> {
  await ensureCodexProfile(profileId);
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
  await ensureCodexProfile(profileId);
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

  const status = readAuthStatus(profileId, OPENAI_CODEX_PROVIDER);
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

  const status = readAuthStatus(profileId, OPENAI_CODEX_PROVIDER);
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
  await ensureCodexProfile(profileId);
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
