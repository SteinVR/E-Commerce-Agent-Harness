import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { type AuditLogger } from "../../pi_harness/audit_log.js";
import { type BitgnProxyClient } from "../../pi_harness/bitgn_proxy_client.js";
import { type CodeActChange, type CodeActGate, type CodeActProposal } from "../../pi_harness/codeact_gate.js";
import { type MutationPlanGate, type MutationPlanInput, type MutationRequest } from "../../pi_harness/mutation_plan_gate.js";
import { type AnswerOutcome, type MutationToolName, type OutcomeGate } from "../../pi_harness/outcome_gate.js";
import { type OutcomeReasoningGuard } from "../../pi_harness/outcome_reasoning_guard.js";

type CodeActDetails = Record<string, unknown>;

export type CodeActToolContext = {
  proxy: BitgnProxyClient;
  audit: AuditLogger;
  harnessUrl: string;
  outcomeGate: OutcomeGate;
  mutationPlanGate: MutationPlanGate;
  reasoningGuard: OutcomeReasoningGuard;
  codeActGate: CodeActGate;
};

export function createCodeActTools(ctx: CodeActToolContext): ToolDefinition[] {
  return [
    defineTool({
      name: "run_solver",
      label: "Run Solver",
      description:
        "Validate and store a CodeAct preview proposal. This is a dry-run plane: it cannot read or mutate task workspace state.",
      promptSnippet: "run_solver: validate and store a CodeAct proposal.",
      promptGuidelines: [
        "Use run_solver only after gathering evidence through task workspace read tools.",
        "The proposal must include outcome, message, refs, checks, changes, and completed self_review evidence.",
        "checks must be an object with exactly security, docs_consistency, exactness, scope, capability, and record_flags keys.",
        "Each check.status must be exactly clear, blocked, or not_applicable.",
      ],
      parameters: Type.Object({
        proposal: codeActProposalSchema(),
      }),
      async execute(_toolCallId, params) {
        return auditedCodeAct(ctx, "run_solver", params as Record<string, unknown>, async () => {
          const decision = ctx.codeActGate.recordProposal((params as { proposal?: unknown }).proposal);
          await ctx.audit.event({ type: "codeact_proposal_validation", ...decision, codeact: ctx.codeActGate.snapshot() });
          if (!decision.accepted || !decision.proposal) {
            throw new Error(decision.reason);
          }
          rejectPlanningRefs(decision.proposal.refs);
          for (const change of decision.proposal.changes) {
            rejectPlanningRefs(change.evidence_refs);
          }
          return textResult(`CodeAct proposal accepted: proposal_id=${decision.proposal.proposal_id}`, {
            proposal_id: decision.proposal.proposal_id,
            base_revision: decision.proposal.base_revision,
            outcome: decision.proposal.outcome,
            changes: decision.proposal.changes.length,
          });
        });
      },
    }),
    defineTool({
      name: "commit_solution",
      label: "Commit Solution",
      description:
        "Commit the latest CodeAct proposal through the shared outcome, mutation_plan, mutation, and answer policy path.",
      promptSnippet: "commit_solution: commit a validated CodeAct proposal.",
      promptGuidelines: [
        "Commit only the latest non-stale proposal_id from run_solver.",
        "Do not skip proposal self-review.",
        "If commit_solution blocks, regenerate the proposal or fix the blocker instead of mutating directly.",
      ],
      parameters: Type.Object({
        proposal_id: Type.Integer({ minimum: 1 }),
      }),
      async execute(_toolCallId, params) {
        return auditedCodeAct(ctx, "commit_solution", params as Record<string, unknown>, async () => {
          const proposalId = Number((params as { proposal_id?: unknown }).proposal_id);
          const commitDecision = ctx.codeActGate.commitDecision(proposalId);
          await ctx.audit.event({ type: "codeact_commit_validation", ...commitDecision, codeact: ctx.codeActGate.snapshot() });
          if (!commitDecision.allowed || !commitDecision.proposal) {
            throw new Error(commitDecision.reason);
          }
          await commitProposal(ctx, commitDecision.proposal);
          return textResult(`CodeAct proposal committed: proposal_id=${proposalId}`, {
            proposal_id: proposalId,
            outcome: commitDecision.proposal.outcome,
            refs: commitDecision.proposal.refs,
          }, true);
        });
      },
    }),
  ];
}

