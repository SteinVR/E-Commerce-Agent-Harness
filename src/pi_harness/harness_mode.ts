export const HARNESS_MODES = ["standard", "strict", "codeact-preview"] as const;

export type HarnessMode = (typeof HARNESS_MODES)[number];

export const DEFAULT_HARNESS_MODE: HarnessMode = "standard";

export type HarnessModePolicy = {
  mode: HarnessMode;
  systemPromptKind: HarnessMode;
  trialPromptKind: HarnessMode;
  skillNames: string[];
  enableChecklist: boolean;
  enableCodeAct: boolean;
  nativeToolPlane: "full" | "readonly";
};

const POLICIES: Record<HarnessMode, HarnessModePolicy> = {
  standard: {
    mode: "standard",
    systemPromptKind: "standard",
    trialPromptKind: "standard",
    skillNames: ["outcome-decision-checklist", "self-review-gate"],
    enableChecklist: false,
    enableCodeAct: false,
    nativeToolPlane: "full",
  },
  strict: {
    mode: "strict",
    systemPromptKind: "strict",
    trialPromptKind: "strict",
    skillNames: ["outcome-decision-checklist", "strict-checklist", "self-review-gate"],
    enableChecklist: true,
    enableCodeAct: false,
    nativeToolPlane: "full",
  },
  "codeact-preview": {
    mode: "codeact-preview",
    systemPromptKind: "codeact-preview",
    trialPromptKind: "codeact-preview",
    skillNames: ["codeact-task-solver", "outcome-decision-checklist", "self-review-gate"],
    enableChecklist: false,
    enableCodeAct: true,
    nativeToolPlane: "readonly",
  },
};

export function policyForHarnessMode(mode: HarnessMode): HarnessModePolicy {
  return POLICIES[mode];
}

export function assertHarnessMode(input: string | undefined): HarnessMode {
  if (input && (HARNESS_MODES as readonly string[]).includes(input)) {
    return input as HarnessMode;
  }
  throw new Error(`Expected harness mode ${HARNESS_MODES.join(", ")}`);
}

export function parseHarnessMode(input: string | boolean | undefined, fallback: HarnessMode = DEFAULT_HARNESS_MODE): HarnessMode {
  if (input === undefined || input === false) {
    return fallback;
  }
  if (input === true) {
    throw new Error(`--mode requires one of: ${HARNESS_MODES.join(", ")}`);
  }
  return assertHarnessMode(input);
}
