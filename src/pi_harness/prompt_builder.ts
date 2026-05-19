import { BITGN_TOOL_NAMES } from "../pi_extensions/bitgn_trial_tools/tools.js";

export type PromptInput = {
  instruction: string;
  benchmarkId: string;
  taskId: string;
  trialId: string;
};

export function buildTrialPrompt(input: PromptInput): string {
  return `TASK INSTRUCTION (from BitGN competition harness):
---
${input.instruction}
---

Benchmark: ${input.benchmarkId}
Task id: ${input.taskId}
Trial id: ${input.trialId}

Use only the native BitGN tools exposed in this session for task data: ${BITGN_TOOL_NAMES.join(", ")} plus todo.
The native tools operate on the remote trial environment. The local workspace only contains your operating instructions and verification skill.

Follow the startup sequence and invariants in AGENTS.md before taking action. The remote trial environment also has its own AGENTS.md or AGENTS.MD; read it through the native read tool and follow its environment-specific rules.

Before final answer submission, use the verification skill and then call the native answer tool with message, outcome, and explicit refs.`;
}

export function buildVerificationReminder(): string {
  return "The verification skill is preloaded as instruction context. Do not read local skill paths with native BitGN tools.";
}
