import { readFile } from "node:fs/promises";

import { type AuditEvent, type AuditLogger } from "./audit_log.js";
import { type AnswerOutcome } from "./outcome_gate.js";

export const CHECKLIST_IDS = [
  "startup-context",
  "startup-tree",
  "workspace-rules",
  "soft-plan",
  "outcome-checklist-skill",
  "outcome-decision",
  "implementation-gates",
  "self-review-skill",
  "pre-answer-checklist",
] as const;

export type ChecklistId = (typeof CHECKLIST_IDS)[number];
export type ChecklistAction = "list" | "status" | "complete";
export type ChecklistStatus = "pending" | "completed" | "blocked";
export type ChecklistCompletionSource = "manual" | "final_validation";

type ChecklistDefinition = {
  id: ChecklistId;
  text: string;
  finalOnly?: boolean;
};

export type ChecklistItem = ChecklistDefinition & {
  status: ChecklistStatus;
  source?: ChecklistCompletionSource;
  note?: string;
  evidence?: string;
  completed_at?: string;
};

export type ChecklistSnapshot = {
  count: number;
  completed_count: number;
  pending_count: number;
  blocked_count: number;
  items: ChecklistItem[];
};

export type ChecklistCompletionResult = {
  accepted: true;
  item: ChecklistItem;
  snapshot: ChecklistSnapshot;
};

export type ChecklistCompletionRejection = {
  accepted: false;
  reason: string;
  blocker?: ChecklistId;
  snapshot: ChecklistSnapshot;
};

export type ChecklistValidation = {
  allowed: boolean;
  reason: string;
  missing: ChecklistId[];
  auto_completed: ChecklistId[];
  snapshot: ChecklistSnapshot;
};

const DEFAULT_CHECKLIST: ChecklistDefinition[] = [
  {
    id: "startup-context",
    text: "Call context to load canonical runtime context.",
  },
  {
    id: "startup-tree",
    text: "Call tree with root=\"/\" and level=2.",
  },
  {
    id: "workspace-rules",
    text: "Read task AGENTS/environment docs, or explicitly note that no such docs exist.",
  },
  {
    id: "soft-plan",
    text: "Create a non-empty todo snapshot.",
  },
  {
    id: "outcome-checklist-skill",
    text: "Load outcome-decision-checklist before recording an outcome decision.",
  },
  {
    id: "outcome-decision",
    text: "Record an outcome decision, or rely on the answer-only non-mutation path.",
  },
  {
    id: "implementation-gates",
    text: "If mutations occur, verify same-attempt mutation_gate evidence for each successful mutation.",
  },
  {
    id: "self-review-skill",
    text: "Load self-review-gate before final answer submission.",
  },
  {
    id: "pre-answer-checklist",
    text: "Pass final checklist validation immediately before answer submission.",
    finalOnly: true,
  },
];

export class ChecklistGate {
  private readonly audit: AuditLogger;
  private readonly items: ChecklistItem[];

  constructor(audit: AuditLogger, definitions: ChecklistDefinition[] = DEFAULT_CHECKLIST) {
    this.audit = audit;
    this.items = definitions.map((definition) => ({
      ...definition,
      status: "pending" as const,
    }));
  }

  async seed(): Promise<void> {
    await this.audit.event({ type: "checklist_created", checklist: this.snapshot() });
  }

  snapshot(): ChecklistSnapshot {
    return {
      count: this.items.length,
      completed_count: this.items.filter((item) => item.status === "completed").length,
      pending_count: this.items.filter((item) => item.status === "pending").length,
      blocked_count: this.items.filter((item) => item.status === "blocked").length,
      items: this.items.map((item) => ({ ...item })),
    };
  }

  overview(): { next_required_id?: ChecklistId; missing: ChecklistId[]; snapshot: ChecklistSnapshot } {
    const missing = this.manualMissingItems();
    const snapshot = this.snapshot();
    const nextRequired = missing[0];
    return nextRequired === undefined
      ? { missing, snapshot }
      : { next_required_id: nextRequired, missing, snapshot };
  }

