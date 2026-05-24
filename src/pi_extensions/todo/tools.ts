import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { type AuditLogger } from "../../pi_harness/audit_log.js";

const TODO_STATUSES = ["pending", "in_progress", "completed"] as const;
const ALLOWED_TOP_LEVEL_KEYS = new Set(["explanation", "plan"]);

type TodoStatus = (typeof TODO_STATUSES)[number];

type TodoPlanItem = {
  step: string;
  status: TodoStatus;
};

type TodoSnapshot = {
  count: number;
  plan: TodoPlanItem[];
  explanation?: string;
};

type TodoParameters = {
  explanation?: string;
  plan: TodoPlanItem[];
};

const todoPlanItemSchema = Type.Object(
  {
    step: Type.String({ description: "Ordered plan step text." }),
    status: Type.String({ description: "One of pending, in_progress, or completed." }),
  },
);

const todoParametersSchema = Type.Object(
  {
    explanation: Type.Optional(Type.String({ description: "Optional brief reason for the plan update." })),
    plan: Type.Array(todoPlanItemSchema, { description: "Full ordered plan submitted in order." }),
  },
);

export function createTodoTool(audit: AuditLogger): ToolDefinition {
  let currentPlan: TodoSnapshot = { count: 0, plan: [] };

  return defineTool({
    name: "todo",
    label: "Todo Plan",
    description:
      "Maintain a soft working plan for the current task. Submit the full ordered plan only; this does not mutate task files or unlock task mutations.",
    promptSnippet: "todo: submit the full soft plan as explanation plus ordered step/status items.",
    promptGuidelines: [
      "Use todo as a soft working plan only, not as task evidence, task refs, or mutation authority.",
      "Always submit the full ordered plan with step/status items; do not use incremental item-edit APIs.",
      "Keep at most one in_progress item in a non-empty plan.",
    ],
    parameters: todoParametersSchema,
    async execute(_toolCallId, params) {
      return auditedTodo(audit, params as TodoParameters & Record<string, unknown>, async () => {
        const snapshot = validateTodoParameters(params as TodoParameters & Record<string, unknown>);
        currentPlan = snapshot;
        await audit.event({ type: "todo_snapshot", ...snapshot });
        return todoResult(currentPlan);
      });
    },
  });
}

async function auditedTodo<TDetails extends TodoSnapshot>(
  audit: AuditLogger,
  params: Record<string, unknown>,
  fn: () => Promise<AgentToolResult<TDetails>>,
): Promise<AgentToolResult<TDetails>> {
  const startedAt = Date.now();
  await audit.event({ type: "tool_call", tool: "todo", params });
  try {
    const result = await fn();
    await audit.event({
      type: "tool_result",
      tool: "todo",
      duration_ms: Date.now() - startedAt,
      details: result.details,
      is_error: false,
    });
    return result;
  } catch (error) {
    await audit.event({
      type: "tool_result",
      tool: "todo",
      duration_ms: Date.now() - startedAt,
      is_error: true,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

function validateTodoParameters(params: TodoParameters & Record<string, unknown>): TodoSnapshot {
  rejectUnexpectedTopLevelKeys(params);

  const explanation = normalizeExplanation(params.explanation);
  if (!Array.isArray(params.plan)) {
    throw new Error("todo plan must be an array");
  }

  const plan = params.plan.map((item, index) => normalizeTodoPlanItem(item, index + 1));
  const inProgressCount = plan.reduce((count, item) => count + (item.status === "in_progress" ? 1 : 0), 0);
  if (inProgressCount > 1) {
    throw new Error("todo plan can include at most one in_progress item");
  }

  return {
    count: plan.length,
    ...(explanation !== undefined ? { explanation } : {}),
    plan,
  };
}

function rejectUnexpectedTopLevelKeys(params: Record<string, unknown>): void {
  const unexpected = Object.keys(params).filter((key) => !ALLOWED_TOP_LEVEL_KEYS.has(key));
  if (unexpected.length > 0) {
    throw new Error(`todo accepts only explanation and plan; unexpected keys: ${unexpected.join(", ")}`);
  }
}

function normalizeExplanation(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  return value.trim().length > 0 ? value : undefined;
}

function normalizeTodoPlanItem(item: unknown, index: number): TodoPlanItem {
  if (!item || typeof item !== "object") {
    throw new Error(`todo plan item ${index} must be an object`);
  }

  const candidate = item as Record<string, unknown>;
  const unexpectedKeys = Object.keys(candidate).filter((key) => key !== "step" && key !== "status");
  if (unexpectedKeys.length > 0) {
    throw new Error(`todo plan item ${index} has unexpected keys: ${unexpectedKeys.join(", ")}`);
  }

  const step = typeof candidate.step === "string" ? candidate.step : "";
  if (step.trim().length === 0) {
    throw new Error(`todo plan item ${index} has an empty step`);
  }

  return {
    step,
    status: normalizeTodoStatus(candidate.status, index),
  };
}

function normalizeTodoStatus(value: unknown, index: number): TodoStatus {
  if (value === "pending" || value === "in_progress" || value === "completed") {
    return value;
  }
  throw new Error(`todo plan item ${index} has invalid status: ${String(value)}`);
}

function todoResult(snapshot: TodoSnapshot): AgentToolResult<TodoSnapshot> {
  return {
    content: [{ type: "text", text: formatTodoSnapshot(snapshot) }],
    details: snapshot,
  };
}

function formatTodoSnapshot(snapshot: TodoSnapshot): string {
  const lines: string[] = [];
  if (snapshot.explanation !== undefined) {
    lines.push(`explanation: ${snapshot.explanation}`);
  }
  if (snapshot.plan.length === 0) {
    lines.push("<empty plan>");
    return lines.join("\n");
  }
  for (const item of snapshot.plan) {
    lines.push(`[${item.status}] ${item.step}`);
  }
  return lines.join("\n");
}
