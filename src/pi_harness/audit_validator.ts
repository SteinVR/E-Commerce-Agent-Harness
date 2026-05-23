import { readFile } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";

export type AuditFinding = {
  severity: "P0" | "P1" | "P2" | "P3";
  code: string;
  message: string;
};

export type AuditValidationResult = {
  ok: boolean;
  findings: AuditFinding[];
};

export type AuditValidationOptions = {
  includeSkillAudit?: boolean;
};

const ALLOWED_TOOLS = new Set([
  "context",
  "load_skill",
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
  "answer",
  "todo",
]);

const FORBIDDEN_TOOLS = new Set(["bash", "edit", "grep", "ls"]);
const SIDE_EFFECT_TOOLS = new Set(["write", "delete", "mkdir", "move"]);
const ANSWER_OUTCOMES = new Set([
  "OUTCOME_OK",
  "OUTCOME_DENIED_SECURITY",
  "OUTCOME_NONE_CLARIFICATION",
  "OUTCOME_NONE_UNSUPPORTED",
  "OUTCOME_ERR_INTERNAL",
]);
const FORBIDDEN_PROMPT_TERMS = [
  "BitGN proxy",
  "remote environment",
  "remote trial environment",
  "local exception",
  "native BitGN tools",
  "local workspace only contains",
  ".pi/skills",
];

export async function validateAuditLog(path: string, options: AuditValidationOptions = {}): Promise<AuditValidationResult> {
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
  validatePromptEvents(events, findings);

  validateLoadedContext(events, findings);

  const activeToolEvents = events.filter((event) => event.type === "active_tools");
  if (activeToolEvents.length === 0) {
    findings.push({ severity: "P1", code: "missing_active_tools", message: "active tool proof is absent" });
  }
  const activeTools = new Set(
    activeToolEvents
      .flatMap((event) => (Array.isArray(event.tools) ? event.tools : []))
      .filter((tool): tool is string => typeof tool === "string"),
  );
  for (const tool of activeTools) {
    if (FORBIDDEN_TOOLS.has(tool) || !ALLOWED_TOOLS.has(tool)) {
      findings.push({ severity: "P0", code: "forbidden_tool", message: `forbidden active tool exposed: ${tool}` });
    }
  }

  if (options.includeSkillAudit) {
    validateSkillAudit(events, findings);
  }

  const toolCalls = events.filter((event) => event.type === "tool_call");
  for (const event of toolCalls) {
    const tool = String(event.tool ?? "");
    if (FORBIDDEN_TOOLS.has(tool) || !ALLOWED_TOOLS.has(tool)) {
      findings.push({ severity: "P0", code: "forbidden_tool_call", message: `forbidden tool call observed: ${tool}` });
    }
    const params = event.params && typeof event.params === "object" ? (event.params as Record<string, unknown>) : {};
    for (const key of ["path", "root", "from", "to"]) {
      const value = params[key];
      if (typeof value === "string" && isForbiddenLocalToolPath(value)) {
        findings.push({ severity: "P2", code: "local_path_as_remote", message: `local workspace path passed to native ${tool}.${key}` });
      }
    }
  }

  validateOutcomeGates(events, findings);

  const answerSucceeded = auditEventsHaveSuccessfulAnswer(events);
  if (options.includeSkillAudit) {
    validateRequiredSkillLoads(events, answerSucceeded, findings);
  }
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

export function validatePromptHygiene(prompt: string, label = "prompt"): AuditFinding[] {
  return FORBIDDEN_PROMPT_TERMS.filter((term) => prompt.includes(term)).map((term) => ({
    severity: "P1" as const,
    code: "forbidden_prompt_wording",
    message: `${label} contains forbidden Native Environment wording: ${term}`,
  }));
}

function validatePromptEvents(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  for (const event of events.filter((candidate) => candidate.type === "system_prompt_assembled")) {
    if (typeof event.prompt !== "string") {
      continue;
    }
    findings.push(...validatePromptHygiene(event.prompt, String(event.type)));
  }
}

function validateOutcomeGates(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  validateMutationOutcomeOrder(events, findings);
  validateSuccessfulAnswerOutcome(events, findings);
}

function validateSkillAudit(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  const manifestEvents = events.filter((event) => event.type === "skill_manifest");
  if (manifestEvents.length === 0) {
    findings.push({ severity: "P1", code: "missing_skill_manifest", message: "harness skill manifest proof is absent" });
    return;
  }
  const names = new Set(manifestEvents.flatMap((event) => resourceEntries(event.skills).map((entry) => entry.name)).filter(Boolean));
  for (const required of ["outcome-decision-checklist", "self-review-gate"]) {
    if (!names.has(required)) {
      findings.push({ severity: "P1", code: "missing_required_skill", message: `required harness skill is absent: ${required}` });
    }
  }
  if (names.has("verification")) {
    findings.push({ severity: "P1", code: "legacy_verification_skill", message: "legacy verification skill must not be exposed" });
  }
}

function validateMutationOutcomeOrder(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  for (const [index, event] of events.entries()) {
    if (!isSuccessfulSideEffect(event)) {
      continue;
    }
    const tool = sideEffectToolName(event);
    const gate = tool ? mutationGateForSideEffectAttempt(events, index, tool) : undefined;
    if (!gate) {
      findings.push({
        severity: "P2",
        code: "missing_mutation_gate",
        message: `successful ${tool ?? "mutation"} has no preceding mutation gate event`,
      });
    } else if (gate.allowed !== true || gate.state !== "OUTCOME_OK") {
      findings.push({
        severity: "P1",
        code: "mutation_without_allowed_gate",
        message: `successful ${tool ?? "mutation"} followed mutation gate allowed=${String(gate.allowed)} state=${String(gate.state)}`,
      });
    }

    const decision = latestAcceptedOutcomeDecision(events.slice(0, index));
    if (!decision) {
      findings.push({
        severity: "P2",
        code: "mutation_before_outcome",
        message: `successful ${sideEffectToolName(event) ?? "mutation"} occurred before outcome decision`,
      });
      continue;
    }
    if (decision.outcome !== "OUTCOME_OK") {
      findings.push({
        severity: "P1",
        code: "mutation_after_non_ok_outcome",
        message: `successful ${sideEffectToolName(event) ?? "mutation"} occurred after ${decision.outcome}`,
      });
    }
  }
}

function mutationGateForSideEffectAttempt(
  events: Array<Record<string, unknown>>,
  sideEffectIndex: number,
  tool: string,
): Record<string, unknown> | undefined {
  const toolCallIndex = latestToolCallIndex(events, sideEffectIndex, tool);
  if (toolCallIndex < 0) {
    return undefined;
  }
  return events.slice(toolCallIndex + 1, sideEffectIndex).find((event) => event.type === "mutation_gate" && event.tool === tool);
}

function latestToolCallIndex(events: Array<Record<string, unknown>>, beforeIndex: number, tool: string): number {
  for (let index = beforeIndex - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "tool_call" && event.tool === tool) {
      return index;
    }
  }
  return -1;
}

