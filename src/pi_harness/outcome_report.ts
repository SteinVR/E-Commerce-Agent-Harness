import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ensureDir, writeJson } from "../shared/fs.js";
import { type AuditValidationResult } from "./audit_validator.js";
import { type TrialResult } from "./bitgn_proxy_client.js";
import { type HarnessConfig } from "./config.js";
import { type TrialRunOutcome } from "./session_runner.js";
import {
  type ScheduledJobFinal,
  type SchedulerAttemptAttribution,
  type SchedulerEvent,
} from "./session_scheduler.js";
import { trialClosureBlocker } from "./trial_lifecycle.js";

export type ScoredTrialOutcome = TrialRunOutcome & {
  score?: number;
  scoreAvailable: boolean;
  scoreDetail: string[];
  state: number;
  attempt?: number;
  retryReasons?: string[];
  profileAttempts?: SchedulerAttemptAttribution[];
};

export type ReportedTrialOutcome = TrialRunOutcome & {
  score?: number;
  scoreAvailable?: boolean;
  scoreDetail?: string[];
  state?: number;
  attempt?: number;
  retryReasons?: string[];
  profileAttempts?: SchedulerAttemptAttribution[];
  closed: boolean;
  closureSkippedReason?: string;
};

export type PlaygroundSuiteOutcome = TrialRunOutcome | ScoredTrialOutcome;

type OutcomeSummary = {
  total: number;
  closed: number;
  left_open: number;
  answered: number;
  audit_ok: number;
  errors: number;
  closure_skipped: number;
  score: number;
  score_text: string;
};

export function reportedOutcomesFromFinals(finals: Array<ScheduledJobFinal<PlaygroundSuiteOutcome>>): ReportedTrialOutcome[] {
  return finals.flatMap((final) => (final.value ? [reportedOutcomeFromFinal(final.value, final)] : []));
}

export function reportedOutcomeFromFinal<T extends TrialRunOutcome>(
  outcome: T,
  final: ScheduledJobFinal<unknown>,
  closureReason?: string,
): ReportedTrialOutcome {
  const attributed = attachSchedulerAttribution(outcome, final);
  if (isScoredTrialOutcome(attributed)) {
    return {
      ...attributed,
      closed: true,
    };
  }
  const reason = closureReason ?? final.error ?? trialClosureBlocker(attributed) ?? "not_scored";
  return {
    ...attributed,
    closed: false,
    closureSkippedReason: reason,
  };
}

export function isScoredTrialOutcome(outcome: TrialRunOutcome): outcome is ScoredTrialOutcome {
  const candidate = outcome as Partial<ScoredTrialOutcome>;
  return typeof candidate.scoreAvailable === "boolean" && Array.isArray(candidate.scoreDetail) && typeof candidate.state === "number";
}

export function attachSchedulerAttribution<T extends TrialRunOutcome>(
  outcome: T,
  final: ScheduledJobFinal<unknown>,
): T & {
  attempt: number;
  retryReasons: string[];
  profileAttempts: SchedulerAttemptAttribution[];
} {
  return {
    ...outcome,
    attempt: final.attempts,
    retryReasons: final.retryReasons,
    profileAttempts: final.profileAttempts,
  };
}

export async function writeOutcomeReport(
  config: HarnessConfig,
  reportId: string,
  runName: string,
  mode: "session" | "playground-suite",
  outcomes: ReportedTrialOutcome[],
  schedulerEvents: SchedulerEvent[] = [],
): Promise<void> {
  const reportDir = join(config.logsDir, "sessions");
  await ensureDir(reportDir);
  const jsonPath = join(reportDir, `${reportId}.json`);
  const tsvPath = join(reportDir, `${reportId}.tsv`);
  await writeJson(jsonPath, {
    report_id: reportId,
    run_name: runName,
    mode,
    timestamp: new Date().toISOString(),
    summary: summarizeOutcomes(outcomes),
    scheduler_events: schedulerEvents,
    outcomes,
  });
  const rows = [
    "task_id\ttrial_id\tprofile\tattempt\tretry_reasons\tscore\tscore_available\tstate\tanswered\taudit_ok\terror\taudit\tscore_detail\tclosed\tclosure_reason\tsession_id\tsession_file\tprofile_attempts",
  ];
  for (const outcome of outcomes) {
    rows.push(
      [
        outcome.taskId,
        outcome.trialId,
        outcome.profileId,
        String(outcome.attempt ?? 1),
        (outcome.retryReasons ?? []).join("|"),
        outcome.score === undefined ? "" : String(outcome.score),
        outcome.scoreAvailable === undefined ? "" : String(outcome.scoreAvailable),
        outcome.state === undefined ? "" : String(outcome.state),
        String(outcome.answered),
        String(outcome.validation.ok),
        (outcome.error ?? "").replace(/\s+/g, " "),
        outcome.auditPath,
        (outcome.scoreDetail ?? []).join(" | ").replace(/\s+/g, " "),
        String(outcome.closed),
        (outcome.closureSkippedReason ?? "").replace(/\s+/g, " "),
        outcome.sessionId ?? "",
        outcome.sessionFile ?? "",
        formatProfileAttempts(outcome.profileAttempts),
      ].join("\t"),
    );
  }
  await writeFile(tsvPath, `${rows.join("\n")}\n`);
  console.log(`session_report: ${jsonPath}`);
  console.log(`session_tsv: ${tsvPath}`);
}

