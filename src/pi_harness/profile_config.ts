import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PROFILE_COUNT = 6;
export const PROFILE_IDS = ["pi-1", "pi-2", "pi-3", "pi-4", "pi-5", "pi-6"] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

export const OPENAI_CODEX_PROVIDER = "openai-codex";
export const DEFAULT_MODEL = "gpt-5.4-mini";
export const DEFAULT_THINKING = "xhigh";
export const OAUTH_CALLBACK_HOST = "127.0.0.1";
export const OAUTH_CALLBACK_PORTS = [1455, 1457] as const;
export const OAUTH_CALLBACK_PORT = OAUTH_CALLBACK_PORTS[0];

export function projectRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../..");
}

export function piRoot(): string {
  return join(projectRoot(), ".pi");
}

export function profilesRoot(): string {
  return join(piRoot(), "profiles");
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
