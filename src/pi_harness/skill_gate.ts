import { type AnswerOutcome, type MutationToolName } from "./outcome_gate.js";

export const OUTCOME_DECISION_SKILL = "outcome-decision-checklist";
export const SELF_REVIEW_SKILL = "self-review-gate";

export type SkillGateLoad = {
  seq: number;
  name: string;
};

export type SkillGateMark = {
  seq: number;
  kind: "outcome" | "mutation" | "mutation_plan";
  outcome?: AnswerOutcome;
  tool?: MutationToolName;
};

export type SkillGateValidation = {
  allowed: boolean;
  reason: string;
  required_skill?: string;
  latest_required_skill_seq?: number;
  latest_outcome_seq?: number;
  latest_mutation_plan_seq?: number;
  latest_mutation_seq?: number;
};

export class SkillGate {
  private seq = 0;
  private readonly latestSkillLoads = new Map<string, number>();
  private latestOutcome: { seq: number; outcome: AnswerOutcome } | undefined;
  private latestMutationPlan: { seq: number } | undefined;
  private latestMutation: { seq: number; tool: MutationToolName } | undefined;

  recordSkillLoad(name: string): SkillGateLoad {
    const load = { seq: this.nextSeq(), name };
    this.latestSkillLoads.set(name, load.seq);
    return load;
  }

  recordOutcome(outcome: AnswerOutcome): SkillGateMark {
    const mark = { seq: this.nextSeq(), kind: "outcome" as const, outcome };
    this.latestOutcome = { seq: mark.seq, outcome };
    return mark;
  }

  recordMutation(tool: MutationToolName): SkillGateMark {
    const mark = { seq: this.nextSeq(), kind: "mutation" as const, tool };
    this.latestMutation = { seq: mark.seq, tool };
    return mark;
  }

  recordMutationPlan(): SkillGateMark {
    const mark = { seq: this.nextSeq(), kind: "mutation_plan" as const };
    this.latestMutationPlan = { seq: mark.seq };
    return mark;
  }

  validateBeforeOutcome(): SkillGateValidation {
    return this.requireSkillAfter(OUTCOME_DECISION_SKILL, this.latestOutcome?.seq, "outcome decision");
  }

  validateBeforeImplicitAnswerOutcome(): SkillGateValidation {
    return this.requireSkillAfter(OUTCOME_DECISION_SKILL, undefined, "implicit answer outcome");
  }

  validateBeforeAnswer(): SkillGateValidation {
    const outcomeSkillSeq = this.latestSkillLoads.get(OUTCOME_DECISION_SKILL);
    const requiredAfter = Math.max(
      this.latestOutcome?.seq ?? 0,
      this.latestMutationPlan?.seq ?? 0,
      this.latestMutation?.seq ?? 0,
      outcomeSkillSeq ?? 0,
    );
    return this.requireSkillAfter(SELF_REVIEW_SKILL, requiredAfter || undefined, "final answer");
  }

  snapshot(): Record<string, unknown> {
    return {
      latest_skill_loads: Object.fromEntries(this.latestSkillLoads.entries()),
      ...(this.latestOutcome ? { latest_outcome_seq: this.latestOutcome.seq, latest_outcome: this.latestOutcome.outcome } : {}),
      ...(this.latestMutationPlan ? { latest_mutation_plan_seq: this.latestMutationPlan.seq } : {}),
      ...(this.latestMutation ? { latest_mutation_seq: this.latestMutation.seq, latest_mutation_tool: this.latestMutation.tool } : {}),
    };
  }

  private requireSkillAfter(name: string, afterSeq: number | undefined, action: string): SkillGateValidation {
    const latestLoadSeq = this.latestSkillLoads.get(name);
    const base = {
      required_skill: name,
      ...(latestLoadSeq !== undefined ? { latest_required_skill_seq: latestLoadSeq } : {}),
      ...(this.latestOutcome ? { latest_outcome_seq: this.latestOutcome.seq } : {}),
      ...(this.latestMutationPlan ? { latest_mutation_plan_seq: this.latestMutationPlan.seq } : {}),
      ...(this.latestMutation ? { latest_mutation_seq: this.latestMutation.seq } : {}),
    };

    if (latestLoadSeq === undefined) {
      return {
        allowed: false,
        reason: `${action} blocked: load_skill("${name}") must succeed first`,
        ...base,
      };
    }
    if (afterSeq !== undefined && latestLoadSeq <= afterSeq) {
      return {
        allowed: false,
        reason: `${action} blocked: load_skill("${name}") must be re-run after the latest outcome or mutation`,
        ...base,
      };
    }
    return {
      allowed: true,
      reason: `${action} skill precondition satisfied`,
      ...base,
    };
  }

  private nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }
}
