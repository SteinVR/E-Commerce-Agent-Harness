import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { type AuditLogger } from "../../pi_harness/audit_log.js";
import { type ChecklistGate, type ChecklistSnapshot } from "../../pi_harness/checklist_gate.js";

type ChecklistDetails = Record<string, unknown>;

type ChecklistParams = {
  action: "list" | "status" | "complete";
  id?: string | undefined;
  note?: string | undefined;
  evidence_refs?: string[] | undefined;
};

export function createChecklistTool(audit: AuditLogger, checklistGate: ChecklistGate): ToolDefinition {
  return defineTool({
    name: "checklist",
    label: "Strict Checklist",
    description: "Inspect or advance the strict-mode ordered checkpoint checklist. This is required policy state, not task evidence.",
    promptSnippet: "checklist: inspect or complete required strict-mode checkpoints.",
    promptGuidelines: [
      "Use checklist only for strict-mode required checkpoints.",
      "Complete checkpoints in order with concrete evidence.",
      "Do not include checklist state in answer refs.",
    ],
    parameters: Type.Object({
      action: Type.Union([Type.Literal("list"), Type.Literal("status"), Type.Literal("complete")]),
      id: Type.Optional(Type.String()),
      note: Type.Optional(Type.String()),
      evidence_refs: Type.Optional(Type.Array(Type.String())),
    }),
    async execute(_toolCallId, params) {
      return auditedChecklist<ChecklistDetails>(audit, params as ChecklistParams & Record<string, unknown>, async () => {
        if (params.action === "list" || params.action === "status") {
          const snapshot = checklistGate.snapshot();
          await audit.event({ type: "checklist_snapshot", ...snapshot });
          return checklistResult(formatChecklist(snapshot), snapshot);
        }
        if (params.action !== "complete") {
          throw new Error(`unsupported checklist action: ${String(params.action)}`);
        }
        if (typeof params.id !== "string" || params.id.trim().length === 0) {
          throw new Error("checklist complete requires id");
        }
        if (typeof params.note !== "string") {
          throw new Error("checklist complete requires note");
        }
        await audit.event({
          type: "checklist_completion_attempt",
          id: params.id,
          note: params.note,
          evidence_refs: params.evidence_refs ?? [],
        });
        const completion = checklistGate.complete({
          id: params.id,
          note: params.note,
          evidence_refs: params.evidence_refs,
        });
        await audit.event({
          type: completion.accepted ? "checklist_completion_accepted" : "checklist_completion_rejected",
          ...completion,
          checklist: checklistGate.snapshot(),
        });
        if (!completion.accepted) {
          throw new Error(completion.reason);
        }
        return checklistResult(`Checklist item completed: ${completion.id}`, {
          ...completion,
          checklist: checklistGate.snapshot(),
        });
      });
    },
  });
}

async function auditedChecklist<TDetails extends ChecklistDetails>(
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

function checklistResult<TDetails extends ChecklistDetails>(text: string, details: TDetails): AgentToolResult<TDetails> {
  return {
    content: [{ type: "text", text }],
    details,
  };
}

function formatChecklist(snapshot: ChecklistSnapshot): string {
  return snapshot.items
    .map((item) => {
      const status = item.completed ? "completed" : "pending";
      const note = item.note ? ` note=${item.note}` : "";
      return `[${status}] ${item.id}: ${item.description}${note}`;
    })
    .join("\n");
}
