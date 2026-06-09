import { join } from "node:path";

import {
  DEFAULT_PROVIDER,
  DEFAULT_THINKING,
  OPENCODE_AGENT_ID,
  OPENAI_CODEX_PROVIDER,
  type AgentProfileId,
  type HarnessProvider,
  type ProfileId,
  assertHarnessProvider,
  assertProfileId,
  defaultModelForProvider,
  projectRoot,
} from "./profile_config.js";
import { DEFAULT_HARNESS_MODE, assertHarnessMode, type HarnessMode } from "./harness_mode.js";

export const DEFAULT_BENCHMARK_ID = "bitgn/ecom1-dev";
export const DEFAULT_BITGN_HOST = "https://api.bitgn.com";
export const BASELINE_TRIAL_TIMEOUT_MS = 20 * 60 * 1000;
export const DEFAULT_TRIAL_TIMEOUT_MS = BASELINE_TRIAL_TIMEOUT_MS;
export const DEFAULT_STALL_TIMEOUT_MS = BASELINE_TRIAL_TIMEOUT_MS;
export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_PROFILE_IDS: ProfileId[] = ["pi-3", "pi-2", "pi-1"];

export type HarnessConfig = {
  bitgnHost: string;
  benchmarkId: string;
  bitgnApiKey: string;
  provider: HarnessProvider;
  model: string;
  thinkingLevel: string;
  profiles: AgentProfileId[];
  parallelProfileGroups: AgentProfileId[][];
  trialTimeoutMs: number;
  stallTimeoutMs: number;
  maxRetries: number;
  mode: HarnessMode;
  logsDir: string;
  runtimeLogsDir: string;
  reportsDir: string;
  workspacesRoot: string;
  runtimeTemplateDir: string;
  proxyScriptPath: string;
  pythonPath: string;
};

export function harnessConfigFromEnv(env: NodeJS.ProcessEnv = process.env): HarnessConfig {
  const root = projectRoot();
  const provider = assertHarnessProvider(env.PI_PROVIDER || DEFAULT_PROVIDER);
  const codexProfiles = provider === OPENAI_CODEX_PROVIDER ? parseProfileList(env.PI_PROFILES, DEFAULT_PROFILE_IDS) : [];
  const profiles: AgentProfileId[] = provider === OPENAI_CODEX_PROVIDER ? codexProfiles : [OPENCODE_AGENT_ID];
  const parallelProfileGroups: AgentProfileId[][] = provider === OPENAI_CODEX_PROVIDER
    ? parseProfileGroups(env.PI_PROFILE_GROUPS, codexProfiles)
    : [[OPENCODE_AGENT_ID]];
  return {
    bitgnHost: env.BITGN_HOST || DEFAULT_BITGN_HOST,
    benchmarkId: env.BENCH_ID || env.BITGN_BENCHMARK_ID || DEFAULT_BENCHMARK_ID,
    bitgnApiKey: env.BITGN_API_KEY || "",
    provider,
    model: env.PI_MODEL || defaultModelForProvider(provider),
    thinkingLevel: env.PI_THINKING || DEFAULT_THINKING,
    profiles,
    parallelProfileGroups,
    trialTimeoutMs: parsePositiveIntAtLeast(env.TRIAL_TIMEOUT_MS, DEFAULT_TRIAL_TIMEOUT_MS, BASELINE_TRIAL_TIMEOUT_MS),
    stallTimeoutMs: parsePositiveIntAtLeast(env.STALL_TIMEOUT_MS, DEFAULT_STALL_TIMEOUT_MS, BASELINE_TRIAL_TIMEOUT_MS),
    maxRetries: parsePositiveInt(env.MAX_RETRIES, DEFAULT_MAX_RETRIES),
    mode: env.PI_HARNESS_MODE ? assertHarnessMode(env.PI_HARNESS_MODE) : DEFAULT_HARNESS_MODE,
    logsDir: join(root, "logs"),
    runtimeLogsDir: join(root, "logs", "runtime"),
    reportsDir: join(root, "logs", "project", "reports"),
    workspacesRoot: join(root, "workspaces"),
    runtimeTemplateDir: join(root, "src", "runtime_template"),
    proxyScriptPath: join(root, "src", "bitgn_proxy", "server.py"),
    pythonPath: env.PYTHON || join(root, ".venv", "bin", "python"),
  };
}

export function parseProfileList(input: string | undefined, fallback: ProfileId[]): ProfileId[] {
  const raw = input ? input.split(",").map((item) => item.trim()).filter(Boolean) : [];
  const parsed = raw.length > 0 ? raw : fallback;
  return parsed.map((profile) => assertProfileId(profile));
}

function parseProfileGroups(input: string | undefined, fallback: ProfileId[]): ProfileId[][] {
  if (!input) {
    return fallback.map((profile) => [profile]);
  }
  const groups = input
    .split(";")
    .map((group) => group.trim())
    .filter(Boolean)
    .map((group) => parseProfileList(group, []));
  return groups.length > 0 ? groups : fallback.map((profile) => [profile]);
}

function parsePositiveInt(input: string | undefined, fallback: number): number {
  if (!input) {
    return fallback;
  }
  const value = Number.parseInt(input, 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function parsePositiveIntAtLeast(input: string | undefined, fallback: number, minimum: number): number {
  return Math.max(parsePositiveInt(input, fallback), minimum);
}
