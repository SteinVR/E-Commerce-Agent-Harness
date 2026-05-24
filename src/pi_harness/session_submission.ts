import { type AuditValidationResult } from "./audit_validator.js";
import { classifyFailure, isRedispatchableFailure } from "./profile_rotation.js";

export type SessionSubmissionOutcome = {
  trialId: string;
  taskId: string;
  answered: boolean;
  validation: AuditValidationResult;
  error?: string;
  closed?: boolean;
  closureSkippedReason?: string;
};

export function sessionSubmissionBlockers(expectedTrialIds: string[], outcomes: SessionSubmissionOutcome[]): string[] {
  const outcomeByTrial = new Map(outcomes.map((outcome) => [outcome.trialId, outcome]));
  const blockers: string[] = [];

  for (const trialId of expectedTrialIds) {
    const outcome = outcomeByTrial.get(trialId);
    if (!outcome) {
      blockers.push(`missing_outcome:${trialId}`);
      continue;
    }

    const blocker = outcomeSubmissionBlocker(outcome);
    if (blocker) {
      blockers.push(blocker);
    }
  }

  return blockers;
}

export function assertSessionSubmittable(expectedTrialIds: string[], outcomes: SessionSubmissionOutcome[]): void {
  const blockers = sessionSubmissionBlockers(expectedTrialIds, outcomes);
  if (blockers.length > 0) {
    throw new Error(`session incomplete; not submitting run. blockers=${blockers.slice(0, 12).join(",")}`);
  }
}

function outcomeSubmissionBlocker(outcome: SessionSubmissionOutcome): string | undefined {
  if (outcome.closed === false) {
    return `left_open:${outcome.taskId}:${outcome.trialId}:${outcome.closureSkippedReason ?? "unknown"}`;
  }

  if (outcome.error) {
    const kind = classifyFailure(outcome.error);
    if (isRedispatchableFailure(kind)) {
      return `redispatchable_error:${outcome.taskId}:${outcome.trialId}:${kind}`;
    }
  }

  if (!outcome.answered || outcome.validation.findings.some((finding) => finding.code === "missing_answer")) {
    return `unanswered:${outcome.taskId}:${outcome.trialId}`;
  }

  if (!outcome.validation.ok) {
    const codes = outcome.validation.findings.map((finding) => finding.code).join("|") || "unknown";
    return `audit_failed:${outcome.taskId}:${outcome.trialId}:${codes}`;
  }

  return undefined;
}
