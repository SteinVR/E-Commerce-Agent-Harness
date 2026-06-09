import { type AnswerOutcome, type MutationToolName, isAnswerOutcome } from "./outcome_gate.js";
import { type MutationPlanCheck, type MutationPlanCheckName, type MutationPlanOperation } from "./mutation_plan_gate.js";

export type CodeActChange = MutationPlanOperation & {
  content?: string | undefined;
};

export type CodeActProposalInput = {
  outcome: AnswerOutcome;
  message: string;
  refs: string[];
  checks: Record<MutationPlanCheckName, MutationPlanCheck>;
  changes: CodeActChange[];
  self_review: {
    completed: boolean;
    evidence: string;
  };
};

export type CodeActProposal = CodeActProposalInput & {
  proposal_id: number;
  base_revision: number;
};

export type CodeActProposalDecision = {
  accepted: boolean;
  reason: string;
  proposal?: CodeActProposal | undefined;
};

export type CodeActCommitDecision = {
  allowed: boolean;
  reason: string;
  proposal?: CodeActProposal | undefined;
  current_revision: number;
};

const MUTATION_TOOLS = new Set<MutationToolName>(["write", "delete"]);
const REQUIRED_CHECKS: MutationPlanCheckName[] = [
  "security",
  "docs_consistency",
  "exactness",
  "scope",
  "capability",
  "record_flags",
];

export class CodeActGate {
  private nextProposalId = 1;
  private workspaceRevision = 0;
  private proposals = new Map<number, StoredCodeActProposal>();

  recordProposal(input: unknown): CodeActProposalDecision {
    const normalized = normalizeProposal(input);
    if (typeof normalized === "string") {
      return { accepted: false, reason: normalized };
    }
    const proposal: StoredCodeActProposal = {
      ...normalized,
      proposal_id: this.nextProposalId,
      base_revision: this.workspaceRevision,
      committed: false,
    };
    this.nextProposalId += 1;
    this.proposals.set(proposal.proposal_id, proposal);
    return { accepted: true, reason: "codeact proposal accepted", proposal };
  }

  commitDecision(proposalId: number): CodeActCommitDecision {
    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      return {
        allowed: false,
        reason: `unknown codeact proposal_id: ${proposalId}`,
        current_revision: this.workspaceRevision,
      };
    }
    if (proposal.committed) {
      return {
        allowed: false,
        reason: `codeact proposal already committed: proposal_id=${proposalId}`,
        proposal,
        current_revision: this.workspaceRevision,
      };
    }
    const latestProposalId = this.nextProposalId - 1;
    if (proposalId !== latestProposalId) {
      return {
        allowed: false,
        reason: `stale codeact proposal: proposal_id=${proposalId} is not the latest proposal_id=${latestProposalId}`,
        proposal,
        current_revision: this.workspaceRevision,
      };
    }
    if (proposal.base_revision !== this.workspaceRevision) {
      return {
        allowed: false,
        reason: `stale codeact proposal: base_revision=${proposal.base_revision} current_revision=${this.workspaceRevision}`,
        proposal,
        current_revision: this.workspaceRevision,
      };
    }
    if (!proposal.self_review.completed || proposal.self_review.evidence.trim().length === 0) {
      return {
        allowed: false,
        reason: "codeact commit blocked: proposal self_review is incomplete",
        proposal,
        current_revision: this.workspaceRevision,
      };
    }
    return {
      allowed: true,
      reason: "codeact proposal is current and commit-ready",
      proposal,
      current_revision: this.workspaceRevision,
    };
  }

  markCommitted(proposalId: number): void {
    const proposal = this.proposals.get(proposalId);
    if (proposal) {
      proposal.committed = true;
    }
  }

  recordMutation(): number {
    this.workspaceRevision += 1;
    return this.workspaceRevision;
  }

  snapshot(): Record<string, unknown> {
    return {
      workspace_revision: this.workspaceRevision,
      proposal_count: this.proposals.size,
      latest_proposal_id: this.nextProposalId - 1 || undefined,
    };
  }
}

type StoredCodeActProposal = CodeActProposal & {
  committed: boolean;
};