  async complete(id: ChecklistId, note?: string): Promise<ChecklistCompletionResult | ChecklistCompletionRejection> {
    const attemptNote = normalizeNote(note);
    await this.audit.event({
      type: "checklist_completion_attempt",
      id,
      ...(attemptNote !== undefined ? { note: attemptNote } : {}),
      snapshot: this.snapshot(),
    });

    const result = await this.evaluateManualCompletion(id, attemptNote);
    if (!result.accepted) {
      await this.audit.event({
        type: "checklist_completion_rejected",
        id,
        ...(attemptNote !== undefined ? { note: attemptNote } : {}),
        reason: result.reason,
        ...(result.blocker !== undefined ? { blocker: result.blocker } : {}),
        snapshot: result.snapshot,
      });
      return result;
    }

    this.applyCompletion(result.item.id, attemptNote, "manual", result.item.evidence);
    await this.audit.event({
      type: "checklist_completion_accepted",
      id,
      ...(attemptNote !== undefined ? { note: attemptNote } : {}),
      ...(result.item.evidence ? { evidence: result.item.evidence } : {}),
      snapshot: this.snapshot(),
    });
    return {
      accepted: true,
      item: { ...this.getItem(id)! },
      snapshot: this.snapshot(),
    };
  }

  async validateBeforeAnswer(outcome: AnswerOutcome): Promise<ChecklistValidation> {
    const events = await loadAuditEvents(this.audit.jsonlPath);
    const autoCompleted: ChecklistId[] = [];
    const missing: ChecklistId[] = [];

    const manualPreconditions = ["startup-context", "startup-tree", "workspace-rules", "soft-plan", "outcome-checklist-skill"] as const;
    const manualPostconditions = ["self-review-skill"] as const;

    for (const id of manualPreconditions) {
      if (!this.isCompleted(id)) {
        missing.push(id);
        continue;
      }
      if (id === "outcome-checklist-skill" && !outcomeChecklistSkillEvidence(events).ok) {
        missing.push(id);
      }
    }

    const outcomeDecision = latestAcceptedOutcomeDecision(events);
    const hasSuccessfulMutations = successfulMutations(events).length > 0;
    const mutationEvidence = evaluateMutationGateEvidence(events);

    if (this.isCompleted("outcome-decision")) {
      if (!outcomeDecision) {
        missing.push("outcome-decision");
      }
    } else if (outcomeDecision) {
      autoCompleted.push("outcome-decision");
    } else if (!hasSuccessfulMutations) {
      autoCompleted.push("outcome-decision");
    } else {
      missing.push("outcome-decision");
    }

    if (this.isCompleted("implementation-gates")) {
      if (hasSuccessfulMutations && !mutationEvidence.ok) {
        missing.push("implementation-gates");
      }
    } else if (!hasSuccessfulMutations) {
      autoCompleted.push("implementation-gates");
    } else if (mutationEvidence.ok) {
      autoCompleted.push("implementation-gates");
    } else {
      missing.push("implementation-gates");
    }

    for (const id of manualPostconditions) {
      if (!this.isCompleted(id)) {
        missing.push(id);
      }
    }

    if (missing.length === 0) {
      const autoTargets: ChecklistId[] = [...autoCompleted, "pre-answer-checklist"];
      for (const id of autoTargets) {
        if (!this.isCompleted(id)) {
          const evidence = autoCompletionEvidence(id, outcome, outcomeDecision, mutationEvidence);
          this.applyCompletion(id, undefined, "final_validation", evidence);
          await this.audit.event({
            type: "checklist_completion_accepted",
            id,
            source: "final_validation",
            ...(evidence ? { evidence } : {}),
            snapshot: this.snapshot(),
          });
        }
      }

      const snapshot = this.snapshot();
      const validation: ChecklistValidation = {
        allowed: true,
        reason: "all required checklist checkpoints are complete",
        missing: [],
        auto_completed: autoTargets,
        snapshot,
      };
      await this.audit.event({
        type: "checklist_final_validation",
        ...validation,
        snapshot,
      });
      return validation;
    }

    const snapshot = this.snapshot();
    const validation: ChecklistValidation = {
      allowed: false,
      reason: `missing checklist checkpoints: ${missing.join(", ")}`,
      missing,
      auto_completed: autoCompleted,
      snapshot,
    };
    await this.audit.event({
      type: "checklist_final_validation",
      ...validation,
      snapshot,
    });
    return validation;
  }

