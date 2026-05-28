import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import {
  ChecklistGate,
  type ChecklistAction,
  type ChecklistId,
  type ChecklistOverview,
  type ChecklistSnapshot,
  type ChecklistVerdict,
  formatChecklistSnapshot,
} from "../../pi_harness/checklist_gate.js";
import { type AuditLogger } from "../../pi_harness/audit_log.js";

const CHECKLIST_ACTIONS = ["list", "status", "complete"] as const;
const CHECKLIST_VERDICTS = ["PASS", "FAIL"] as const;
const ALLOWED_TOP_LEVEL_KEYS = new Set(["action", "id", "note", "verdict"]);

type ChecklistToolParams = {
  action: ChecklistAction;
  id?: ChecklistId;
  note?: string;
  verdict?: ChecklistVerdict;
};

type ChecklistToolDetails = Record<string, unknown>;

const checklistParametersSchema = Type.Object({
  action: Type.Union([
    Type.Literal("list"),
    Type.Literal("status"),
    Type.Literal("complete"),
  ]),
  id: Type.Optional(Type.String()),
  note: Type.Optional(Type.String()),
  verdict: Type.Optional(Type.Union([Type.Literal("PASS"), Type.Literal("FAIL")])),
});

export function createChecklistTool(audit: AuditLogger, gate: ChecklistGate): ToolDefinition {
  return defineTool({
    name: "checklist",
    label: "Checklist",
    description: "Maintain the required ordered checkpoint checklist. Use it for workflow checkpoints, not for soft planning or task evidence.",
    promptSnippet: "checklist: inspect or advance the required checkpoint list.",
    promptGuidelines: [
      "Use checklist for required ordered checkpoints.",
      "Call checklist with action=status when you are unsure which checkpoint is required next.",
      "Use todo for the soft working plan; do not treat todo as checklist completion.",
      "Complete checkpoints only when the required evidence exists or the checkpoint explicitly allows a note.",
      "For reasoning checkpoints, pass verdict=PASS or verdict=FAIL with a concise note.",
      "A PASS note should name the fact, source file, rule, or check that supports the verdict.",
    ],
    parameters: checklistParametersSchema,
    async execute(_toolCallId, params) {
      return audited(audit, params as Record<string, unknown>, async () => {
        const normalized = normalizeChecklistParams(params as Record<string, unknown>);
        switch (normalized.action) {
          case "list":
            return checklistResult(gate.overview(), "list");
          case "status":
            return checklistStatusResult(gate.overview());
          case "complete": {
            if (normalized.id === undefined) {
              throw new Error("checklist complete requires an id");
            }
            const result = await gate.complete(normalized.id, normalized.note, normalized.verdict);
            if (!result.accepted) {
              throw new Error(result.reason);
            }
            return checklistCompleteResult(result.item, result.snapshot);
          }
        }
      });
    },
  });
}

async function audited<TDetails extends ChecklistToolDetails>(
  audit: AuditLogger,
  params: Record<string, unknown>,
  fn: () => Promise<AgentToolResult<TDetails>>,
): Promise<AgentToolResult<TDetails>> {
  const startedAt = Date.now();
  await audit.event({ type: "tool_call", tool: "checklist", params });
  try {
    const result = await fn();
    await audit.event({
      type: "tool_result",
      tool: "checklist",
      duration_ms: Date.now() - startedAt,
      details: result.details,
      is_error: false,
    });
    return result;
  } catch (error) {
    await audit.event({
      type: "tool_result",
      tool: "checklist",
      duration_ms: Date.now() - startedAt,
      is_error: true,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

function normalizeChecklistParams(params: Record<string, unknown>): ChecklistToolParams {
  rejectUnexpectedTopLevelKeys(params);
  const action = params.action;
  if (!CHECKLIST_ACTIONS.includes(action as (typeof CHECKLIST_ACTIONS)[number])) {
    throw new Error(`checklist action must be one of ${CHECKLIST_ACTIONS.join(", ")}`);
  }
  const normalized: ChecklistToolParams = {
    action: action as ChecklistAction,
  };
  if (typeof params.id === "string" && params.id.trim().length > 0) {
    normalized.id = params.id as ChecklistId;
  }
  if (typeof params.note === "string") {
    const note = params.note.trim();
    if (note.length > 0) {
      normalized.note = note;
    }
  }
  if (typeof params.verdict === "string" && CHECKLIST_VERDICTS.includes(params.verdict as ChecklistVerdict)) {
    normalized.verdict = params.verdict as ChecklistVerdict;
  } else if (params.verdict !== undefined) {
    throw new Error(`checklist verdict must be one of ${CHECKLIST_VERDICTS.join(", ")}`);
  }
  return normalized;
}

function rejectUnexpectedTopLevelKeys(params: Record<string, unknown>): void {
  const unexpected = Object.keys(params).filter((key) => !ALLOWED_TOP_LEVEL_KEYS.has(key));
  if (unexpected.length > 0) {
    throw new Error(`checklist accepts only action, id, note, and verdict; unexpected keys: ${unexpected.join(", ")}`);
  }
}

function checklistResult(
  overview: ChecklistOverview,
  mode: "list" | "status",
): AgentToolResult<ChecklistToolDetails> {
  return {
    content: [{ type: "text", text: formatChecklistSnapshot(overview.snapshot, mode) }],
    details: {
      ...overview,
      mode,
    },
  };
}

function checklistStatusResult(
  overview: ChecklistOverview,
): AgentToolResult<ChecklistToolDetails> {
  return {
    content: [
      {
        type: "text",
        text: [
          `next_required: ${overview.next_required_id ?? "<complete>"}`,
          `missing: ${overview.missing.length > 0 ? overview.missing.join(", ") : "<none>"}`,
          `failed: ${overview.failed.length > 0 ? overview.failed.join(", ") : "<none>"}`,
          `next_action: ${overview.next_action}`,
          formatChecklistSnapshot(overview.snapshot, "status"),
        ].join("\n"),
      },
    ],
    details: overview,
  };
}

function checklistCompleteResult(
  item: ChecklistSnapshot["items"][number],
  snapshot: ChecklistSnapshot,
): AgentToolResult<ChecklistToolDetails> {
  return {
    content: [
      {
        type: "text",
        text: formatChecklistSnapshot(snapshot, "status"),
      },
    ],
    details: {
      completed_id: item.id,
      item,
      snapshot,
    },
  };
}
