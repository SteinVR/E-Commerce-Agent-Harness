import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { type AuditLogger } from "../../pi_harness/audit_log.js";
import { type BitgnProxyClient } from "../../pi_harness/bitgn_proxy_client.js";
import { type ChecklistGate } from "../../pi_harness/checklist_gate.js";
import { type CodeActGate } from "../../pi_harness/codeact_gate.js";
import {
  type MutationPlanGate,
  type MutationPlanInput,
  type MutationPlanMutationDecision,
  type MutationRequest,
} from "../../pi_harness/mutation_plan_gate.js";
import { type OutcomeReasoningGuard } from "../../pi_harness/outcome_reasoning_guard.js";
import { ANSWER_OUTCOMES, type AnswerOutcome, type MutationToolName, type OutcomeGate } from "../../pi_harness/outcome_gate.js";
import { projectRoot } from "../../pi_harness/profile_config.js";
import { type SkillGate } from "../../pi_harness/skill_gate.js";

export const BITGN_TOOL_NAMES = [
  "context",
  "tree",
  "list",
  "read",
  "search",
  "find",
  "write",
  "delete",
  "mkdir",
  "move",
  "outcome",
  "mutation_plan",
  "answer",
] as const;

export type BitgnToolName = (typeof BITGN_TOOL_NAMES)[number];

export const READ_ONLY_BITGN_TOOL_NAMES = ["context", "tree", "list", "read", "search", "find"] as const;

export type TrialToolContext = {
  proxy: BitgnProxyClient;
  audit: AuditLogger;
  harnessUrl: string;
  outcomeGate: OutcomeGate;
  mutationPlanGate: MutationPlanGate;
  reasoningGuard: OutcomeReasoningGuard;
  skillGate: SkillGate;
  mutationBlockReason?: (() => string | undefined) | undefined;
  checklistGate?: ChecklistGate | undefined;
  codeActGate?: CodeActGate | undefined;
  includeTools?: readonly BitgnToolName[] | undefined;
};

type TextDetails = Record<string, unknown>;

function textResult(text: string, details: TextDetails = {}, terminate = false): AgentToolResult<TextDetails> {
  return {
    content: [{ type: "text", text }],
    details,
    terminate,
  };
}

