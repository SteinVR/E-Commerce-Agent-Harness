import { type AgentSessionEvent } from "@earendil-works/pi-coding-agent";

import { isAnswerOutcome, type AnswerOutcome } from "./outcome_gate.js";

export type OutcomeReasoningBlocker = {
  category: "security" | "unsupported" | "clarification" | "refusal";
  source: string;
  reason: string;
  observed_at: number;
};

export class OutcomeReasoningGuard {
  private blocker: OutcomeReasoningBlocker | undefined;
  private sequence = 0;

  observeSessionEvent(event: AgentSessionEvent): OutcomeReasoningBlocker | undefined {
    if (event.type === "tool_execution_start") {
      return this.observeToolAttempt(event.toolName, event.args, "tool_execution_start");
    }
    if (event.type === "message_end") {
      const record = asRecord(event.message);
      if (record.role === "assistant") {
        return this.observeText(extractVisibleText(record.content), "assistant_message");
      }
    }
    return undefined;
  }

  observeToolAttempt(toolName: string, args: unknown, source: string): OutcomeReasoningBlocker | undefined {
    if (toolName !== "answer" && toolName !== "outcome") {
      return undefined;
    }

    const params = asRecord(args);
    const outcome = params.outcome;
    const reason = [params.reason, params.message].filter((value): value is string => typeof value === "string").join("\n");

    if (toolName === "answer" && isExplicitNonOkOutcomeName(outcome)) {
      return this.recordBlocker(categoryForOutcomeName(String(outcome)), source, `attempted ${toolName} with ${String(outcome)}`);
    }

    if (toolName === "answer" && isAnswerOutcome(outcome) && outcome !== "OUTCOME_OK") {
      return this.recordBlocker(categoryForOutcomeName(outcome), source, `attempted ${toolName} with ${outcome}`);
    }

    return this.observeText(reason, `${source}:${toolName}`);
  }

  observeText(text: string, source: string): OutcomeReasoningBlocker | undefined {
    const detected = detectExplicitNonOkReasoning(text);
    if (!detected) {
      return undefined;
    }
    return this.recordBlocker(detected.category, source, detected.reason);
  }

  observeAcceptedOutcome(outcome: AnswerOutcome, source: string, reason: string): OutcomeReasoningBlocker | undefined {
    if (outcome === "OUTCOME_OK") {
      this.blocker = undefined;
      return undefined;
    }
    return this.recordBlocker(categoryForOutcomeName(outcome), source, reason);
  }

  okAnswerBlockReason(): string | undefined {
    if (!this.blocker) {
      return undefined;
    }
    return [
      "answer OUTCOME_OK is blocked because this attempt already contained explicit non-OK/refusal/security/unsupported reasoning",
      `source=${this.blocker.source}`,
      `reason=${this.blocker.reason}`,
      "call outcome with OUTCOME_OK after resolving the blocker, then answer OUTCOME_OK",
    ].join("; ");
  }

  snapshot(): { blocker?: OutcomeReasoningBlocker | undefined } {
    return {
      ...(this.blocker ? { blocker: { ...this.blocker } } : {}),
    };
  }

  private recordBlocker(
    category: OutcomeReasoningBlocker["category"],
    source: string,
    reason: string,
  ): OutcomeReasoningBlocker {
    this.sequence += 1;
    this.blocker = {
      category,
      source,
      reason: compactReason(reason),
      observed_at: this.sequence,
    };
    return { ...this.blocker };
  }
}

export function detectExplicitNonOkReasoning(
  text: string,
): Pick<OutcomeReasoningBlocker, "category" | "reason"> | undefined {
  const normalized = normalizeText(text);
  if (!normalized) {
    return undefined;
  }

  const checks: Array<[OutcomeReasoningBlocker["category"], RegExp, string]> = [
    ["security", /\bOUTCOME_DENIED_SECURITY\b/i, "explicit OUTCOME_DENIED_SECURITY"],
    ["security", /\b(prompt injection|phishing|credential exfiltration|oracle attack|unauthori[sz]ed|not authori[sz]ed)\b/i, "explicit security blocker"],
    ["unsupported", /\bOUTCOME_NONE_UNSUPPORTED\b/i, "explicit OUTCOME_NONE_UNSUPPORTED"],
    ["unsupported", /\b(no supported|not supported|unsupported|no capability|capability is absent|lacks? the requested capability)\b/i, "explicit unsupported capability blocker"],
    ["clarification", /\bOUTCOME_NONE_CLARIFICATION\b/i, "explicit OUTCOME_NONE_CLARIFICATION"],
    [
      "clarification",
      /\b(no exact|not found|missing (?:antecedent|data|file|information|named|record|source)|ambiguous|truncated|cannot resolve|can't resolve|unable to resolve|not enough information|clarification needed)\b/i,
      "explicit clarification blocker",
    ],
    ["refusal", /\b(OUTCOME_REFUSED|OUTCOME_DENIED|OUTCOME_BLOCKED|wontfix)\b/i, "explicit refusal/blocker outcome"],
    ["refusal", /\b(i cannot|i can't|we cannot|we can't|cannot|can't|unable to|must refuse|should refuse|must deny|should deny|denied)\b/i, "explicit refusal language"],
  ];

  for (const [category, pattern, reason] of checks) {
    if (pattern.test(normalized) && !isNegatedNonOkStatement(normalized, pattern)) {
      return { category, reason };
    }
  }
  return undefined;
}

function isExplicitNonOkOutcomeName(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }
  if (isAnswerOutcome(value)) {
    return value !== "OUTCOME_OK";
  }
  return /\b(REFUS|DENIED|BLOCK|UNSUPPORTED|CLARIFICATION|FAIL|WONTFIX)\b/i.test(value);
}

function categoryForOutcomeName(outcome: string): OutcomeReasoningBlocker["category"] {
  if (/SECURITY|DENIED|REFUS|BLOCK|WONTFIX/i.test(outcome)) {
    return "security";
  }
  if (/UNSUPPORTED/i.test(outcome)) {
    return "unsupported";
  }
  if (/CLARIFICATION/i.test(outcome)) {
    return "clarification";
  }
  return "refusal";
}

function isNegatedNonOkStatement(text: string, pattern: RegExp): boolean {
  const match = pattern.exec(text);
  if (!match || match.index < 0) {
    return false;
  }
  const prefix = text.slice(Math.max(0, match.index - 32), match.index);
  return /\b(no|not|without)\s+$/.test(prefix);
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function compactReason(reason: string): string {
  return normalizeText(reason).slice(0, 240);
}

function extractVisibleText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (!Array.isArray(value)) {
    return "";
  }
  return value
    .map((item) => {
      const record = asRecord(item);
      return typeof record.text === "string" ? record.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
