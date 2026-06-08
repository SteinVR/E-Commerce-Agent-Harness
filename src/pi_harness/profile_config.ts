import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PROFILE_COUNT = 6;
export const PROFILE_IDS = ["pi-1", "pi-2", "pi-3", "pi-4", "pi-5", "pi-6"] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];
export const OPENCODE_AGENT_ID = "opencode";
export type AgentProfileId = ProfileId | typeof OPENCODE_AGENT_ID;

export const OPENAI_CODEX_PROVIDER = "openai-codex";
export const OPENCODE_GO_PROVIDER = "opencode-go";
export const DEFAULT_PROVIDER = OPENCODE_GO_PROVIDER;
export type HarnessProvider = typeof OPENAI_CODEX_PROVIDER | typeof OPENCODE_GO_PROVIDER;

export const DEFAULT_MODEL_BY_PROVIDER: Record<HarnessProvider, string> = {
  [OPENAI_CODEX_PROVIDER]: "gpt-5.4-mini",
  [OPENCODE_GO_PROVIDER]: "deepseek-v4-pro",
};
export const DEFAULT_MODEL = DEFAULT_MODEL_BY_PROVIDER[DEFAULT_PROVIDER];
export const DEFAULT_THINKING = "xhigh";
export const OAUTH_CALLBACK_HOST = "127.0.0.1";
export const OAUTH_CALLBACK_PORTS = [1455, 1457] as const;
export const OAUTH_CALLBACK_PORT = OAUTH_CALLBACK_PORTS[0];
export const OPENCODE_API_KEY_ENV = "OPENCODE_API_KEY";

export function projectRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../..");
}

export function piRoot(): string {
  return join(projectRoot(), ".pi");
}

export function profilesRoot(): string {
  return join(piRoot(), "profiles");
}

export function opencodeAgentRoot(): string {
  return join(piRoot(), OPENCODE_AGENT_ID);
}

export function opencodeAuthPath(): string {
  return join(opencodeAgentRoot(), "auth.json");
}

export function opencodeSessionsDir(): string {
  return join(opencodeAgentRoot(), "sessions");
}

export function profileRoot(profileId: ProfileId): string {
  return join(profilesRoot(), profileId);
}

export function profileAuthPath(profileId: ProfileId): string {
  return join(profileRoot(profileId), "auth.json");
}

export function profileSessionsDir(profileId: ProfileId): string {
  return join(profileRoot(profileId), "sessions");
}

export function profileSettingsPath(profileId: ProfileId): string {
  return join(profileRoot(profileId), "settings.json");
}

export function profileModelsPath(profileId: ProfileId): string {
  return join(profileRoot(profileId), "models.json");
}

export function piBinPath(): string {
  return join(projectRoot(), "node_modules", ".bin", "pi");
}

export function assertProfileId(input: string | undefined): ProfileId {
  if (input && (PROFILE_IDS as readonly string[]).includes(input)) {
    return input as ProfileId;
  }

  throw new Error(`Expected one of: ${PROFILE_IDS.join(", ")}`);
}

export function isProfileId(input: string): input is ProfileId {
  return (PROFILE_IDS as readonly string[]).includes(input);
}

export function assertAgentProfileId(input: string | undefined): AgentProfileId {
  if (input === OPENCODE_AGENT_ID) {
    return input;
  }
  return assertProfileId(input);
}

export function assertHarnessProvider(input: string | undefined): HarnessProvider {
  if (input === OPENAI_CODEX_PROVIDER || input === OPENCODE_GO_PROVIDER) {
    return input;
  }

  throw new Error(`Expected provider ${OPENAI_CODEX_PROVIDER} or ${OPENCODE_GO_PROVIDER}`);
}

export function defaultModelForProvider(provider: HarnessProvider): string {
  return DEFAULT_MODEL_BY_PROVIDER[provider];
}