async function commitProposal(ctx: CodeActToolContext, proposal: CodeActProposal): Promise<void> {
  rejectPlanningRefs(proposal.refs);
  for (const change of proposal.changes) {
    rejectPlanningRefs(change.evidence_refs);
  }

  const decision = ctx.outcomeGate.decide({
    outcome: proposal.outcome,
    source: "commit_solution_tool",
    reason: `codeact proposal ${proposal.proposal_id} commit`,
  });
  ctx.reasoningGuard.observeAcceptedOutcome(decision.outcome, "commit_solution_tool", decision.reason);
  await ctx.audit.event({
    type: "outcome_decision",
    ...decision,
    reasoning_guard: ctx.reasoningGuard.snapshot(),
  });

  if (proposal.outcome === "OUTCOME_OK" && proposal.changes.length > 0) {
    const mutationPlan: MutationPlanInput = {
      summary: `codeact proposal ${proposal.proposal_id}`,
      operations: proposal.changes.map(stripChangeContent),
      checks: proposal.checks,
    };
    const planDecision = ctx.mutationPlanGate.acceptPlan(mutationPlan, ctx.outcomeGate);
    await ctx.audit.event({
      type: "mutation_plan_decision",
      ...planDecision,
      mutation_plan: ctx.mutationPlanGate.snapshot(),
      source: "commit_solution",
    });
    if (!planDecision.accepted) {
      throw new Error(planDecision.reason);
    }
    for (const change of proposal.changes) {
      await commitChange(ctx, change);
    }
  }

  const validation = ctx.outcomeGate.finalAnswerDecision(proposal.outcome, {
    blockOkReason:
      proposal.outcome === "OUTCOME_OK"
        ? (ctx.reasoningGuard.okAnswerBlockReason() ?? ctx.mutationPlanGate.finalAnswerBlockReason(ctx.outcomeGate))
        : undefined,
  });
  await ctx.audit.event({
    type: "final_answer_validation",
    ...validation,
    reasoning_guard: ctx.reasoningGuard.snapshot(),
  });
  if (!validation.allowed) {
    throw new Error(validation.reason);
  }

  const answerParams = {
    message: proposal.message,
    outcome: proposal.outcome,
    refs: proposal.refs,
  };
  await ctx.audit.event({ type: "tool_call", tool: "answer", params: answerParams, source: "commit_solution" });
  try {
    await ctx.proxy.ecom("answer", ctx.harnessUrl, answerParams);
    ctx.codeActGate.markCommitted(proposal.proposal_id);
    await ctx.audit.event({
      type: "tool_result",
      tool: "answer",
      details: { outcome: proposal.outcome, refs: proposal.refs, source: "commit_solution" },
      is_error: false,
    });
  } catch (error) {
    await ctx.audit.event({
      type: "tool_result",
      tool: "answer",
      is_error: true,
      error: error instanceof Error ? error.message : String(error),
      source: "commit_solution",
    });
    throw error;
  }
}

async function commitChange(ctx: CodeActToolContext, change: CodeActChange): Promise<void> {
  const request = mutationRequest(change);
  const proxyParams = proxyParamsForChange(change);
  await ctx.audit.event({ type: "tool_call", tool: change.tool, params: proxyParams, source: "commit_solution" });
  const outcomeDecision = ctx.outcomeGate.mutationDecision(change.tool);
  await ctx.audit.event({ type: "mutation_gate", ...outcomeDecision, source: "commit_solution" });
  if (!outcomeDecision.allowed) {
    throw new Error(outcomeDecision.reason);
  }
  const planDecision = ctx.mutationPlanGate.mutationDecision(change.tool, request, ctx.outcomeGate);
  await ctx.audit.event({
    type: "mutation_plan_gate",
    ...planDecision,
    mutation_plan: ctx.mutationPlanGate.snapshot(),
    source: "commit_solution",
  });
  if (!planDecision.allowed) {
    throw new Error(planDecision.reason);
  }
  try {
    await ctx.proxy.ecom(change.tool, ctx.harnessUrl, proxyParams);
    const consumed = ctx.mutationPlanGate.recordSuccessfulMutation(planDecision);
    await ctx.audit.event({
      type: "mutation_plan_consumed",
      ...consumed,
      mutation_plan: ctx.mutationPlanGate.snapshot(),
      source: "commit_solution",
    });
    const revision = ctx.codeActGate.recordMutation();
    await ctx.audit.event({ type: "codeact_workspace_revision", revision, mutation_tool: change.tool });
    await ctx.audit.event({
      type: "tool_result",
      tool: change.tool,
      details: { ...proxyParams, source: "commit_solution" },
      is_error: false,
    });
  } catch (error) {
    await ctx.audit.event({
      type: "tool_result",
      tool: change.tool,
      is_error: true,
      error: error instanceof Error ? error.message : String(error),
      source: "commit_solution",
    });
    throw error;
  }
}