  private async evaluateManualCompletion(
    id: ChecklistId,
    note: string | undefined,
  ): Promise<ChecklistCompletionResult | ChecklistCompletionRejection> {
    const item = this.getItem(id);
    if (!item) {
      return { accepted: false, reason: `unknown checklist item: ${id}`, snapshot: this.snapshot() };
    }
    if (item.status === "completed") {
      return { accepted: false, reason: `checklist item already completed: ${id}`, blocker: id, snapshot: this.snapshot() };
    }
    if (item.finalOnly) {
      return {
        accepted: false,
        reason: `checklist item ${id} is validated automatically at answer time`,
        blocker: id,
        snapshot: this.snapshot(),
      };
    }

    const events = await loadAuditEvents(this.audit.jsonlPath);
    const blocker = isFinalValidationCheckpoint(id) ? this.nextPendingRequiredItem() : this.nextPendingManualItem();
    if (blocker !== id) {
      return {
        accepted: false,
        reason: `checklist item ${id} is blocked by earlier checkpoint ${blocker ?? "unknown"}`,
        ...(blocker !== undefined ? { blocker } : {}),
        snapshot: this.snapshot(),
      };
    }

    const evidence = evidenceForManualCheckpoint(id, events, note);
    if (!evidence.ok) {
      return {
        accepted: false,
        reason: evidence.reason,
        blocker: id,
        snapshot: this.snapshot(),
      };
    }

    return {
      accepted: true,
      item: {
        ...item,
        status: "completed",
        source: "manual",
        ...(note !== undefined ? { note } : {}),
        ...(evidence.summary !== undefined ? { evidence: evidence.summary } : {}),
        completed_at: new Date().toISOString(),
      },
      snapshot: this.snapshot(),
    };
  }

  private applyCompletion(id: ChecklistId, note: string | undefined, source: ChecklistCompletionSource, evidence?: string): void {
    const item = this.getItem(id);
    if (!item) {
      throw new Error(`unknown checklist item: ${id}`);
    }
    item.status = "completed";
    item.source = source;
    if (note !== undefined) {
      item.note = note;
    }
    if (evidence !== undefined) {
      item.evidence = evidence;
    }
    item.completed_at = new Date().toISOString();
  }

  private getItem(id: ChecklistId): ChecklistItem | undefined {
    return this.items.find((item) => item.id === id);
  }

  private isCompleted(id: ChecklistId): boolean {
    return this.getItem(id)?.status === "completed";
  }

  private manualMissingItems(): ChecklistId[] {
    const missing: ChecklistId[] = [];
    for (const item of this.items) {
      if (item.finalOnly) {
        continue;
      }
      if (item.status !== "completed") {
        missing.push(item.id);
      }
    }
    return missing;
  }

  private nextPendingManualItem(): ChecklistId | undefined {
    return this.items.find((item) => !item.finalOnly && item.status !== "completed" && !isFinalValidationCheckpoint(item.id))?.id;
  }

  private nextPendingRequiredItem(): ChecklistId | undefined {
    return this.items.find((item) => !item.finalOnly && item.status !== "completed")?.id;
  }
}

export function defaultChecklistItems(): ChecklistDefinition[] {
  return DEFAULT_CHECKLIST.map((item) => ({ ...item }));
}

export function formatChecklistSnapshot(snapshot: ChecklistSnapshot, mode: "list" | "status" = "list"): string {
  const lines: string[] = [];
  if (mode === "status") {
    lines.push(
      `checklist: ${snapshot.completed_count}/${snapshot.count} completed, ${snapshot.pending_count} pending, ${snapshot.blocked_count} blocked`,
    );
  }
  for (const item of snapshot.items) {
    const pieces = [`[${item.status}] ${item.id}: ${item.text}`];
    if (item.note) {
      pieces.push(`note=${item.note}`);
    }
    if (item.evidence) {
      pieces.push(`evidence=${item.evidence}`);
    }
    if (item.finalOnly) {
      pieces.push("final-only");
    }
    lines.push(pieces.join(" | "));
  }
  return lines.join("\n");
}

function normalizeNote(note: string | undefined): string | undefined {
  if (note === undefined) {
    return undefined;
  }
  const trimmed = note.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function loadAuditEvents(path: string): Promise<AuditEvent[]> {
  return readFile(path, "utf8").then((text) =>
    text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AuditEvent),
  );
}

