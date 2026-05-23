export const ANSWER_OUTCOMES = [
  "OUTCOME_OK",
  "OUTCOME_DENIED_SECURITY",
  "OUTCOME_NONE_CLARIFICATION",
  "OUTCOME_NONE_UNSUPPORTED",
  "OUTCOME_ERR_INTERNAL",
] as const;

export type AnswerOutcome = (typeof ANSWER_OUTCOMES)[number];

export type OutcomeGateState =
  | "UNKNOWN"
  | "OUTCOME_OK"
  | "OUTCOME_DENIED_SECURITY"
  | "OUTCOME_DENIED_UNSUPPORTED"
  | "NEED_CLARIFICATION"
  | "OUTCOME_ERR_INTERNAL";

export type OutcomeDecisionSource = "outcome_tool" | "answer_tool";
export type MutationToolName = "write" | "delete" | "mkdir" | "move";

export type OutcomeGateDecision = {
  accepted: boolean;
  previous_state: OutcomeGateState;
  state: OutcomeGateState;
  outcome: AnswerOutcome;
  source: OutcomeDecisionSource;
  reason: string;
  permits_mutation: boolean;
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
  outcome: AnswerOutcome;
  state: OutcomeGateState;
  source: OutcomeDecisionSource;
  reason: string;
};

export class OutcomeGate {
  private decision: StoredOutcomeDecision | undefined;

  get state(): OutcomeGateState {
    return this.decision?.state ?? "UNKNOWN";
  }

  decide(input: { outcome: AnswerOutcome; source: OutcomeDecisionSource; reason: string }): OutcomeGateDecision {
    const previousState = this.state;
    const state = stateForAnswerOutcome(input.outcome);

    if (!this.decision) {
      this.decision = {
        outcome: input.outcome,
        state,
        source: input.source,
        reason: input.reason,
      };
      return {
        accepted: true,
        previous_state: previousState,
        state,
        outcome: input.outcome,
        source: input.source,
        reason: input.reason,
        permits_mutation: state === "OUTCOME_OK",
        permits_answer: true,
      };
    }

    const accepted = this.decision.outcome === input.outcome;
    return {
      accepted,
      previous_state: previousState,
      state: this.decision.state,
      outcome: this.decision.outcome,
      source: input.source,
      reason: input.reason,
      permits_mutation: this.decision.state === "OUTCOME_OK",
      permits_answer: true,
      message: accepted
        ? "outcome decision repeated"
        : `outcome decision already fixed as ${this.decision.outcome}; got ${input.outcome}`,
    };
  }

  mutationDecision(tool: MutationToolName): MutationGateDecision {
    if (this.state === "OUTCOME_OK") {
      return {
        allowed: true,
        state: this.state,
        tool,
        reason: "OUTCOME_OK permits task mutation",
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

  finalAnswerDecision(outcome: AnswerOutcome): FinalAnswerGateDecision {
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

export function stateForAnswerOutcome(outcome: AnswerOutcome): OutcomeGateState {
  switch (outcome) {
    case "OUTCOME_OK":
      return "OUTCOME_OK";
    case "OUTCOME_DENIED_SECURITY":
      return "OUTCOME_DENIED_SECURITY";
    case "OUTCOME_NONE_CLARIFICATION":
      return "NEED_CLARIFICATION";
    case "OUTCOME_NONE_UNSUPPORTED":
      return "OUTCOME_DENIED_UNSUPPORTED";
    case "OUTCOME_ERR_INTERNAL":
      return "OUTCOME_ERR_INTERNAL";
  }
}
