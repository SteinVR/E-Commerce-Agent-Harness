import {
  DEFAULT_HARNESS_MODE,
  policyForHarnessMode,
  type HarnessMode,
  type HarnessSourceBundle,
} from "./harness_mode.js";
import * as codeActV1 from "./code_act_v1_prompt.js";
import * as harnessConstraint from "./harness_constraint_prompt.js";
import * as harnessHardPolicy from "./harness_hard_policy_prompt.js";
import { type HarnessSkillManifestEntry } from "./skill_registry.js";

type PromptBundle = {
  buildTrialPrompt(input: PromptInput): string;
  buildFinalAnswerRecoveryPrompt(): string;
  buildNativeSystemPrompt(skills?: HarnessSkillManifestEntry[]): string;
};

const PROMPT_BUNDLES: Record<HarnessSourceBundle, PromptBundle> = {
  "harness-constraint": harnessConstraint,
  "harness-hard-policy": harnessHardPolicy,
  "code-act-v1": codeActV1,
};

export type PromptInput = {
  instruction: string;
  benchmarkId: string;
  taskId: string;
  trialId: string;
  mode?: HarnessMode | undefined;
};

export function buildTrialPrompt(input: PromptInput): string {
  return bundleFor(input.mode).buildTrialPrompt(input);
}

export function buildFinalAnswerRecoveryPrompt(mode: HarnessMode = DEFAULT_HARNESS_MODE): string {
  return bundleFor(mode).buildFinalAnswerRecoveryPrompt();
}

export function buildNativeSystemPrompt(
  skills: HarnessSkillManifestEntry[] = [],
  mode: HarnessMode = DEFAULT_HARNESS_MODE,
): string {
  return bundleFor(mode).buildNativeSystemPrompt(skills);
}

function bundleFor(mode: HarnessMode | undefined): PromptBundle {
  const bundle = policyForHarnessMode(mode ?? DEFAULT_HARNESS_MODE).sourceBundle;
  return PROMPT_BUNDLES[bundle];
}