function validateRequiredSkillLoads(events: Array<Record<string, unknown>>, answerSucceeded: boolean, findings: AuditFinding[]): void {
  validateOutcomeChecklistLoads(events, findings);
  if (answerSucceeded) {
    validateSelfReviewLoadBeforeAnswer(events, findings);
  }
}

function validateOutcomeChecklistLoads(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  for (const [index, event] of events.entries()) {
    if (event.type !== "outcome_decision" || event.accepted === false) {
      continue;
    }
    if (latestSuccessfulSkillLoad(events.slice(0, index), "outcome-decision-checklist") < 0) {
      findings.push({
        severity: "P2",
        code: "missing_outcome_checklist_load",
        message: "accepted outcome decision occurred before outcome-decision-checklist was loaded",
      });
    }
  }
}

function validateSelfReviewLoadBeforeAnswer(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  const answerIndex = events.findIndex((event) => isSuccessfulAnswerToolResult(event) || isSuccessfulAnswerExecutionEnd(event));
  const beforeAnswer = answerIndex >= 0 ? events.slice(0, answerIndex) : events;
  if (latestSuccessfulSkillLoad(beforeAnswer, "self-review-gate") < 0) {
    findings.push({
      severity: "P2",
      code: "missing_self_review_skill_load",
      message: "self-review-gate was not loaded before successful answer",
    });
  }
}

function latestSuccessfulSkillLoad(events: Array<Record<string, unknown>>, name: string): number {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) {
      continue;
    }
    if (event.type === "skill_load" && event.name === name) {
      return index;
    }
    if (isSuccessfulSkillLoadToolResult(event, name)) {
      return index;
    }
  }
  return -1;
}

function isSuccessfulSkillLoadToolResult(event: Record<string, unknown>, name: string): boolean {
  const details = event.details && typeof event.details === "object" ? (event.details as Record<string, unknown>) : {};
  return event.type === "tool_result" && event.tool === "load_skill" && event.is_error === false && details.name === name;
}

function validateSuccessfulAnswerOutcome(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  for (const [index, event] of events.entries()) {
    if (!isSuccessfulAnswerToolResult(event)) {
      continue;
    }
    const outcome = answerOutcomeForResult(events, index, event);
    if (!outcome) {
      findings.push({ severity: "P2", code: "missing_answer_outcome", message: "successful answer result has no outcome proof" });
      continue;
    }

    const decision = latestAcceptedOutcomeDecision(events.slice(0, index + 1));
    if (!decision) {
      findings.push({ severity: "P2", code: "missing_outcome_decision", message: "successful answer has no outcome decision event" });
    } else if (decision.outcome !== outcome) {
      findings.push({
        severity: "P2",
        code: "answer_outcome_mismatch",
        message: `answer outcome ${outcome} does not match outcome decision ${decision.outcome}`,
      });
    }

    const finalValidation = latestFinalAnswerValidation(events.slice(0, index + 1));
    if (!finalValidation) {
      findings.push({ severity: "P2", code: "missing_final_validation", message: "successful answer has no final validation event" });
    } else if (finalValidation.allowed !== true) {
      findings.push({ severity: "P1", code: "blocked_final_validation", message: "successful answer followed a blocked final validation" });
    }
  }
}

