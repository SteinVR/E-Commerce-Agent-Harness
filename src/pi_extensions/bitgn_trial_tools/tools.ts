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
  "tree",
  "list",
  "read",
  "search",
  "find",
  "stat",
  "exec",
  "write",
  "delete",
  "outcome",
  "mutation_plan",
  "answer",
] as const;

export type BitgnToolName = (typeof BITGN_TOOL_NAMES)[number];

export const ECOM_CODEACT_TOOL_NAMES = ["tree", "list", "read", "search", "find", "stat", "exec"] as const;
export const READ_ONLY_BITGN_TOOL_NAMES = ECOM_CODEACT_TOOL_NAMES;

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

function readResult(result: ReadResponse): AgentToolResult<TextDetails> {
  const image = imagePayloadFromRead(result);
  const imageLike = isImageContentType(result.content_type);
  const content: AgentToolResult<TextDetails>["content"] = [
    {
      type: "text",
      text: imageLike ? formatImageRead(result, image) : formatRead(result),
    },
  ];
  if (image) {
    content.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }
  return {
    content,
    details: {
      path: result.path,
      content_type: result.content_type,
      sha256: result.sha256,
      bytes: result.content.length,
      truncated: result.truncated,
      image_attached: image !== undefined,
      ...(image ? { image_format: image.format, image_mime_type: image.mimeType } : {}),
    },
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
      name: "tree",
      label: "ECOM Tree",
      description: "Inspect the ECOM runtime resource tree.",
      promptSnippet: "tree: inspect ECOM runtime resource structure.",
      parameters: Type.Object({
        root: Type.Optional(Type.String({ default: "/" })),
        level: Type.Optional(Type.Integer({ minimum: 0, default: 2 })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "root");
        return audited(ctx, "tree", params, async () => {
          const result = await ctx.proxy.ecom<TreeResponse>("tree", ctx.harnessUrl, params);
          return textResult(formatTree(result), { root: result.root?.name, truncated: result.truncated });
        });
      },
    }),
    defineTool({
      name: "list",
      label: "ECOM List",
      description: "List an ECOM runtime directory or resource collection.",
      promptSnippet: "list: list an ECOM runtime directory/resource collection.",
      parameters: Type.Object({
        path: Type.Optional(Type.String({ default: "/" })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "list", params, async () => {
          const result = await ctx.proxy.ecom<ListResponse>("list", ctx.harnessUrl, params);
          return textResult(formatList(result), { path: result.path, count: result.entries.length });
        });
      },
    }),
    defineTool({
      name: "read",
      label: "ECOM Read",
      description:
        "Read an ECOM runtime file/resource, optionally with numbered lines or a line range. Image resources are attached when read.content is base64.",
      promptSnippet: "read: read an ECOM runtime file/resource; note content_type, sha256, truncated, and attached image blocks.",
      parameters: Type.Object({
        path: Type.String(),
        number: Type.Optional(Type.Boolean({ default: false })),
        start_line: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
        end_line: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "read", params, async () => {
          const result = await ctx.proxy.ecom<ReadResponse>("read", ctx.harnessUrl, params);
          return readResult(result);
        });
      },
    }),
    defineTool({
      name: "search",
      label: "ECOM Search",
      description: "Search ECOM runtime text content by pattern.",
      promptSnippet: "search: search ECOM runtime resources; truncated=true means incomplete evidence.",
      parameters: Type.Object({
        pattern: Type.String(),
        root: Type.Optional(Type.String({ default: "/" })),
        limit: Type.Optional(Type.Integer({ minimum: 1, default: 20 })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "root");
        return audited(ctx, "search", params, async () => {
          const result = await ctx.proxy.ecom<SearchResponse>("search", ctx.harnessUrl, params);
          return textResult(formatSearch(result), { count: result.matches.length, truncated: result.truncated });
        });
      },
    }),
    defineTool({
      name: "find",
      label: "ECOM Find",
      description: "Find ECOM runtime paths by name and kind.",
      promptSnippet: "find: find ECOM runtime paths by name/kind.",
      parameters: Type.Object({
        root: Type.Optional(Type.String({ default: "/" })),
        name: Type.Optional(Type.String({ default: "" })),
        kind: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("file"), Type.Literal("dir")], { default: "all" })),
        limit: Type.Optional(Type.Integer({ minimum: 1, default: 20 })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "root");
        return audited(ctx, "find", params, async () => {
          const result = await ctx.proxy.ecom<FindResponse>("find", ctx.harnessUrl, params);
          return textResult(formatFind(result), { count: result.paths.length, truncated: result.truncated });
        });
      },
    }),
    defineTool({
      name: "stat",
      label: "ECOM Stat",
      description: "Inspect ECOM runtime metadata and writability for an exact path.",
      promptSnippet: "stat: inspect ECOM runtime path metadata, kind, content_type, and writable.",
      parameters: Type.Object({ path: Type.String() }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "stat", params, async () => {
          const result = await ctx.proxy.ecom<StatResponse>("stat", ctx.harnessUrl, params);
          return textResult(formatStat(result), {
            path: result.path,
            kind: result.kind,
            content_type: result.content_type,
            writable: result.writable,
          });
        });
      },
    }),
    defineTool({
      name: "exec",
      label: "ECOM Exec",
      description: "Run an allowed ECOM runtime command. This is not host bash and is outside mutation-plan gating.",
      promptSnippet: "exec: run an official ECOM runtime command by path + args + stdin; not host bash.",
      parameters: Type.Object({
        path: Type.String(),
        args: Type.Optional(Type.Array(Type.String(), { default: [] })),
        stdin: Type.Optional(Type.String({ default: "" })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "exec", params, async () => {
          const result = await ctx.proxy.ecom<ExecResponse>("exec", ctx.harnessUrl, params);
          return textResult(formatExec(result), {
            path: params.path,
            args: normalizeExecArgs(params.args),
            exit_code: result.exit_code,
            stdout: result.stdout,
            stderr: result.stderr,
          });
        });
      },
    }),
    defineTool({
      name: "write",
      label: "ECOM Write",
      description: "Write content to an ECOM runtime path. Existing resources require the matching read sha256.",
      promptSnippet: "write: write an ECOM runtime path using if_match_sha256 from the latest supporting read.",
      parameters: Type.Object({
        path: Type.String(),
        content: Type.String(),
        if_match_sha256: Type.Optional(Type.String({ default: "" })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "write", params, async () => {
          const mutation = mutationRequest("write", params);
          const permission = await requireMutationPermission(ctx, "write", mutation);
          const result = await ctx.proxy.ecom<WriteResponse>("write", ctx.harnessUrl, params);
          await recordSuccessfulMutation(ctx, "write", permission);
          return textResult(`OK write ${result.path}`, {
            path: result.path,
            bytes: params.content.length,
            if_match_sha256: params.if_match_sha256 ?? "",
          });
        });
      },
    }),
    defineTool({
      name: "delete",
      label: "ECOM Delete",
      description: "Delete an exact ECOM runtime path.",
      promptSnippet: "delete: delete an exact ECOM runtime path after outcome and mutation_plan approval.",
      parameters: Type.Object({ path: Type.String() }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "delete", params, async () => {
          const mutation = mutationRequest("delete", params);
          const permission = await requireMutationPermission(ctx, "delete", mutation);
          await ctx.proxy.ecom("delete", ctx.harnessUrl, params);
          await recordSuccessfulMutation(ctx, "delete", permission);
          return textResult("OK delete", { path: params.path });
        });
      },
    }),
    defineTool({
      name: "outcome",
      label: "Task Outcome",
      description:
        "Record the outcome decision before any ECOM task-state mutation. OUTCOME_OK permits mutation planning; mutation_plan is still required before write/delete.",
      promptSnippet: "outcome: record the outcome decision before mutating ECOM task state.",
      promptGuidelines: [
        `Call outcome with exactly one available code: ${ANSWER_OUTCOMES.join(", ")}.`,
        "Call outcome after the outcome skill and before mutation_plan or write/delete.",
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
        "Declare exact ECOM task-state side effects before write/delete. Required after OUTCOME_OK and before mutation.",
      promptSnippet: "mutation_plan: declare exact ECOM write/delete side effects before mutation.",
      promptGuidelines: [
        "Call mutation_plan after outcome OUTCOME_OK and before the first write/delete.",
        "List every planned mutation with exact tool, path, purpose, authority, scope, required_by, evidence_refs, and expected_state_change.",
        "For write, include if_match_sha256 exactly as it will be sent to write.",
        "Use blocked checks only to stop and choose a non-OK outcome; blocked mutation_plan is not permission to mutate.",
      ],
      parameters: Type.Object({
        summary: Type.Optional(Type.String()),
        operations: Type.Array(
          Type.Object({
            tool: Type.Union([Type.Literal("write"), Type.Literal("delete")]),
            path: Type.String(),
            if_match_sha256: Type.Optional(Type.String()),
            purpose: Type.String(),
            evidence_refs: Type.Array(Type.String()),
            authority: Type.String(),
            scope: Type.String(),
            required_by: Type.String(),
            expected_state_change: Type.String(),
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
      promptSnippet: "answer: submit final answer/outcome/refs and finish the ECOM task.",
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
          await ctx.proxy.ecom("answer", ctx.harnessUrl, params);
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
  if (refs.length === 0) {
    throw new Error("answer refs must include at least one ECOM evidence ref");
  }
  const invalid = refs.filter((ref) => isPlanningRef(ref));
  if (invalid.length > 0) {
    throw new Error(`answer refs must be ECOM evidence refs, not planning refs: ${invalid.join(", ")}`);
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

function rejectMutationPlanRefs(plan: MutationPlanInput): void {
  for (const operation of plan.operations ?? []) {
    const invalid = (operation.evidence_refs ?? []).filter((ref) => isPlanningRef(ref));
    if (invalid.length > 0) {
      throw new Error(`mutation_plan evidence_refs must be ECOM evidence refs, not planning refs: ${invalid.join(", ")}`);
    }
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
  return {
    path: typeof params.path === "string" ? params.path : undefined,
    ...(tool === "write" ? { if_match_sha256: typeof params.if_match_sha256 === "string" ? params.if_match_sha256 : "" } : {}),
  };
}

function normalizeExecArgs(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function rejectLocalPaths(params: Record<string, unknown>, ...keys: string[]): void {
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "string" && isLocalWorkspacePath(value)) {
      throw new Error(`ECOM runtime tools cannot access protected paths (${key}). Use ECOM runtime paths only.`);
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

function formatTree(result: TreeResponse): string {
  const lines = [
    `tree root=${result.root?.name ?? "/"} truncated=${String(result.truncated)}`,
    ...(result.root ? formatTreeEntry(result.root, "", true) : ["<empty tree>"]),
  ];
  if (result.truncated) {
    lines.push("WARNING: truncated=true; narrow tree/list/read before relying on this as complete evidence.");
  }
  return lines.join("\n");
}

function formatTreeEntry(entry: TreeEntry, prefix: string, isLast: boolean): string[] {
  const suffix = isDirKind(entry.kind) ? "/" : "";
  const meta = entry.content_type ? ` [${formatKind(entry.kind)} ${entry.content_type}]` : ` [${formatKind(entry.kind)}]`;
  const connector = prefix ? (isLast ? "`-- " : "|-- ") : "";
  const lines = [`${prefix}${connector}${entry.name ?? "/"}${suffix}${meta}`];
  const children = entry.children ?? [];
  const nextPrefix = prefix ? `${prefix}${isLast ? "    " : "|   "}` : "";
  children.forEach((child, index) => {
    lines.push(...formatTreeEntry(child, nextPrefix, index === children.length - 1));
  });
  return lines;
}

function formatList(result: ListResponse): string {
  if (result.entries.length === 0) {
    return `list ${result.path}\n<empty>`;
  }
  return [
    `list ${result.path}`,
    ...result.entries.map((entry) => {
      const suffix = isDirKind(entry.kind) ? "/" : "";
      const path = entry.path || entry.name;
      const meta = entry.content_type ? ` [${formatKind(entry.kind)} ${entry.content_type}]` : ` [${formatKind(entry.kind)}]`;
      return `${path}${suffix}${meta}`;
    }),
  ].join("\n");
}

function formatRead(result: ReadResponse): string {
  return [
    `read ${result.path} content_type=${result.content_type || "<unknown>"} sha256=${result.sha256 || "<none>"} truncated=${String(result.truncated)}`,
    result.truncated ? "WARNING: truncated=true; narrow this read before citing or completing from hidden content." : "",
    result.content,
  ]
    .filter(Boolean)
    .join("\n");
}

function formatImageRead(result: ReadResponse, image: ImagePayload | undefined): string {
  const lines = [
    `read ${result.path} content_type=${result.content_type || "<unknown>"} sha256=${result.sha256 || "<none>"} truncated=${String(result.truncated)}`,
  ];
  if (result.truncated) {
    lines.push("WARNING: truncated=true; image content is incomplete and was not attached.");
  } else if (image) {
    lines.push(`Image attached from ECOM read.content (${image.format}); cite the original ECOM path in refs: ${result.path}`);
  } else {
    lines.push("WARNING: content_type is image/* but read.content is not valid base64 or data URL; image was not attached.");
    lines.push("content preview:");
    lines.push(result.content);
  }
  return lines.join("\n");
}

type ImagePayload = {
  data: string;
  mimeType: string;
  format: "base64" | "data_url";
};

function imagePayloadFromRead(result: ReadResponse): ImagePayload | undefined {
  if (!isImageContentType(result.content_type) || result.truncated) {
    return undefined;
  }
  const declaredMimeType = normalizedContentType(result.content_type);
  const dataUrl = /^data:([^;,]+);base64,(.*)$/is.exec(result.content.trim());
  if (dataUrl) {
    const mimeType = normalizedContentType(dataUrl[1] ?? declaredMimeType);
    const data = compactBase64(dataUrl[2] ?? "");
    return isBase64(data) ? { data, mimeType, format: "data_url" } : undefined;
  }
  const data = compactBase64(result.content);
  return isBase64(data) ? { data, mimeType: declaredMimeType, format: "base64" } : undefined;
}

function isImageContentType(contentType: string): boolean {
  return normalizedContentType(contentType).startsWith("image/");
}

function normalizedContentType(contentType: string): string {
  return contentType.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
}

function compactBase64(value: string): string {
  return value.replace(/\s+/g, "");
}

function isBase64(value: string): boolean {
  if (!value || value.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    return false;
  }
  try {
    Buffer.from(value, "base64");
    return true;
  } catch {
    return false;
  }
}

function formatSearch(result: SearchResponse): string {
  const lines = result.matches.map((match) => `${match.path}:${match.line}:${match.line_text}`);
  if (lines.length === 0) {
    lines.push("<no matches>");
  }
  if (result.truncated) {
    lines.push("WARNING: truncated=true; search results are incomplete. Narrow root/pattern/limit before relying on completeness.");
  }
  return lines.join("\n");
}

function formatFind(result: FindResponse): string {
  const lines = result.paths.length > 0 ? [...result.paths] : ["<no matches>"];
  if (result.truncated) {
    lines.push("WARNING: truncated=true; find results are incomplete. Narrow root/name/kind/limit before relying on completeness.");
  }
  return lines.join("\n");
}

function formatStat(result: StatResponse): string {
  return [
    `stat ${result.path}`,
    `kind=${formatKind(result.kind)}`,
    `content_type=${result.content_type || "<unknown>"}`,
    `writable=${String(result.writable)}`,
  ].join("\n");
}

function formatExec(result: ExecResponse): string {
  return [
    `exec exit_code=${result.exit_code}`,
    "stdout:",
    result.stdout || "<empty>",
    "stderr:",
    result.stderr || "<empty>",
  ].join("\n");
}

function isDirKind(kind: unknown): boolean {
  return kind === 2 || kind === "NODE_KIND_DIR" || kind === "dir";
}

function formatKind(kind: unknown): string {
  if (kind === 1 || kind === "NODE_KIND_FILE" || kind === "file") {
    return "file";
  }
  if (kind === 2 || kind === "NODE_KIND_DIR" || kind === "dir") {
    return "dir";
  }
  return "unspecified";
}

type NodeKindValue = number | string;

type TreeResponse = {
  root?: TreeEntry | undefined;
  truncated: boolean;
};

type TreeEntry = {
  name?: string;
  kind?: NodeKindValue;
  content_type?: string;
  children?: TreeEntry[];
};

type ListResponse = {
  path: string;
  entries: Array<{ name: string; path: string; kind: NodeKindValue; content_type: string }>;
};

type ReadResponse = {
  path: string;
  content_type: string;
  content: string;
  sha256: string;
  truncated: boolean;
};

type SearchResponse = {
  matches: Array<{ path: string; line: number; line_text: string }>;
  truncated: boolean;
};

type FindResponse = {
  paths: string[];
  truncated: boolean;
};

type StatResponse = {
  path: string;
  kind: NodeKindValue;
  content_type: string;
  writable: boolean;
};

type ExecResponse = {
  exit_code: number;
  stdout: string;
  stderr: string;
};

type WriteResponse = {
  path: string;
};
