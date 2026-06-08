export const ANSWER_OUTCOMES = [
  "OUTCOME_OK",
  "OUTCOME_DENIED_SECURITY",
  "OUTCOME_NONE_CLARIFICATION",
  "OUTCOME_NONE_UNSUPPORTED",
  "OUTCOME_ERR_INTERNAL",
] as const;

export type AnswerOutcome = (typeof ANSWER_OUTCOMES)[number];

export type OutcomeGateState = "UNKNOWN" | AnswerOutcome;
export type OutcomeDecisionSource = "outcome_tool" | "answer_tool" | "commit_solution_tool";
export type MutationToolName = "write" | "delete" | "mkdir" | "move";

export type OutcomeGateDecision = {
  accepted: boolean;
  decision_id: number;
  previous_state: OutcomeGateState;
  state: OutcomeGateState;
  outcome: AnswerOutcome;
  source: OutcomeDecisionSource;
  reason: string;
  permits_mutation: boolean;
  permits_mutation_plan: boolean;
  permits_answer: boolean;
  message?: string;
};

export type MutationGateDecision = {
  allowed: boolean;
  state: OutcomeGateState;
  tool: MutationToolName;
  reason: string;
};

export type FinalAnswerGateDecision = {
  allowed: boolean;
  state: OutcomeGateState;
  outcome: AnswerOutcome;
  reason: string;
  implicit_decision?: OutcomeGateDecision;
};

type StoredOutcomeDecision = {
  decision_id: number;
  outcome: AnswerOutcome;
  state: OutcomeGateState;
  source: OutcomeDecisionSource;
  reason: string;
};

export class OutcomeGate {
  private decision: StoredOutcomeDecision | undefined;
  private nextDecisionId = 1;

  get state(): OutcomeGateState {
    return this.decision?.state ?? "UNKNOWN";
  }

  get latestOutcome(): AnswerOutcome | undefined {
    return this.decision?.outcome;
  }

  get latestDecisionId(): number | undefined {
    return this.decision?.decision_id;
  }

  decide(input: { outcome: AnswerOutcome; source: OutcomeDecisionSource; reason: string }): OutcomeGateDecision {
    const previousState = this.state;
    const normalizedReason = normalizeReason(input.reason);
    const decisionId = this.nextDecisionId;
    this.nextDecisionId += 1;
    this.decision = {
      decision_id: decisionId,
      outcome: input.outcome,
      state: input.outcome,
      source: input.source,
      reason: normalizedReason,
    };

    return {
      accepted: true,
      decision_id: decisionId,
      previous_state: previousState,
      state: input.outcome,
      outcome: input.outcome,
      source: input.source,
      reason: normalizedReason,
      permits_mutation: false,
      permits_mutation_plan: input.outcome === "OUTCOME_OK",
      permits_answer: true,
      ...(previousState !== "UNKNOWN" && previousState !== input.outcome
        ? { message: `outcome decision changed from ${previousState} to ${input.outcome}` }
        : {}),
    };
  }

  mutationDecision(tool: MutationToolName): MutationGateDecision {
    if (this.state === "OUTCOME_OK") {
      return {
        allowed: true,
        state: this.state,
        tool,
        reason: "OUTCOME_OK permits mutation_plan-gated task mutation",
      };
    }

    if (this.state === "UNKNOWN") {
      return {
        allowed: false,
        state: this.state,
        tool,
        reason: "mutation blocked until outcome decision is recorded",
      };
    }

    return {
      allowed: false,
      state: this.state,
      tool,
      reason: `${this.state} does not permit task mutation`,
    };
  }

  finalAnswerDecision(
    outcome: AnswerOutcome,
    options: { blockOkReason?: string | undefined } = {},
  ): FinalAnswerGateDecision {
    if (outcome === "OUTCOME_OK" && options.blockOkReason) {
      return {
        allowed: false,
        state: this.state,
        outcome,
        reason: options.blockOkReason,
      };
    }

    if (!this.decision) {
      const implicitDecision = this.decide({
        outcome,
        source: "answer_tool",
        reason: "final answer recorded outcome decision",
      });
      return {
        allowed: true,
        state: implicitDecision.state,
        outcome,
        reason: "answer accepted with implicit outcome decision",
        implicit_decision: implicitDecision,
      };
    }

    if (this.decision.outcome !== outcome) {
      return {
        allowed: false,
        state: this.decision.state,
        outcome,
        reason: `answer outcome ${outcome} does not match recorded decision ${this.decision.outcome}`,
      };
    }

    return {
      allowed: true,
      state: this.decision.state,
      outcome,
      reason: "answer outcome matches recorded decision",
    };
  }
}

export function isAnswerOutcome(value: unknown): value is AnswerOutcome {
  return typeof value === "string" && (ANSWER_OUTCOMES as readonly string[]).includes(value);
}

function normalizeReason(reason: string): string {
  const trimmed = reason.trim();
  return trimmed.length > 0 ? trimmed : "outcome decision recorded";
}