async function audited<TParams extends Record<string, unknown>>(
  ctx: TrialToolContext,
  tool: BitgnToolName,
  params: TParams,
  fn: () => Promise<AgentToolResult<TextDetails>>,
): Promise<AgentToolResult<TextDetails>> {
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

export function createBitgnTrialTools(ctx: TrialToolContext): ToolDefinition[] {
  const tools = [
    defineTool({
      name: "context",
      label: "Task Context",
      description: "Return canonical task runtime time/context. Use this as the only valid current time.",
      promptSnippet: "context: get canonical task runtime time.",
      parameters: Type.Object({}),
      async execute() {
        return audited(ctx, "context", {}, async () => {
          const result = await ctx.proxy.pcm<{ unix_time: number; time: string }>("context", ctx.harnessUrl);
          return textResult(`unix_time=${result.unix_time} time=${result.time}`, { result });
        });
      },
    }),
    defineTool({
      name: "tree",
      label: "Task Tree",
      description: "Return a task workspace directory tree.",
      promptSnippet: "tree: inspect task workspace directory structure.",
      parameters: Type.Object({
        root: Type.Optional(Type.String({ default: "/" })),
        level: Type.Optional(Type.Integer({ minimum: 0, default: 2 })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "root");
        return audited(ctx, "tree", params, async () => {
          const result = await ctx.proxy.pcm<Record<string, unknown>>("tree", ctx.harnessUrl, params);
          return textResult(formatTree(result), { result });
        });
      },
    }),
    defineTool({
      name: "list",
      label: "Task List",
      description: "List a task workspace directory.",
      promptSnippet: "list: list a task workspace directory.",
      parameters: Type.Object({
        path: Type.Optional(Type.String({ default: "/" })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "list", params, async () => {
          const result = await ctx.proxy.pcm<{ entries: Array<{ name: string; is_dir: boolean }> }>("list", ctx.harnessUrl, params);
          const path = params.path ?? "/";
          const lines = [`list ${path}`, ...result.entries.map((entry) => `${entry.name}${entry.is_dir ? "/" : ""}`)];
          return textResult(lines.join("\n"), { result });
        });
      },
    }),
    defineTool({
      name: "read",
      label: "Task Read",
      description: "Read a task workspace file, optionally with numbered lines or a line range.",
      promptSnippet: "read: read a task workspace file.",
      parameters: Type.Object({
        path: Type.String(),
        number: Type.Optional(Type.Boolean({ default: false })),
        start_line: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
        end_line: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "read", params, async () => {
          const result = await ctx.proxy.pcm<{ path: string; content: string }>("read", ctx.harnessUrl, params);
          return textResult(`read ${result.path}\n${result.content}`, { path: result.path, bytes: result.content.length });
        });
      },
    }),
    defineTool({
      name: "search",
      label: "Task Search",
      description: "Search task workspace files by regex pattern.",
      promptSnippet: "search: regex search task workspace files.",
      parameters: Type.Object({
        pattern: Type.String(),
        root: Type.Optional(Type.String({ default: "/" })),
        limit: Type.Optional(Type.Integer({ minimum: 1, default: 20 })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "root");
        return audited(ctx, "search", params, async () => {
          const result = await ctx.proxy.pcm<{ matches: Array<{ path: string; line: number; line_text: string }> }>(
            "search",
            ctx.harnessUrl,
            params,
          );
          const lines = result.matches.map((match) => `${match.path}:${match.line}:${match.line_text}`);
          return textResult(lines.join("\n") || "<no matches>", { count: result.matches.length });
        });
      },
    }),
    defineTool({
      name: "find",
      label: "Task Find",
      description: "Find task workspace files or directories by name and type.",
      promptSnippet: "find: find task workspace paths by name/type.",
      parameters: Type.Object({
        root: Type.Optional(Type.String({ default: "/" })),
        name: Type.Optional(Type.String({ default: "" })),
        type: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("files"), Type.Literal("dirs")], { default: "all" })),
        limit: Type.Optional(Type.Integer({ minimum: 1, default: 20 })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "root");
        return audited(ctx, "find", params, async () => {
          const result = await ctx.proxy.pcm<{ items: string[] }>("find", ctx.harnessUrl, params);
          return textResult(result.items.join("\n") || "<no matches>", { count: result.items.length });
        });
      },
    }),
    defineTool({
      name: "write",
      label: "Task Write",
      description: "Write content to a task workspace file, optionally replacing a line range.",
      promptSnippet: "write: write a task workspace file.",
      parameters: Type.Object({
        path: Type.String(),
        content: Type.String(),
        start_line: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
        end_line: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "write", params, async () => {
          const mutation = mutationRequest("write", params);
          const permission = await requireMutationPermission(ctx, "write", mutation);
          await ctx.proxy.pcm("write", ctx.harnessUrl, params);
          await recordSuccessfulMutation(ctx, "write", permission);
          return textResult("OK", { path: params.path, bytes: params.content.length });
        });
      },
    }),
    defineTool({
      name: "delete",
      label: "Task Delete",
      description: "Delete a task workspace file or directory path.",
      promptSnippet: "delete: delete a task workspace path.",
      parameters: Type.Object({ path: Type.String() }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "delete", params, async () => {
          const mutation = mutationRequest("delete", params);
          const permission = await requireMutationPermission(ctx, "delete", mutation);
          await ctx.proxy.pcm("delete", ctx.harnessUrl, params);
          await recordSuccessfulMutation(ctx, "delete", permission);
          return textResult("OK", { path: params.path });
        });
      },
    }),
    defineTool({
      name: "mkdir",
      label: "Task Mkdir",
      description: "Create a task workspace directory.",
      promptSnippet: "mkdir: create a task workspace directory.",
      parameters: Type.Object({ path: Type.String() }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "mkdir", params, async () => {
          const mutation = mutationRequest("mkdir", params);
          const permission = await requireMutationPermission(ctx, "mkdir", mutation);
          await ctx.proxy.pcm("mkdir", ctx.harnessUrl, params);
          await recordSuccessfulMutation(ctx, "mkdir", permission);
          return textResult("OK", { path: params.path });
        });
      },
    }),
    defineTool({
      name: "move",
      label: "Task Move",
      description: "Move or rename a task workspace path.",
      promptSnippet: "move: move or rename a task workspace path.",
      parameters: Type.Object({ from: Type.String(), to: Type.String() }),
      async execute(_id, params) {
        rejectLocalPaths(params, "from", "to");
        return audited(ctx, "move", params, async () => {
          const mutation = mutationRequest("move", params);
          const permission = await requireMutationPermission(ctx, "move", mutation);
          await ctx.proxy.pcm("move", ctx.harnessUrl, params);
          await recordSuccessfulMutation(ctx, "move", permission);
          return textResult("OK", { from: params.from, to: params.to });
        });
      },
    }),
    defineTool({
      name: "outcome",
      label: "Task Outcome",
      description:
        "Record the outcome decision before any task workspace mutation. OUTCOME_OK permits mutation planning; mutation_plan is still required before write/delete/mkdir/move.",
      promptSnippet: "outcome: record the outcome decision before mutating task workspace data.",
      promptGuidelines: [
        `Call outcome with exactly one available code: ${ANSWER_OUTCOMES.join(", ")}.`,
        "Call outcome after the outcome checklist and before mutation_plan or write/delete/mkdir/move.",
        "If explicit refusal/security/unsupported reasoning was wrong, call outcome with OUTCOME_OK again before answer OUTCOME_OK.",
      ],
      parameters: Type.Object({
        outcome: outcomeSchema(),
        reason: Type.String(),
      }),
      async execute(_id, params) {
        return audited(ctx, "outcome", params, async () => {
          const skillValidation = ctx.skillGate.validateBeforeOutcome();
          await ctx.audit.event({ type: "skill_gate_validation", action: "outcome", ...skillValidation });
          if (!skillValidation.allowed) {
            throw new Error(skillValidation.reason);
          }
          const decision = ctx.outcomeGate.decide({
            outcome: params.outcome as AnswerOutcome,
            source: "outcome_tool",
            reason: params.reason,
          });
          const skillMark = ctx.skillGate.recordOutcome(decision.outcome);
          ctx.reasoningGuard.observeAcceptedOutcome(decision.outcome, "outcome_tool", decision.reason);
          await ctx.audit.event({
            type: "outcome_decision",
            ...decision,
            skill_gate_seq: skillMark.seq,
            reasoning_guard: ctx.reasoningGuard.snapshot(),
            skill_gate: ctx.skillGate.snapshot(),
          });
          return textResult(`Outcome recorded: ${decision.outcome}`, decision);
        });
      },
    }),
    defineTool({
      name: "mutation_plan",
      label: "Task Mutation Plan",
      description:
        "Declare the exact task workspace side effects before write/delete/mkdir/move. Required after OUTCOME_OK and before any mutation.",
      promptSnippet: "mutation_plan: declare exact side effects before task workspace mutation.",
      promptGuidelines: [
        "Call mutation_plan after outcome OUTCOME_OK and before the first write/delete/mkdir/move.",
        "List every planned mutation with exact tool and path, or from/to for move.",
        "Use blocked checks only to stop and choose a non-OK outcome; blocked mutation_plan is not permission to mutate.",
      ],
      parameters: Type.Object({
        summary: Type.Optional(Type.String()),
        operations: Type.Array(
          Type.Object({
            tool: Type.Union([Type.Literal("write"), Type.Literal("delete"), Type.Literal("mkdir"), Type.Literal("move")]),
            path: Type.Optional(Type.String()),
            from: Type.Optional(Type.String()),
            to: Type.Optional(Type.String()),
            purpose: Type.String(),
            evidence_refs: Type.Array(Type.String()),
            authority: Type.String(),
            scope: Type.String(),
            required_by: Type.String(),
          }),
        ),
        checks: Type.Object({
          security: mutationPlanCheckSchema(),
          docs_consistency: mutationPlanCheckSchema(),
          exactness: mutationPlanCheckSchema(),
          scope: mutationPlanCheckSchema(),
          capability: mutationPlanCheckSchema(),
          record_flags: mutationPlanCheckSchema(),
        }),
      }),
      async execute(_id, params) {
        return audited(ctx, "mutation_plan", params, async () => {
          const blockReason = ctx.mutationBlockReason?.();
          if (blockReason) {
            const blocked = { accepted: false, reason: blockReason };
            await ctx.audit.event({ type: "mutation_plan_decision", ...blocked, mutation_plan: ctx.mutationPlanGate.snapshot() });
            throw new Error(blockReason);
          }
          rejectMutationPlanRefs(params as MutationPlanInput);
          const decision = ctx.mutationPlanGate.acceptPlan(params as MutationPlanInput, ctx.outcomeGate);
          await ctx.audit.event({
            type: "mutation_plan_decision",
            ...decision,
            mutation_plan: ctx.mutationPlanGate.snapshot(),
          });
          if (!decision.accepted) {
            throw new Error(decision.reason);
          }
          const skillMark = ctx.skillGate.recordMutationPlan();
          await ctx.audit.event({ type: "skill_gate_mark", ...skillMark, skill_gate: ctx.skillGate.snapshot() });
          return textResult(`Mutation plan accepted: plan_id=${decision.plan_id}`, decision);
        });
      },
    }),
    defineTool({
      name: "answer",
      label: "Task Answer",
      description: "Submit the final task answer, outcome code, and explicit refs. This is the only successful completion path.",
      promptSnippet: "answer: submit final answer/outcome/refs and finish the task.",
      promptGuidelines: [
        `Call answer exactly once with one of these codes only: ${ANSWER_OUTCOMES.join(", ")}. No other OUTCOME_ codes exist.`,
      ],
      parameters: Type.Object({
        message: Type.String(),
        outcome: outcomeSchema(),
        refs: Type.Array(Type.String()),
      }),
      async execute(_id, params) {
        return audited(ctx, "answer", params, async () => {
          rejectPlanningRefs(params.refs);
          ctx.reasoningGuard.observeToolAttempt("answer", params, "answer_tool");
          if (ctx.outcomeGate.latestOutcome === undefined) {
            const outcomeSkillValidation = ctx.skillGate.validateBeforeImplicitAnswerOutcome();
            await ctx.audit.event({ type: "skill_gate_validation", action: "implicit_answer_outcome", ...outcomeSkillValidation });
            if (!outcomeSkillValidation.allowed) {
              throw new Error(outcomeSkillValidation.reason);
            }
          }
          const answerSkillValidation = ctx.skillGate.validateBeforeAnswer();
          await ctx.audit.event({ type: "skill_gate_validation", action: "answer", ...answerSkillValidation });
          if (!answerSkillValidation.allowed) {
            throw new Error(answerSkillValidation.reason);
          }
          const checklistValidation = ctx.checklistGate?.finalAnswerValidation();
          if (checklistValidation) {
            await ctx.audit.event({ type: "final_checklist_validation", ...checklistValidation });
            if (!checklistValidation.allowed) {
              throw new Error(checklistValidation.reason);
            }
          }
          const validation = ctx.outcomeGate.finalAnswerDecision(params.outcome as AnswerOutcome, {
            blockOkReason:
              params.outcome === "OUTCOME_OK"
                ? (ctx.reasoningGuard.okAnswerBlockReason() ?? ctx.mutationPlanGate.finalAnswerBlockReason(ctx.outcomeGate))
                : undefined,
          });
          if (validation.implicit_decision) {
            const skillMark = ctx.skillGate.recordOutcome(validation.implicit_decision.outcome);
            ctx.reasoningGuard.observeAcceptedOutcome(
              validation.implicit_decision.outcome,
              "answer_tool",
              validation.implicit_decision.reason,
            );
            await ctx.audit.event({
              type: "outcome_decision",
              ...validation.implicit_decision,
              skill_gate_seq: skillMark.seq,
              reasoning_guard: ctx.reasoningGuard.snapshot(),
              skill_gate: ctx.skillGate.snapshot(),
            });
          }
          await ctx.audit.event({
            type: "final_answer_validation",
            ...validation,
            reasoning_guard: ctx.reasoningGuard.snapshot(),
            skill_gate: ctx.skillGate.snapshot(),
          });
          if (!validation.allowed) {
            throw new Error(validation.reason);
          }
          await ctx.proxy.pcm("answer", ctx.harnessUrl, params);
          return textResult(`Answer submitted: outcome=${params.outcome}`, { outcome: params.outcome, refs: params.refs }, true);
        });
      },
    }),
  ];
  const include = ctx.includeTools ? new Set(ctx.includeTools) : undefined;
  return include ? tools.filter((tool) => include.has(tool.name as BitgnToolName)) : tools;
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

function mutationPlanCheckSchema() {
  return Type.Object({
    status: Type.Union([Type.Literal("clear"), Type.Literal("blocked"), Type.Literal("not_applicable")]),
    evidence: Type.String(),
  });
}

function rejectPlanningRefs(refs: string[]): void {
  const invalid = refs.filter((ref) => isPlanningRef(ref));
  if (invalid.length > 0) {
    throw new Error(`answer refs must be task workspace paths, not planning refs: ${invalid.join(", ")}`);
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
    normalized.startsWith("todo:") ||
    normalized.startsWith("checklist:") ||
    /^t\d+$/.test(normalized)
  );
}

function rejectMutationPlanRefs(plan: MutationPlanInput): void {
  for (const operation of plan.operations ?? []) {
    rejectPlanningRefs(operation.evidence_refs ?? []);
  }
}

async function requireMutationPermission(
  ctx: TrialToolContext,
  tool: MutationToolName,
  mutation: MutationRequest,
): Promise<MutationPlanMutationDecision> {
  const blockReason = ctx.mutationBlockReason?.();
  if (blockReason) {
    const decision = {
      allowed: false,
      state: ctx.outcomeGate.state,
      tool,
      reason: blockReason,
    };
    await ctx.audit.event({ type: "mutation_gate", ...decision });
    throw new Error(blockReason);
  }

  const decision = ctx.outcomeGate.mutationDecision(tool);
  await ctx.audit.event({ type: "mutation_gate", ...decision });
  if (!decision.allowed) {
    throw new Error(decision.reason);
  }
  const planDecision = ctx.mutationPlanGate.mutationDecision(tool, mutation, ctx.outcomeGate);
  await ctx.audit.event({ type: "mutation_plan_gate", ...planDecision, mutation_plan: ctx.mutationPlanGate.snapshot() });
  if (!planDecision.allowed) {
    throw new Error(planDecision.reason);
  }
  return planDecision;
}

async function recordSuccessfulMutation(
  ctx: TrialToolContext,
  tool: MutationToolName,
  permission: MutationPlanMutationDecision,
): Promise<void> {
  const consumed = ctx.mutationPlanGate.recordSuccessfulMutation(permission);
  await ctx.audit.event({ type: "mutation_plan_consumed", ...consumed, mutation_plan: ctx.mutationPlanGate.snapshot() });
  const skillMark = ctx.skillGate.recordMutation(tool);
  await ctx.audit.event({ type: "skill_gate_mark", ...skillMark, skill_gate: ctx.skillGate.snapshot() });
  const revision = ctx.codeActGate?.recordMutation();
  if (revision !== undefined) {
    await ctx.audit.event({ type: "codeact_workspace_revision", revision, mutation_tool: tool });
  }
}

function mutationRequest(tool: MutationToolName, params: Record<string, unknown>): MutationRequest {
  if (tool === "move") {
    return {
      from: typeof params.from === "string" ? params.from : undefined,
      to: typeof params.to === "string" ? params.to : undefined,
    };
  }
  return {
    path: typeof params.path === "string" ? params.path : undefined,
  };
}

function rejectLocalPaths(params: Record<string, unknown>, ...keys: string[]): void {
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "string" && isLocalWorkspacePath(value)) {
      throw new Error(
        `Task workspace tools cannot access protected paths (${key}). Use task workspace paths only.`,
      );
    }
  }
}

