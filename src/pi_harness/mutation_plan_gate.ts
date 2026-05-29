import { type MutationToolName, type OutcomeGate } from "./outcome_gate.js";

export type MutationPlanCheckStatus = "clear" | "blocked" | "not_applicable";
export type MutationPlanCheckName =
  | "security"
  | "docs_consistency"
  | "exactness"
  | "scope"
  | "capability"
  | "record_flags";

export type MutationPlanCheck = {
  status: MutationPlanCheckStatus;
  evidence: string;
};

export type MutationPlanOperation = {
  tool: MutationToolName;
  path?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  purpose: string;
  evidence_refs: string[];
  authority: string;
  scope: string;
  required_by: string;
};

export type MutationPlanInput = {
  summary?: string | undefined;
  operations: MutationPlanOperation[];
  checks: Record<MutationPlanCheckName, MutationPlanCheck>;
};

export type MutationRequest = {
  path?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
};

export type MutationPlanDecision = {
  accepted: boolean;
  plan_id?: number | undefined;
  outcome_decision_id?: number | undefined;
  reason: string;
  pending_operations?: number | undefined;
  operations?: MutationPlanOperation[] | undefined;
};

export type MutationPlanMutationDecision = {
  allowed: boolean;
  reason: string;
  tool: MutationToolName;
  plan_id?: number | undefined;
  operation_index?: number | undefined;
  pending_operations?: number | undefined;
};

type StoredMutationPlanOperation = MutationPlanOperation & {
  consumed: boolean;
  normalized_path?: string | undefined;
  normalized_from?: string | undefined;
  normalized_to?: string | undefined;
};

type StoredMutationPlan = {
  planId: number;
  outcomeDecisionId: number;
  operations: StoredMutationPlanOperation[];
  checks: Record<MutationPlanCheckName, MutationPlanCheck>;
  summary?: string | undefined;
};

const REQUIRED_CHECKS: MutationPlanCheckName[] = [
  "security",
  "docs_consistency",
  "exactness",
  "scope",
  "capability",
  "record_flags",
];

const MUTATION_TOOLS = new Set<MutationToolName>(["write", "delete", "mkdir", "move"]);

export class MutationPlanGate {
  private plan: StoredMutationPlan | undefined;
  private nextPlanId = 1;

  acceptPlan(input: MutationPlanInput, outcomeGate: OutcomeGate): MutationPlanDecision {
    const outcomeDecisionId = outcomeGate.latestDecisionId;
    if (outcomeGate.latestOutcome !== "OUTCOME_OK" || outcomeDecisionId === undefined) {
      return {
        accepted: false,
        reason: "mutation_plan blocked until an accepted OUTCOME_OK decision exists",
      };
    }
    if (this.plan?.outcomeDecisionId === outcomeDecisionId && this.pendingCount() > 0) {
      return {
        accepted: false,
        outcome_decision_id: outcomeDecisionId,
        plan_id: this.plan.planId,
        reason: "mutation_plan blocked because the active mutation_plan still has unconsumed operations",
        pending_operations: this.pendingCount(),
      };
    }

    const validationError = validatePlanInput(input);
    if (validationError) {
      return {
        accepted: false,
        outcome_decision_id: outcomeDecisionId,
        reason: validationError,
      };
    }

    const blockedCheck = REQUIRED_CHECKS.find((name) => input.checks[name].status === "blocked");
    if (blockedCheck) {
      return {
        accepted: false,
        outcome_decision_id: outcomeDecisionId,
        reason: `mutation_plan blocked: ${blockedCheck} check is blocked; call outcome with a non-OK code instead`,
      };
    }

    const planId = this.nextPlanId;
    this.nextPlanId += 1;
    this.plan = {
      planId,
      outcomeDecisionId,
      operations: input.operations.map((operation) => normalizeOperation(operation)),
      checks: input.checks,
      summary: input.summary,
    };

    return {
      accepted: true,
      plan_id: planId,
      outcome_decision_id: outcomeDecisionId,
      reason: "mutation_plan accepted",
      pending_operations: this.pendingCount(),
      operations: this.publicOperations(),
    };
  }

  mutationDecision(tool: MutationToolName, request: MutationRequest, outcomeGate: OutcomeGate): MutationPlanMutationDecision {
    if (outcomeGate.latestOutcome !== "OUTCOME_OK") {
      return {
        allowed: false,
        tool,
        reason: `${outcomeGate.state} does not permit task mutation`,
      };
    }
    if (!this.plan) {
      return {
        allowed: false,
        tool,
        reason: "mutation blocked until mutation_plan is accepted",
      };
    }
    if (this.plan.outcomeDecisionId !== outcomeGate.latestDecisionId) {
      return {
        allowed: false,
        tool,
        plan_id: this.plan.planId,
        reason: "mutation blocked because mutation_plan is stale after a newer outcome decision",
        pending_operations: this.pendingCount(),
      };
    }

    const matchIndex = this.plan.operations.findIndex((operation) => !operation.consumed && mutationMatches(operation, tool, request));
    if (matchIndex < 0) {
      return {
        allowed: false,
        tool,
        plan_id: this.plan.planId,
        reason: `mutation blocked because ${formatMutation(tool, request)} is not in the accepted mutation_plan`,
        pending_operations: this.pendingCount(),
      };
    }

    return {
      allowed: true,
      tool,
      plan_id: this.plan.planId,
      operation_index: matchIndex,
      reason: "mutation matches accepted mutation_plan",
      pending_operations: this.pendingCount(),
    };
  }