export function formatScoredOutcome(outcome: ScoredTrialOutcome): string {
  const scoreText = outcome.score === undefined ? "hidden" : outcome.score.toFixed(3);
  const errorText = outcome.error ? ` error=${outcome.error}` : "";
  const validationText = outcome.validation.ok ? "audit=ok" : `audit_findings=${outcome.validation.findings.length}`;
  const detail = outcome.scoreDetail.length > 0 ? ` detail=${outcome.scoreDetail.join(" | ")}` : "";
  return `task=${outcome.taskId} trial=${outcome.trialId} profile=${outcome.profileId} score=${scoreText} answered=${outcome.answered} ${validationText} audit=${outcome.auditPath}${errorText}${detail}`;
}

export function formatUnscoredOutcome(outcome: TrialRunOutcome): string {
  const errorText = outcome.error ? ` error=${outcome.error}` : "";
  const closureText = "closureSkippedReason" in outcome && typeof outcome.closureSkippedReason === "string" ? ` closure=${outcome.closureSkippedReason}` : "";
  const validationText = outcome.validation.ok ? "audit=ok" : `audit_findings=${outcome.validation.findings.length}`;
  return `task=${outcome.taskId} trial=${outcome.trialId} profile=${outcome.profileId} score=not_closed answered=${outcome.answered} ${validationText} audit=${outcome.auditPath}${errorText}${closureText}`;
}

export function formatScoreSummary(outcomes: ReportedTrialOutcome[]): string {
  const summary = summarizeOutcomes(outcomes);
  return `score_summary: ${summary.score_text} closed=${summary.closed}/${summary.total} left_open=${summary.left_open} answered=${summary.answered}/${summary.total} audit_ok=${summary.audit_ok}/${summary.total} errors=${summary.errors}`;
}

export function summarizeOutcomes(outcomes: ReportedTrialOutcome[]): OutcomeSummary {
  const score = outcomes.reduce((sum, outcome) => sum + (outcome.score ?? 0), 0);
  const closed = outcomes.filter((outcome) => outcome.closed).length;
  return {
    total: outcomes.length,
    closed,
    left_open: outcomes.length - closed,
    answered: outcomes.filter((outcome) => outcome.answered).length,
    audit_ok: outcomes.filter((outcome) => outcome.validation.ok).length,
    errors: outcomes.filter((outcome) => outcome.error).length,
    closure_skipped: outcomes.filter((outcome) => outcome.closureSkippedReason).length,
    score,
    score_text: `${score.toFixed(3)}/${outcomes.length}`,
  };
}

export function withTrialResult(outcome: TrialRunOutcome, result: TrialResult): ScoredTrialOutcome {
  const score = scoreFromResult(result);
  return {
    ...outcome,
    validation: validationWithTrialResult(outcome, result),
    ...(score === undefined ? {} : { score }),
    scoreAvailable: result.score_available ?? score !== undefined,
    scoreDetail: result.score_detail,
    state: result.state,
  };
}

export async function appendTrialResult(outcome: TrialRunOutcome, result: TrialResult): Promise<void> {
  await appendFile(
    outcome.auditPath,
    `${JSON.stringify({
      timestamp: new Date().toISOString(),
      type: "trial_result",
      score_available: result.score_available ?? scoreFromResult(result) !== undefined,
      score: result.score,
      score_detail: result.score_detail,
      state: result.state,
    })}\n`,
  );
}

export async function appendTrialClosureSkipped(outcome: TrialRunOutcome, reason: string): Promise<void> {
  await appendFile(
    outcome.auditPath,
    `${JSON.stringify({
      timestamp: new Date().toISOString(),
      type: "trial_closure_skipped",
      reason,
      trial_id: outcome.trialId,
      task_id: outcome.taskId,
      answered: outcome.answered,
      audit_ok: outcome.validation.ok,
      error: outcome.error,
    })}\n`,
  );
}

function scoreFromResult(result: { score: number; score_available?: boolean }): number | undefined {
  if (result.score_available === false) {
    return undefined;
  }
  if (Number.isFinite(result.score)) {
    return result.score;
  }
  return undefined;
}

function validationWithTrialResult(outcome: TrialRunOutcome, result: TrialResult): AuditValidationResult {
  if (outcome.answered || outcome.validation.findings.some((finding) => finding.code === "missing_answer")) {
    return outcome.validation;
  }
  const noAnswerDetail = result.score_detail.some((detail) => /no answer/i.test(detail));
  if (!noAnswerDetail) {
    return outcome.validation;
  }
  return {
    ok: false,
    findings: [
      ...outcome.validation.findings,
      { severity: "P2", code: "missing_answer", message: "trial ended without native answer tool call" },
    ],
  };
}

function formatProfileAttempts(attempts: SchedulerAttemptAttribution[] | undefined): string {
  return (attempts ?? [])
    .map((attempt) => {
      const retry = attempt.retry ? `:${attempt.retryReason ?? "retry"}` : "";
      return `${attempt.attempt}:${attempt.profileId}${retry}`;
    })
    .join("|")
    .replace(/\s+/g, " ");
}