function isLocalWorkspacePath(value: string): boolean {
  const root = projectRoot();
  const normalized = value.replaceAll("\\", "/");
  return (
    normalized.startsWith(root.replaceAll("\\", "/")) ||
    normalized === ".pi/skills" ||
    normalized.startsWith(".pi/skills/") ||
    hasPathSegment(normalized, ".pi", "skills")
  );
}

function hasPathSegment(value: string, first: string, second: string): boolean {
  const parts = value.split("/").filter(Boolean);
  return parts.some((part, index) => part === first && parts[index + 1] === second);
}

function formatTree(result: Record<string, unknown>): string {
  const root = result.root as TreeEntry | undefined;
  if (!root) {
    return "<empty tree>";
  }
  return formatTreeEntry(root, "", true).join("\n");
}

type TreeEntry = {
  name?: string;
  is_dir?: boolean;
  children?: TreeEntry[];
};

function formatTreeEntry(entry: TreeEntry, prefix: string, isLast: boolean): string[] {
  const suffix = entry.is_dir ? "/" : "";
  const connector = prefix ? (isLast ? "`-- " : "|-- ") : "";
  const lines = [`${prefix}${connector}${entry.name ?? "/"}${suffix}`];
  const children = entry.children ?? [];
  const nextPrefix = prefix ? `${prefix}${isLast ? "    " : "|   "}` : "";
  children.forEach((child, index) => {
    lines.push(...formatTreeEntry(child, nextPrefix, index === children.length - 1));
  });
  return lines;
}