function normalizeProposal(value: unknown): CodeActProposalInput | string {
  const proposal = asRecord(value);
  if (!isAnswerOutcome(proposal.outcome)) {
    return "codeact proposal requires a valid outcome";
  }
  if (typeof proposal.message !== "string") {
    return "codeact proposal requires message";
  }
  if (!Array.isArray(proposal.refs) || proposal.refs.some((ref) => typeof ref !== "string" || ref.trim().length === 0)) {
    return "codeact proposal requires non-empty refs";
  }
  const checks = normalizeChecks(proposal.checks);
  if (typeof checks === "string") {
    return checks;
  }
  if (!Array.isArray(proposal.changes)) {
    return "codeact proposal requires changes array";
  }
  const changes: CodeActChange[] = [];
  for (const [index, rawChange] of proposal.changes.entries()) {
    const normalized = normalizeChange(rawChange, index);
    if (typeof normalized === "string") {
      return normalized;
    }
    changes.push(normalized);
  }
  if (proposal.outcome !== "OUTCOME_OK" && changes.length > 0) {
    return "non-OK codeact proposals must not include changes";
  }
  const selfReview = asRecord(proposal.self_review);
  if (typeof selfReview.completed !== "boolean") {
    return "codeact proposal self_review.completed must be boolean";
  }
  if (typeof selfReview.evidence !== "string") {
    return "codeact proposal self_review.evidence must be string";
  }
  return {
    outcome: proposal.outcome,
    message: proposal.message,
    refs: proposal.refs.map((ref) => ref.trim()),
    checks,
    changes,
    self_review: {
      completed: selfReview.completed,
      evidence: selfReview.evidence,
    },
  };
}

function normalizeChecks(value: unknown): Record<MutationPlanCheckName, MutationPlanCheck> | string {
  const record = asRecord(value);
  const checks: Partial<Record<MutationPlanCheckName, MutationPlanCheck>> = {};
  for (const name of REQUIRED_CHECKS) {
    const rawCheck = asRecord(record[name]);
    if (!["clear", "blocked", "not_applicable"].includes(String(rawCheck.status))) {
      return `codeact proposal check ${name} has invalid status`;
    }
    if (typeof rawCheck.evidence !== "string" || rawCheck.evidence.trim().length === 0) {
      return `codeact proposal check ${name} requires evidence`;
    }
    checks[name] = {
      status: rawCheck.status as MutationPlanCheck["status"],
      evidence: rawCheck.evidence,
    };
  }
  return checks as Record<MutationPlanCheckName, MutationPlanCheck>;
}

function normalizeChange(value: unknown, index: number): CodeActChange | string {
  const change = asRecord(value);
  const tool = change.tool;
  if (tool !== "write" && tool !== "delete") {
    return `codeact proposal change ${index} has invalid tool`;
  }
  const operation = normalizeOperationFields(change, tool, index);
  if (typeof operation === "string") {
    return operation;
  }
  const content = change.content;
  if (tool === "write" && typeof content !== "string") {
    return `codeact proposal change ${index} for write requires content`;
  }
  if (tool === "write" && typeof change.if_match_sha256 !== "string") {
    return `codeact proposal change ${index} for write requires if_match_sha256`;
  }
  if (tool !== "write" && content !== undefined) {
    return `codeact proposal change ${index} for ${tool} must not include content`;
  }
  return {
    ...operation,
    ...(tool === "write" ? { content: content as string } : {}),
  };
}

function normalizeOperationFields(
  change: Record<string, unknown>,
  tool: MutationToolName,
  index: number,
): MutationPlanOperation | string {
  const base = {
    tool,
    purpose: stringField(change, "purpose"),
    authority: stringField(change, "authority"),
    scope: stringField(change, "scope"),
    required_by: stringField(change, "required_by"),
    expected_state_change: stringField(change, "expected_state_change"),
    evidence_refs: arrayStringField(change, "evidence_refs"),
  };
  for (const field of ["purpose", "authority", "scope", "required_by", "expected_state_change"] as const) {
    if (base[field].trim().length === 0) {
      return `codeact proposal change ${index} requires ${field}`;
    }
  }
  if (base.evidence_refs.length === 0) {
    return `codeact proposal change ${index} requires evidence_refs`;
  }
  if (!MUTATION_TOOLS.has(tool)) {
    return `codeact proposal change ${index} has invalid mutation tool`;
  }
  const path = stringField(change, "path");
  if (path.trim().length === 0) {
    return `codeact proposal change ${index} for ${tool} requires path`;
  }
  return {
    ...base,
    path,
    ...(tool === "write" ? { if_match_sha256: stringField(change, "if_match_sha256") } : {}),
  };
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

function arrayStringField(record: Record<string, unknown>, key: string): string[] {
  const value = record[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
