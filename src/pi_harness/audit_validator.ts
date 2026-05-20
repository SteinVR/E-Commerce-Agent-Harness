import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";

export type AuditFinding = {
  severity: "P0" | "P1" | "P2" | "P3";
  code: string;
  message: string;
};

export type AuditValidationResult = {
  ok: boolean;
  findings: AuditFinding[];
};

const ALLOWED_TOOLS = new Set([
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
  "todo",
]);

const FORBIDDEN_TOOLS = new Set(["bash", "edit", "grep", "ls"]);

export async function validateAuditLog(path: string): Promise<AuditValidationResult> {
  const text = await readFile(path, "utf8");
  const events = text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const findings: AuditFinding[] = [];

  const resourceEvent = events.find((event) => event.type === "session_resources");
  if (!resourceEvent) {
    findings.push({ severity: "P1", code: "missing_resources", message: "session resource proof is absent" });
  }

  const promptEvent = events.find((event) => event.type === "prompt_assembled");
  if (!promptEvent) {
    findings.push({ severity: "P1", code: "missing_prompt", message: "assembled prompt was not logged" });
  }

  validateLoadedContext(events, findings);

  const activeTools = new Set(
    events
      .filter((event) => event.type === "active_tools")
      .flatMap((event) => (Array.isArray(event.tools) ? event.tools : []))
      .filter((tool): tool is string => typeof tool === "string"),
  );
  for (const tool of activeTools) {
    if (FORBIDDEN_TOOLS.has(tool) || !ALLOWED_TOOLS.has(tool)) {
      findings.push({ severity: "P0", code: "forbidden_tool", message: `forbidden active tool exposed: ${tool}` });
    }
  }

  const workspace = trialWorkspace(events);
  const skillRoots = localSkillRoots(events);
  const toolCalls = events.filter((event) => event.type === "tool_call");
  for (const event of toolCalls) {
    const tool = String(event.tool ?? "");
    if (FORBIDDEN_TOOLS.has(tool) || !ALLOWED_TOOLS.has(tool)) {
      findings.push({ severity: "P0", code: "forbidden_tool_call", message: `forbidden tool call observed: ${tool}` });
    }
    const params = event.params && typeof event.params === "object" ? (event.params as Record<string, unknown>) : {};
    for (const key of ["path", "root", "from", "to"]) {
      const value = params[key];
      if (typeof value === "string" && isForbiddenLocalToolPath(tool, key, value, workspace, skillRoots)) {
        findings.push({ severity: "P2", code: "local_path_as_remote", message: `local workspace path passed to native ${tool}.${key}` });
      }
    }
  }

  const answerSucceeded = auditEventsHaveSuccessfulAnswer(events);
  validateVerificationSkillRead(events, answerSucceeded, workspace, skillRoots, findings);
  const providerErrors = events.filter((event) => event.type === "message_end" && event.role === "assistant" && event.stopReason === "error");
  if (!answerSucceeded && providerErrors.length > 0) {
    findings.push({ severity: "P1", code: "provider_error", message: "assistant provider error occurred before answer" });
  }
  if (events.some((event) => event.type === "agent_end") && !answerSucceeded) {
    findings.push({ severity: "P2", code: "missing_answer", message: "agent ended without accepted native answer result" });
  }

  return {
    ok: findings.every((finding) => finding.severity === "P3"),
    findings,
  };
}

function validateVerificationSkillRead(
  events: Array<Record<string, unknown>>,
  answerSucceeded: boolean,
  workspace: string | undefined,
  skillRoots: string[],
  findings: AuditFinding[],
): void {
  if (!answerSucceeded || !events.some((event) => hasVerificationSkill(event))) {
    return;
  }
  const answerIndex = events.findIndex((event) => isSuccessfulAnswerToolResult(event) || isSuccessfulAnswerExecutionEnd(event));
  const beforeAnswer = answerIndex >= 0 ? events.slice(0, answerIndex) : events;
  const verificationRead = beforeAnswer.some((event, index) => {
    if (event.type !== "tool_call" || event.tool !== "read") {
      return false;
    }
    const params = event.params && typeof event.params === "object" ? (event.params as Record<string, unknown>) : {};
    const readsVerificationSkill =
      typeof params.path === "string" &&
      isAllowedLocalSkillPath(params.path, workspace, skillRoots) &&
      params.path.includes("verification");
    return readsVerificationSkill && beforeAnswer.slice(index + 1).some((candidate) => isSuccessfulLocalSkillReadResult(candidate));
  });
  if (!verificationRead) {
    findings.push({
      severity: "P2",
      code: "missing_verification_skill_read",
      message: "verification skill was available but not read before successful answer",
    });
  }
}