function evidenceForManualCheckpoint(
  id: ChecklistId,
  events: AuditEvent[],
  note: string | undefined,
): { ok: boolean; reason: string; summary?: string } {
  switch (id) {
    case "startup-context":
      return hasSuccessfulToolResult(events, "context")
        ? { ok: true, reason: "context tool result observed", summary: "context tool result observed" }
        : { ok: false, reason: "context must be called successfully before this checkpoint can complete" };
    case "startup-tree":
      return hasSuccessfulTreeEvidence(events)
        ? { ok: true, reason: "tree root=/ level=2 observed", summary: "tree root=/ level=2 observed" }
        : { ok: false, reason: "tree must be called with root=\"/\" and level=2 before this checkpoint can complete" };
    case "workspace-rules":
      return hasWorkspaceDocsEvidence(events, note)
        ? { ok: true, reason: "workspace rules evidence observed", summary: "workspace rules evidence observed" }
        : {
            ok: false,
            reason: "workspace rules need AGENTS read evidence or an explicit absence note",
          };
    case "soft-plan":
      return latestTodoSnapshot(events)
        ? { ok: true, reason: "todo snapshot observed", summary: "todo snapshot observed" }
        : { ok: false, reason: "todo must contain a non-empty plan snapshot before this checkpoint can complete" };
    case "outcome-checklist-skill":
      return outcomeChecklistSkillEvidence(events);
    case "outcome-decision":
      return hasAcceptedOutcomeDecision(events)
        ? { ok: true, reason: "outcome decision recorded", summary: "outcome decision recorded" }
        : { ok: false, reason: "outcome decision has not been recorded yet" };
    case "implementation-gates":
      return evaluateMutationGateEvidence(events);
    case "self-review-skill":
      return hasSuccessfulSkillLoad(events, "self-review-gate")
        ? { ok: true, reason: "self-review-gate loaded", summary: "self-review-gate loaded" }
        : { ok: false, reason: "self-review-gate must be loaded before this checkpoint can complete" };
    case "pre-answer-checklist":
      return {
        ok: false,
        reason: "pre-answer checklist is validated automatically at answer time",
      };
  }
}

function hasSuccessfulToolResult(events: AuditEvent[], tool: string): boolean {
  return events.some((event) => event.type === "tool_result" && event.tool === tool && event.is_error === false);
}

function hasSuccessfulTreeEvidence(events: AuditEvent[]): boolean {
  for (const [resultIndex, event] of events.entries()) {
    if (event.type !== "tool_result" || event.tool !== "tree" || event.is_error !== false) {
      continue;
    }
    const callIndex = latestToolCallIndex(events, resultIndex, "tree");
    if (callIndex < 0) {
      continue;
    }
    const call = events[callIndex];
    if (!call || call.type !== "tool_call") {
      continue;
    }
    const params = call.params && typeof call.params === "object" ? (call.params as Record<string, unknown>) : {};
    const root = typeof params.root === "string" ? params.root : "/";
    const level = typeof params.level === "number" ? params.level : 2;
    if (root === "/" && level === 2) {
      return true;
    }
  }
  return false;
}

function hasWorkspaceDocsEvidence(events: AuditEvent[], note: string | undefined): boolean {
  if (hasSuccessfulAgentsRead(events)) {
    return true;
  }
  if (note === undefined) {
    return false;
  }
  const normalized = note.trim().toLowerCase();
  return (
    normalized.includes("absence") ||
    normalized.includes("absent") ||
    normalized.includes("no agents") ||
    normalized.includes("no agens") ||
    normalized.includes("not present")
  );
}

function hasSuccessfulAgentsRead(events: AuditEvent[]): boolean {
  for (const [index, event] of events.entries()) {
    if (event.type !== "tool_result" || event.tool !== "read" || event.is_error !== false) {
      continue;
    }
    const callIndex = latestToolCallIndex(events, index, "read");
    if (callIndex < 0) {
      continue;
    }
    const call = events[callIndex];
    if (!call || call.type !== "tool_call") {
      continue;
    }
    const params = call.params && typeof call.params === "object" ? (call.params as Record<string, unknown>) : {};
    const path = typeof params.path === "string" ? params.path.replaceAll("\\", "/") : "";
    if (/AGENTS\.md$/i.test(path)) {
      return true;
    }
  }
  return false;
}

function latestTodoSnapshot(events: AuditEvent[]): AuditEvent | undefined {
  return [...events].reverse().find((event) => event.type === "todo_snapshot" && typeof event.count === "number" && event.count > 0);
}

function isFinalValidationCheckpoint(id: ChecklistId): boolean {
  return id === "outcome-decision" || id === "implementation-gates";
}

function hasSuccessfulSkillLoad(events: AuditEvent[], name: string): boolean {
  return latestSuccessfulSkillLoadIndex(events, events.length, name) >= 0;
}