function latestAcceptedOutcomeDecision(events: Array<Record<string, unknown>>): { outcome: string; state: string } | undefined {
  for (const event of [...events].reverse()) {
    if (event.type !== "outcome_decision" || event.accepted === false || typeof event.outcome !== "string") {
      continue;
    }
    if (!ANSWER_OUTCOMES.has(event.outcome)) {
      continue;
    }
    return { outcome: event.outcome, state: typeof event.state === "string" ? event.state : "" };
  }
  return undefined;
}

function latestFinalAnswerValidation(events: Array<Record<string, unknown>>): Record<string, unknown> | undefined {
  return [...events].reverse().find((event) => event.type === "final_answer_validation");
}

function answerOutcomeForResult(events: Array<Record<string, unknown>>, index: number, event: Record<string, unknown>): string | undefined {
  const details = event.details && typeof event.details === "object" ? (event.details as Record<string, unknown>) : {};
  if (typeof details.outcome === "string" && ANSWER_OUTCOMES.has(details.outcome)) {
    return details.outcome;
  }

  for (let offset = index - 1; offset >= 0; offset -= 1) {
    const candidate = events[offset];
    if (!candidate || candidate.type !== "tool_call" || candidate.tool !== "answer") {
      continue;
    }
    const params = candidate.params && typeof candidate.params === "object" ? (candidate.params as Record<string, unknown>) : {};
    return typeof params.outcome === "string" && ANSWER_OUTCOMES.has(params.outcome) ? params.outcome : undefined;
  }
  return undefined;
}

export async function auditLogHasSuccessfulAnswer(path: string): Promise<boolean> {
  const text = await readFile(path, "utf8");
  const events = text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return auditEventsHaveSuccessfulAnswer(events);
}

export async function auditLogHasSuccessfulSideEffect(path: string): Promise<boolean> {
  const text = await readFile(path, "utf8");
  const events = text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return auditEventsHaveSuccessfulSideEffect(events);
}

export function auditEventsHaveSuccessfulAnswer(events: Array<Record<string, unknown>>): boolean {
  return events.some((event) => isSuccessfulAnswerToolResult(event) || isSuccessfulAnswerExecutionEnd(event));
}

export function auditEventsHaveSuccessfulSideEffect(events: Array<Record<string, unknown>>): boolean {
  return events.some((event) => isSuccessfulSideEffect(event));
}

function isSuccessfulAnswerToolResult(event: Record<string, unknown>): boolean {
  return event.type === "tool_result" && event.tool === "answer" && event.is_error === false;
}

function isSuccessfulAnswerExecutionEnd(event: Record<string, unknown>): boolean {
  return event.type === "tool_execution_end" && event.toolName === "answer" && event.isError === false;
}

function isSuccessfulSideEffect(event: Record<string, unknown>): boolean {
  return isSuccessfulSideEffectToolResult(event) || isSuccessfulSideEffectExecutionEnd(event);
}

function isSuccessfulSideEffectToolResult(event: Record<string, unknown>): boolean {
  return event.type === "tool_result" && typeof event.tool === "string" && SIDE_EFFECT_TOOLS.has(event.tool) && event.is_error === false;
}

function isSuccessfulSideEffectExecutionEnd(event: Record<string, unknown>): boolean {
  return event.type === "tool_execution_end" && typeof event.toolName === "string" && SIDE_EFFECT_TOOLS.has(event.toolName) && event.isError === false;
}

function sideEffectToolName(event: Record<string, unknown> | undefined): string | undefined {
  if (!event) {
    return undefined;
  }
  if (typeof event.tool === "string" && SIDE_EFFECT_TOOLS.has(event.tool)) {
    return event.tool;
  }
  if (typeof event.toolName === "string" && SIDE_EFFECT_TOOLS.has(event.toolName)) {
    return event.toolName;
  }
  return undefined;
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

function trialWorkspace(events: Array<Record<string, unknown>>): string | undefined {
  const trialStart = events.find((event) => event.type === "trial_start");
  return typeof trialStart?.workspace === "string" ? trialStart.workspace : undefined;
}

function isForbiddenLocalToolPath(value: string): boolean {
  const normalized = value.replaceAll("\\", "/");
  return (
    normalized === ".pi/skills" ||
    normalized.startsWith(".pi/skills/") ||
    hasPathSegment(normalized, ".pi", "skills")
  );
}

function hasPathSegment(value: string, first: string, second: string): boolean {
  const parts = value.split("/").filter(Boolean);
  return parts.some((part, index) => part === first && parts[index + 1] === second);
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