function isSuccessfulLocalSkillReadResult(event: Record<string, unknown>): boolean {
  const details = event.details && typeof event.details === "object" ? (event.details as Record<string, unknown>) : {};
  return event.type === "tool_result" && event.tool === "read" && event.is_error === false && details.local_skill === true;
}

export async function auditLogHasSuccessfulAnswer(path: string): Promise<boolean> {
  const text = await readFile(path, "utf8");
  const events = text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return auditEventsHaveSuccessfulAnswer(events);
}

export function auditEventsHaveSuccessfulAnswer(events: Array<Record<string, unknown>>): boolean {
  return events.some((event) => isSuccessfulAnswerToolResult(event) || isSuccessfulAnswerExecutionEnd(event));
}

function isSuccessfulAnswerToolResult(event: Record<string, unknown>): boolean {
  return event.type === "tool_result" && event.tool === "answer" && event.is_error === false;
}

function isSuccessfulAnswerExecutionEnd(event: Record<string, unknown>): boolean {
  return event.type === "tool_execution_end" && event.toolName === "answer" && event.isError === false;
}

function validateLoadedContext(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  const workspace = trialWorkspace(events);
  if (!workspace) {
    return;
  }

  for (const event of events.filter((candidate) => candidate.type === "session_resources")) {
    for (const entry of resourceEntries(event.agents_files)) {
      const path = entry.path;
      if (path && !isWorkspacePath(path, workspace)) {
        findings.push({
          severity: "P2",
          code: "local_context_leak",
          message: `agent context file loaded from outside trial workspace: ${path}`,
        });
      }
    }
    for (const entry of resourceEntries(event.skills)) {
      const path = entry.file_path ?? entry.path;
      if (path && !isWorkspacePath(path, workspace)) {
        findings.push({
          severity: "P2",
          code: "local_context_leak",
          message: `skill context loaded from outside trial workspace: ${path}`,
        });
      }
    }
  }
}

function hasVerificationSkill(event: Record<string, unknown>): boolean {
  if (event.type !== "session_resources") {
    return false;
  }
  return resourceEntries(event.skills).some((entry) => entry.name === "verification" || (entry.file_path ?? entry.path)?.includes("verification"));
}

function localSkillRoots(events: Array<Record<string, unknown>>): string[] {
  const roots: string[] = [];
  for (const event of events.filter((candidate) => candidate.type === "session_resources")) {
    for (const entry of resourceEntries(event.skills)) {
      const path = entry.file_path ?? entry.path;
      if (path && isAbsolute(path)) {
        roots.push(dirname(path));
      }
    }
  }
  return [...new Set(roots.map((root) => resolve(root)))];
}

function trialWorkspace(events: Array<Record<string, unknown>>): string | undefined {
  const trialStart = events.find((event) => event.type === "trial_start");
  return typeof trialStart?.workspace === "string" ? trialStart.workspace : undefined;
}

function isForbiddenLocalToolPath(
  tool: string,
  key: string,
  value: string,
  workspace: string | undefined,
  skillRoots: string[],
): boolean {
  if (tool === "read" && key === "path" && isAllowedLocalSkillPath(value, workspace, skillRoots)) {
    return false;
  }
  return value.startsWith(".pi/skills/") || value === ".pi/skills" || value.includes("/workspaces/") || value.includes("/.pi/skills/");
}

function isAllowedLocalSkillPath(path: string, workspace: string | undefined, skillRoots: string[]): boolean {
  const resolved = isAbsolute(path) ? resolve(path) : workspace ? resolve(workspace, path) : undefined;
  if (!resolved) {
    return false;
  }
  return skillRoots.some((root) => isWorkspacePath(resolved, root));
}

function resourceEntries(value: unknown): Array<Record<string, string>> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (entry): entry is Record<string, string> =>
      !!entry &&
      typeof entry === "object" &&
      Object.values(entry as Record<string, unknown>).some((item) => typeof item === "string"),
  );
}

function isWorkspacePath(path: string, workspace: string): boolean {
  if (!isAbsolute(path)) {
    return true;
  }
  const rel = relative(workspace, path);
  return rel === "" || (rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel));
}
