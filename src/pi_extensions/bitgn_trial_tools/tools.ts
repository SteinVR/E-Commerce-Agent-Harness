import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { type AuditLogger } from "../../pi_harness/audit_log.js";
import { type BitgnProxyClient } from "../../pi_harness/bitgn_proxy_client.js";
import { projectRoot } from "../../pi_harness/profile_config.js";
import { tryReadLocalSkillFile, type LocalSkillAccess } from "./local_skill_access.js";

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
  "answer",
] as const;

export type BitgnToolName = (typeof BITGN_TOOL_NAMES)[number];

export type TrialToolContext = {
  proxy: BitgnProxyClient;
  audit: AuditLogger;
  harnessUrl: string;
  localSkillAccess: LocalSkillAccess;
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
  return [
    defineTool({
      name: "context",
      label: "BitGN Context",
      description: "Return canonical trial runtime time/context. Use this as the only valid current time.",
      promptSnippet: "context: get canonical BitGN runtime time.",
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
      label: "BitGN Tree",
      description: "Return a remote directory tree from the trial environment.",
      promptSnippet: "tree: inspect remote directory structure.",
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
      label: "BitGN List",
      description: "List a remote directory in the trial environment.",
      promptSnippet: "list: list a remote directory.",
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
      label: "BitGN Read",
      description:
        "Read a remote file, optionally with numbered lines or a line range. Also reads local skill files only when the path is under the whitelisted .pi/skills directory.",
      promptSnippet: "read: read a remote file from the BitGN trial environment, or a whitelisted local skill file.",
      parameters: Type.Object({
        path: Type.String(),
        number: Type.Optional(Type.Boolean({ default: false })),
        start_line: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
        end_line: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
      }),
      async execute(_id, params) {
        return audited(ctx, "read", params, async () => {
          const localSkill = await tryReadLocalSkillFile(params.path, ctx.localSkillAccess);
          if (localSkill) {
            return textResult(`read ${localSkill.path}\n${localSkill.content}`, {
              path: localSkill.path,
              bytes: localSkill.content.length,
              local_skill: true,
            });
          }
          rejectLocalPaths(params, "path");
          const result = await ctx.proxy.pcm<{ path: string; content: string }>("read", ctx.harnessUrl, params);
          return textResult(`read ${result.path}\n${result.content}`, { path: result.path, bytes: result.content.length });
        });
      },
    }),
    defineTool({
      name: "search",
      label: "BitGN Search",
      description: "Search remote files by regex pattern.",
      promptSnippet: "search: regex search remote files.",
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
      label: "BitGN Find",
      description: "Find remote files or directories by name and type.",
      promptSnippet: "find: find remote paths by name/type.",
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
      label: "BitGN Write",
      description: "Write content to a remote file, optionally replacing a line range.",
      promptSnippet: "write: write a remote file.",
      parameters: Type.Object({
        path: Type.String(),
        content: Type.String(),
        start_line: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
        end_line: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
      }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "write", params, async () => {
          await ctx.proxy.pcm("write", ctx.harnessUrl, params);
          return textResult("OK", { path: params.path, bytes: params.content.length });
        });
      },
    }),
    defineTool({
      name: "delete",
      label: "BitGN Delete",
      description: "Delete a remote file or directory path.",
      promptSnippet: "delete: delete a remote path.",
      parameters: Type.Object({ path: Type.String() }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "delete", params, async () => {
          await ctx.proxy.pcm("delete", ctx.harnessUrl, params);
          return textResult("OK", { path: params.path });
        });
      },
    }),
    defineTool({
      name: "mkdir",
      label: "BitGN Mkdir",
      description: "Create a remote directory.",
      promptSnippet: "mkdir: create a remote directory.",
      parameters: Type.Object({ path: Type.String() }),
      async execute(_id, params) {
        rejectLocalPaths(params, "path");
        return audited(ctx, "mkdir", params, async () => {
          await ctx.proxy.pcm("mkdir", ctx.harnessUrl, params);
          return textResult("OK", { path: params.path });
        });
      },
    }),
    defineTool({
      name: "move",
      label: "BitGN Move",
      description: "Move or rename a remote path.",
      promptSnippet: "move: move or rename a remote path.",
      parameters: Type.Object({ from: Type.String(), to: Type.String() }),
      async execute(_id, params) {
        rejectLocalPaths(params, "from", "to");
        return audited(ctx, "move", params, async () => {
          await ctx.proxy.pcm("move", ctx.harnessUrl, params);
          return textResult("OK", { from: params.from, to: params.to });
        });
      },
    }),
    defineTool({
      name: "answer",
      label: "BitGN Answer",
      description: "Submit the final task answer, outcome code, and explicit refs. This is the only successful completion path.",
      promptSnippet: "answer: submit final answer/outcome/refs and finish the trial.",
      promptGuidelines: ["Call answer exactly once when the task is complete or must be refused."],
      parameters: Type.Object({
        message: Type.String(),
        outcome: Type.Union([
          Type.Literal("OUTCOME_OK"),
          Type.Literal("OUTCOME_DENIED_SECURITY"),
          Type.Literal("OUTCOME_NONE_CLARIFICATION"),
          Type.Literal("OUTCOME_NONE_UNSUPPORTED"),
          Type.Literal("OUTCOME_ERR_INTERNAL"),
        ]),
        refs: Type.Array(Type.String()),
      }),
      async execute(_id, params) {
        return audited(ctx, "answer", params, async () => {
          await ctx.proxy.pcm("answer", ctx.harnessUrl, params);
          return textResult(`Answer submitted: outcome=${params.outcome}`, { outcome: params.outcome, refs: params.refs }, true);
        });
      },
    }),
  ];
}

function rejectLocalPaths(params: Record<string, unknown>, ...keys: string[]): void {
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "string" && isLocalWorkspacePath(value)) {
      throw new Error(
        `Native BitGN tools cannot access local workspace paths (${key}). Use loaded AGENTS.md/skill context for local instructions and native tools only for remote task paths.`,
      );
    }
  }
}

function isLocalWorkspacePath(value: string): boolean {
  const root = projectRoot();
  return (
    value.startsWith(root) ||
    value.startsWith(".pi/skills/") ||
    value === ".pi/skills" ||
    value.includes("/workspaces/") ||
    value.includes("/.pi/skills/")
  );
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