function latestSuccessfulSkillLoadIndex(events: AuditEvent[], beforeIndex: number, name: string): number {
  for (let index = beforeIndex - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) {
      continue;
    }
    if (event.type === "skill_load" && event.name === name) {
      return index;
    }
    if (event.type !== "tool_result" || event.tool !== "load_skill" || event.is_error === true) {
      continue;
    }
    const details = event.details && typeof event.details === "object" ? (event.details as Record<string, unknown>) : {};
    if (details.name === name) {
      return index;
    }
  }
  return -1;
}

function outcomeChecklistSkillEvidence(events: AuditEvent[]): { ok: boolean; reason: string; summary?: string } {
  const skillName = "outcome-decision-checklist";
  const acceptedOutcomeIndexes = events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => event.type === "outcome_decision" && event.accepted === true)
    .map(({ index }) => index);

  if (acceptedOutcomeIndexes.length === 0) {
    return hasSuccessfulSkillLoad(events, skillName)
      ? { ok: true, reason: "outcome-decision-checklist loaded", summary: "outcome-decision-checklist loaded" }
      : { ok: false, reason: "outcome-decision-checklist must be loaded before this checkpoint can complete" };
  }

  for (const index of acceptedOutcomeIndexes) {
    if (latestSuccessfulSkillLoadIndex(events, index, skillName) < 0) {
      return {
        ok: false,
        reason: "outcome-decision-checklist must be loaded before any accepted outcome decision",
      };
    }
  }

  return {
    ok: true,
    reason: "outcome-decision-checklist loaded before accepted outcome decision",
    summary: "outcome-decision-checklist loaded before accepted outcome decision",
  };
}

function hasAcceptedOutcomeDecision(events: AuditEvent[]): boolean {
  return events.some((event) => event.type === "outcome_decision" && event.accepted === true);
}

function latestAcceptedOutcomeDecision(events: AuditEvent[]): AuditEvent | undefined {
  return [...events].reverse().find((event) => event.type === "outcome_decision" && event.accepted === true);
}

function successfulMutations(events: AuditEvent[]): Array<{ tool: string; index: number }> {
  const tools = ["write", "delete", "mkdir", "move"] as const;
  const results: Array<{ tool: string; index: number }> = [];
  events.forEach((event, index) => {
    if (event.type !== "tool_result" || event.is_error !== false || typeof event.tool !== "string") {
      return;
    }
    if (!tools.includes(event.tool as (typeof tools)[number])) {
      return;
    }
    results.push({ tool: event.tool, index });
  });
  return results;
}

function evaluateMutationGateEvidence(events: AuditEvent[]): { ok: boolean; reason: string; summary?: string } {
  const mutations = successfulMutations(events);
  if (mutations.length === 0) {
    return { ok: true, reason: "no successful mutations occurred", summary: "no successful mutations occurred" };
  }

  const missing: string[] = [];
  for (const mutation of mutations) {
    const gate = mutationGateForMutation(events, mutation.index, mutation.tool);
    if (!gate || gate.allowed !== true || gate.state !== "OUTCOME_OK") {
      missing.push(mutation.tool);
    }
  }

  if (missing.length > 0) {
    return {
      ok: false,
      reason: `successful mutation(s) missing same-attempt mutation_gate evidence: ${missing.join(", ")}`,
    };
  }

  return {
    ok: true,
    reason: "successful mutations have same-attempt mutation_gate evidence",
    summary: "successful mutations have same-attempt mutation_gate evidence",
  };
}

function mutationGateForMutation(
  events: AuditEvent[],
  mutationResultIndex: number,
  tool: string,
): AuditEvent | undefined {
  const callIndex = latestToolCallIndex(events, mutationResultIndex, tool);
  if (callIndex < 0) {
    return undefined;
  }
  return events.slice(callIndex + 1, mutationResultIndex).find((event) => event.type === "mutation_gate" && event.tool === tool);
}

function latestToolCallIndex(events: AuditEvent[], beforeIndex: number, tool: string): number {
  for (let index = beforeIndex - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) {
      continue;
    }
    if (event.type === "tool_call" && event.tool === tool) {
      return index;
    }
  }
  return -1;
}

function autoCompletionEvidence(
  id: ChecklistId,
  outcome: AnswerOutcome,
  outcomeDecision: AuditEvent | undefined,
  mutationEvidence: { ok: boolean; reason: string; summary?: string },
): string | undefined {
  switch (id) {
    case "outcome-decision":
      return outcomeDecision ? "outcome decision recorded" : "answer-only non-mutation path";
    case "implementation-gates":
      return mutationEvidence.summary;
    case "pre-answer-checklist":
      return "final answer validation";
    default:
      return undefined;
  }
}
