import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { type AuditLogger } from "../../pi_harness/audit_log.js";

type TodoStatus = "pending" | "in_progress" | "completed";

type TodoItem = {
  id: string;
  text: string;
  status: TodoStatus;
};

export function createTodoTool(audit: AuditLogger): ToolDefinition {
  const todos: TodoItem[] = [];

  return defineTool({
    name: "todo",
    label: "Todo",
    description: "Maintain a small internal todo list for the current task. Does not mutate remote task files.",
    promptSnippet: "todo: plan and update internal task steps.",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("list"), Type.Literal("set"), Type.Literal("update"), Type.Literal("clear")]),
      items: Type.Optional(Type.Array(Type.String())),
      id: Type.Optional(Type.String()),
      status: Type.Optional(
        Type.Union([
          Type.Literal("pending"),
          Type.Literal("in_progress"),
          Type.Literal("completed"),
          Type.Literal("done"),
          Type.Literal("complete"),
        ]),
      ),
    }),
    async execute(_toolCallId, params) {
      await audit.event({ type: "tool_call", tool: "todo", params });
      if (params.action === "clear") {
        todos.length = 0;
      }
      if (params.action === "set") {
        todos.length = 0;
        for (const [index, text] of (params.items ?? []).entries()) {
          todos.push({ id: `T${index + 1}`, text, status: index === 0 ? "in_progress" : "pending" });
        }
      }
      if (params.action === "update" && params.items && params.items.length > 0) {
        todos.length = 0;
        for (const [index, text] of params.items.entries()) {
          todos.push({ id: `T${index + 1}`, text, status: normalizeStatus(params.status, index === params.items.length - 1) });
        }
      } else if (params.action === "update") {
        const item = todos.find((todo) => todo.id === params.id);
        if (!item) {
          throw new Error(`unknown todo id: ${params.id ?? ""}`);
        }
        item.status = normalizeStatus(params.status, item.status === "completed");
      }
      const output = todos.length === 0 ? "<empty todo list>" : todos.map((todo) => `${todo.id} [${todo.status}] ${todo.text}`).join("\n");
      const result: AgentToolResult<{ count: number }> = {
        content: [{ type: "text", text: output }],
        details: { count: todos.length },
      };
      await audit.event({ type: "tool_result", tool: "todo", details: result.details, is_error: false });
      return result;
    },
  });
}

function normalizeStatus(status: string | undefined, defaultCompleted: boolean): TodoStatus {
  if (status === "done" || status === "complete" || status === "completed") {
    return "completed";
  }
  if (status === "in_progress" || status === "pending") {
    return status;
  }
  return defaultCompleted ? "completed" : "pending";
}