  recordSuccessfulMutation(decision: MutationPlanMutationDecision): MutationPlanMutationDecision {
    if (!decision.allowed || !this.plan || decision.operation_index === undefined) {
      return decision;
    }
    const operation = this.plan.operations[decision.operation_index];
    if (operation) {
      operation.consumed = true;
    }
    return {
      ...decision,
      pending_operations: this.pendingCount(),
    };
  }

  finalAnswerBlockReason(outcomeGate: OutcomeGate): string | undefined {
    if (!this.plan || outcomeGate.latestOutcome !== "OUTCOME_OK") {
      return undefined;
    }
    if (this.plan.outcomeDecisionId !== outcomeGate.latestDecisionId) {
      return undefined;
    }
    const pending = this.pendingCount();
    if (pending === 0) {
      return undefined;
    }
    return `answer OUTCOME_OK is blocked because accepted mutation_plan has ${pending} unconsumed operation(s)`;
  }

  snapshot(): Record<string, unknown> {
    if (!this.plan) {
      return {};
    }
    return {
      plan_id: this.plan.planId,
      outcome_decision_id: this.plan.outcomeDecisionId,
      pending_operations: this.pendingCount(),
      operations: this.publicOperations(),
      checks: this.plan.checks,
      ...(this.plan.summary ? { summary: this.plan.summary } : {}),
    };
  }

  private pendingCount(): number {
    return this.plan?.operations.filter((operation) => !operation.consumed).length ?? 0;
  }

  private publicOperations(): MutationPlanOperation[] {
    return (
      this.plan?.operations.map(({ consumed: _consumed, normalized_path: _path, normalized_from: _from, normalized_to: _to, ...operation }) => ({
        ...operation,
      })) ?? []
    );
  }
}

function validatePlanInput(input: MutationPlanInput): string | undefined {
  if (!Array.isArray(input.operations) || input.operations.length === 0) {
    return "mutation_plan requires at least one planned mutation operation; omit mutation_plan for read-only tasks";
  }
  for (const checkName of REQUIRED_CHECKS) {
    const check = input.checks?.[checkName];
    if (!check) {
      return `mutation_plan missing required ${checkName} check`;
    }
    if (!["clear", "blocked", "not_applicable"].includes(check.status)) {
      return `mutation_plan ${checkName} check has invalid status`;
    }
    if (!nonEmpty(check.evidence)) {
      return `mutation_plan ${checkName} check requires evidence`;
    }
  }
  for (const [index, operation] of input.operations.entries()) {
    const prefix = `mutation_plan operation ${index}`;
    if (!MUTATION_TOOLS.has(operation.tool)) {
      return `${prefix} has invalid tool`;
    }
    if (operation.tool === "move") {
      if (!nonEmpty(operation.from) || !nonEmpty(operation.to)) {
        return `${prefix} for move requires from and to`;
      }
    } else if (!nonEmpty(operation.path)) {
      return `${prefix} for ${operation.tool} requires path`;
    }
    for (const field of ["purpose", "authority", "scope", "required_by"] as const) {
      if (!nonEmpty(operation[field])) {
        return `${prefix} requires ${field}`;
      }
    }
    if (!Array.isArray(operation.evidence_refs) || operation.evidence_refs.length === 0 || operation.evidence_refs.some((ref) => !nonEmpty(ref))) {
      return `${prefix} requires non-empty evidence_refs`;
    }
  }
  return undefined;
}

function normalizeOperation(operation: MutationPlanOperation): StoredMutationPlanOperation {
  return {
    ...operation,
    consumed: false,
    ...(operation.path ? { normalized_path: normalizePath(operation.path) } : {}),
    ...(operation.from ? { normalized_from: normalizePath(operation.from) } : {}),
    ...(operation.to ? { normalized_to: normalizePath(operation.to) } : {}),
  };
}

function mutationMatches(operation: StoredMutationPlanOperation, tool: MutationToolName, request: MutationRequest): boolean {
  if (operation.tool !== tool) {
    return false;
  }
  if (tool === "move") {
    return operation.normalized_from === normalizePath(request.from) && operation.normalized_to === normalizePath(request.to);
  }
  return operation.normalized_path === normalizePath(request.path);
}

function formatMutation(tool: MutationToolName, request: MutationRequest): string {
  if (tool === "move") {
    return `move ${request.from ?? ""} -> ${request.to ?? ""}`;
  }
  return `${tool} ${request.path ?? ""}`;
}

function normalizePath(path: string | undefined): string {
  return (path ?? "").trim().replace(/^\.\/+/, "").replace(/^\/+/, "");
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