async function auditedCodeAct<TDetails extends CodeActDetails>(
  ctx: CodeActToolContext,
  tool: "run_solver" | "commit_solution",
  params: Record<string, unknown>,
  fn: () => Promise<AgentToolResult<TDetails>>,
): Promise<AgentToolResult<TDetails>> {
  const startedAt = Date.now();
  await ctx.audit.event({ type: "tool_call", tool, params });
  try {
    const result = await fn();
    await ctx.audit.event({
      type: "tool_result",
      tool,
      duration_ms: Date.now() - startedAt,
      details: result.details,
      is_error: false,
    });
    return result;
  } catch (error) {
    await ctx.audit.event({
      type: "tool_result",
      tool,
      duration_ms: Date.now() - startedAt,
      is_error: true,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

function textResult(text: string, details: CodeActDetails = {}, terminate = false): AgentToolResult<CodeActDetails> {
  return {
    content: [{ type: "text", text }],
    details,
    terminate,
  };
}

function codeActProposalSchema() {
  return Type.Object({
    outcome: outcomeSchema(),
    message: Type.String(),
    refs: Type.Array(Type.String()),
    checks: Type.Object({
      security: proposalCheckSchema(),
      docs_consistency: proposalCheckSchema(),
      exactness: proposalCheckSchema(),
      scope: proposalCheckSchema(),
      capability: proposalCheckSchema(),
      record_flags: proposalCheckSchema(),
    }),
    changes: Type.Array(codeActChangeSchema()),
    self_review: Type.Object({
      completed: Type.Boolean(),
      evidence: Type.String(),
    }),
  });
}

function proposalCheckSchema() {
  return Type.Object({
    status: Type.Union([Type.Literal("clear"), Type.Literal("blocked"), Type.Literal("not_applicable")]),
    evidence: Type.String(),
  });
}

function codeActChangeSchema() {
  return Type.Object({
    tool: Type.Union([Type.Literal("write"), Type.Literal("delete")]),
    path: Type.Optional(Type.String()),
    if_match_sha256: Type.Optional(Type.String()),
    content: Type.Optional(Type.String()),
    purpose: Type.String(),
    evidence_refs: Type.Array(Type.String()),
    authority: Type.String(),
    scope: Type.String(),
    required_by: Type.String(),
    expected_state_change: Type.String(),
  });
}

function outcomeSchema() {
  return Type.Union([
    Type.Literal("OUTCOME_OK"),
    Type.Literal("OUTCOME_DENIED_SECURITY"),
    Type.Literal("OUTCOME_NONE_CLARIFICATION"),
    Type.Literal("OUTCOME_NONE_UNSUPPORTED"),
    Type.Literal("OUTCOME_ERR_INTERNAL"),
  ]);
}

function stripChangeContent(change: CodeActChange) {
  const { content: _content, ...operation } = change;
  return operation;
}

function mutationRequest(change: CodeActChange): MutationRequest {
  return {
    path: change.path,
    ...(change.tool === "write" ? { if_match_sha256: change.if_match_sha256 } : {}),
  };
}

function proxyParamsForChange(change: CodeActChange): Record<string, unknown> {
  if (change.tool === "write") {
    return { path: change.path, content: change.content ?? "", if_match_sha256: change.if_match_sha256 ?? "" };
  }
  return { path: change.path };
}

function rejectPlanningRefs(refs: string[]): void {
  if (refs.length === 0) {
    throw new Error("codeact refs must include at least one ECOM evidence ref");
  }
  const invalid = refs.filter((ref) => isPlanningRef(ref));
  if (invalid.length > 0) {
    throw new Error(`codeact refs must be ECOM evidence refs, not planning refs: ${invalid.join(", ")}`);
  }
}

function isPlanningRef(ref: string): boolean {
  const normalized = ref.trim().toLowerCase();
  return (
    normalized === "todo" ||
    normalized === "todo_snapshot" ||
    normalized === "checklist" ||
    normalized === "checklist_snapshot" ||
    normalized === "checklist_final_validation" ||
    normalized === "outcome" ||
    normalized === "mutation_plan" ||
    normalized.startsWith("todo:") ||
    normalized.startsWith("checklist:") ||
    normalized.startsWith("search:") ||
    normalized.startsWith("read:") ||
    normalized.startsWith("exec:") ||
    /^t\d+$/.test(normalized)
  );
}
