import { appendFile, lstat, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

import { ensureDir, writeJson } from "../shared/fs.js";
import { type AuditValidationResult } from "./audit_validator.js";
import { type TrialResult } from "./bitgn_proxy_client.js";
import { type HarnessConfig } from "./config.js";
import { DEFAULT_HARNESS_MODE, type HarnessMode } from "./harness_mode.js";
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

export type SessionSmokeOutcome = TrialRunOutcome | ScoredTrialOutcome;

export type OutcomeSummary = {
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

export type OutcomeReportDocument = {
  report_id: string;
  run_name: string;
  mode: "session" | "session-smoke";
  harness_mode: HarnessMode;
  timestamp: string;
  summary: OutcomeSummary;
  scheduler_events: SchedulerEvent[];
  outcomes: ReportedTrialOutcome[];
};

type RunManifest = {
  report_id: string;
  run_name: string;
  mode: "session" | "session-smoke";
  harness_mode: HarnessMode;
  timestamp: string;
  legacy_report_path: string;
  legacy_tsv_path: string;
  summary_path: string;
  outcomes_path: string;
  scheduler_path: string;
  blockers_path: string;
  tasks_dir: string;
  task_count: number;
  attempt_count: number;
};

type AttemptSummary = {
  attempt: number;
  profile_id: string;
  retry: boolean;
  retry_reason?: string;
  kind: string;
  answered?: boolean;
  audit_ok?: boolean;
  error?: string;
  audit_path: string;
  attempt_dir: string;
  artifact_links_path: string;
  trace_slim_path: string;
};

type TaskSummary = {
  task_id: string;
  trial_id: string;
  final_status: "closed" | "left_open" | "recovered";
  profile_id: string;
  answered: boolean;
  audit_ok: boolean;
  closed: boolean;
  post_run_recovered?: boolean;
  closure_skipped_reason?: string;
  error?: string;
  score?: number;
  score_available?: boolean;
  state?: number;
  score_detail: string[];
  latest_audit_path: string;
  latest_session_id?: string;
  latest_session_file?: string;
  attempts: AttemptSummary[];
};

type AttemptLogInput = {
  attempt: number;
  profileId: string;
  retry: boolean;
  retryReason?: string;
  auditPath: string;
  kind?: string;
  dirName?: string;
};

type AttemptStatus = {
  answered?: boolean;
  auditOk?: boolean;
  error?: string;
};

export type ProgressSnapshot = {
  total: number;
  completed: number;
  running: number;
  queued: number;
  retries: number;
  score: number;
  avgElapsedMs?: number;
  etaMs?: number;
};

export class OutcomeProgressTracker {
  private total: number;
  private readonly startedAtMs: number;
  private readonly activeJobIds = new Set<string>();
  private readonly completedJobIds = new Set<string>();
  private retries = 0;
  private score = 0;
  private elapsedTotalMs = 0;
  private elapsedCount = 0;

  constructor(total: number, startedAtMs = Date.now()) {
    this.total = total;
    this.startedAtMs = startedAtMs;
  }

  observeSchedulerEvent(event: SchedulerEvent): void {
    if (event.type === "scheduler_queue_created") {
      this.total = event.job_count;
      return;
    }
    if (event.type === "scheduler_job_assigned" && !this.completedJobIds.has(event.job_id)) {
      this.activeJobIds.add(event.job_id);
      return;
    }
    if (event.type === "scheduler_job_retry") {
      this.retries += 1;
    }
  }

  recordFinal(final: ScheduledJobFinal<unknown>, outcome: ReportedTrialOutcome | undefined): void {
    if (this.completedJobIds.has(final.jobId)) {
      return;
    }
    this.completedJobIds.add(final.jobId);
    this.activeJobIds.delete(final.jobId);
    this.score += outcome?.score ?? 0;
    if (outcome && Number.isFinite(outcome.elapsedMs)) {
      this.elapsedTotalMs += outcome.elapsedMs;
      this.elapsedCount += 1;
    }
  }

  snapshot(nowMs = Date.now()): ProgressSnapshot {
    const completed = this.completedJobIds.size;
    const remaining = Math.max(0, this.total - completed);
    const wallElapsedMs = Math.max(0, nowMs - this.startedAtMs);
    return {
      total: this.total,
      completed,
      running: this.activeJobIds.size,
      queued: Math.max(0, this.total - completed - this.activeJobIds.size),
      retries: this.retries,
      score: this.score,
      ...(this.elapsedCount > 0 ? { avgElapsedMs: this.elapsedTotalMs / this.elapsedCount } : {}),
      ...(completed > 0 && remaining > 0 ? { etaMs: (wallElapsedMs / completed) * remaining } : {}),
      ...(completed >= this.total ? { etaMs: 0 } : {}),
    };
  }
}

export function reportedOutcomesFromFinals(finals: Array<ScheduledJobFinal<SessionSmokeOutcome>>): ReportedTrialOutcome[] {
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
  mode: "session" | "session-smoke",
  outcomes: ReportedTrialOutcome[],
  schedulerEvents: SchedulerEvent[] = [],
  harnessMode: HarnessMode = DEFAULT_HARNESS_MODE,
): Promise<void> {
  const reportDir = join(config.logsDir, "sessions");
  await ensureDir(reportDir);
  const jsonPath = join(reportDir, `${reportId}.json`);
  const tsvPath = join(reportDir, `${reportId}.tsv`);
  const timestamp = new Date().toISOString();
  const summary = summarizeOutcomes(outcomes);
  const report: OutcomeReportDocument = {
    report_id: reportId,
    run_name: runName,
    mode,
    harness_mode: harnessMode,
    timestamp,
    summary,
    scheduler_events: schedulerEvents,
    outcomes,
  };
  await writeJson(jsonPath, {
    ...report,
  });
  await writeFile(tsvPath, formatOutcomesTsv(outcomes));
  await writeRunCentricReportDocument(config, report, {
    legacyJsonPath: jsonPath,
    legacyTsvPath: tsvPath,
  });
  console.log(`session_report: ${jsonPath}`);
  console.log(`session_tsv: ${tsvPath}`);
  console.log(`run_log: ${join(config.logsDir, "runs", reportId, "manifest.json")}`);
}

export async function writeRunCentricReportDocument(
  config: HarnessConfig,
  report: OutcomeReportDocument,
  legacyPaths?: { legacyJsonPath?: string | undefined; legacyTsvPath?: string | undefined },
): Promise<void> {
  await writeRunCentricReport({
    config,
    report,
    reportId: report.report_id,
    runName: report.run_name,
    mode: report.mode,
    harnessMode: report.harness_mode,
    timestamp: report.timestamp,
    summary: report.summary,
    legacyJsonPath: legacyPaths?.legacyJsonPath ?? join(config.logsDir, "sessions", `${report.report_id}.json`),
    legacyTsvPath: legacyPaths?.legacyTsvPath ?? join(config.logsDir, "sessions", `${report.report_id}.tsv`),
    outcomes: report.outcomes,
    schedulerEvents: report.scheduler_events,
  });
}

export function formatScoredOutcome(outcome: ScoredTrialOutcome): string {
  const scoreText = outcome.score === undefined ? "hidden" : outcome.score.toFixed(3);
  const errorText = outcome.error ? ` error=${outcome.error}` : "";
  const validationText = outcome.validation.ok ? "audit=ok" : `audit_findings=${outcome.validation.findings.length}`;
  const detail = outcome.scoreDetail.length > 0 ? ` detail=${outcome.scoreDetail.join(" | ")}` : "";
  return `task=${outcome.taskId} profile=${outcome.profileId} score=${scoreText} answered=${outcome.answered} elapsed=${formatElapsedMs(outcome.elapsedMs)} ${validationText}${errorText}${detail}`;
}

export function formatUnscoredOutcome(outcome: TrialRunOutcome): string {
  const errorText = outcome.error ? ` error=${outcome.error}` : "";
  const closureText = "closureSkippedReason" in outcome && typeof outcome.closureSkippedReason === "string" ? ` closure=${outcome.closureSkippedReason}` : "";
  const validationText = outcome.validation.ok ? "audit=ok" : `audit_findings=${outcome.validation.findings.length}`;
  return `task=${outcome.taskId} profile=${outcome.profileId} score=not_closed answered=${outcome.answered} elapsed=${formatElapsedMs(outcome.elapsedMs)} ${validationText}${errorText}${closureText}`;
}

export function formatScoreSummary(outcomes: ReportedTrialOutcome[]): string {
  const summary = summarizeOutcomes(outcomes);
  return `score_summary: ${summary.score_text} closed=${summary.closed}/${summary.total} left_open=${summary.left_open} answered=${summary.answered}/${summary.total} audit_ok=${summary.audit_ok}/${summary.total} errors=${summary.errors}`;
}

export function formatProgressSnapshot(snapshot: ProgressSnapshot): string {
  const avgText = snapshot.avgElapsedMs === undefined ? "n/a" : formatElapsedMs(snapshot.avgElapsedMs);
  const etaText = snapshot.etaMs === undefined ? "n/a" : formatEtaMs(snapshot.etaMs);
  return `progress ${snapshot.completed}/${snapshot.total} score=${snapshot.score.toFixed(3)} running=${snapshot.running} queued=${snapshot.queued} retries=${snapshot.retries} avg=${avgText} eta=${etaText}`;
}

export function formatElapsedMs(elapsedMs: number): string {
  const safeMs = Math.max(0, Math.round(elapsedMs));
  if (safeMs < 1000) {
    return `${safeMs}ms`;
  }
  const totalSeconds = Math.round(safeMs / 1000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  if (hours > 0) {
    return `${hours}h${padTwo(minutes)}m${padTwo(seconds)}s`;
  }
  if (minutes > 0) {
    return `${minutes}m${padTwo(seconds)}s`;
  }
  return `${totalSeconds}s`;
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

function formatOutcomesTsv(outcomes: ReportedTrialOutcome[]): string {
  const rows = [
    "task_id\ttrial_id\tharness_mode\tprofile\tattempt\tretry_reasons\tscore\tscore_available\tstate\tanswered\taudit_ok\terror\taudit\tscore_detail\tclosed\tclosure_reason\tsession_id\tsession_file\tprofile_attempts",
  ];
  for (const outcome of outcomes) {
    rows.push(
      [
        outcome.taskId,
        outcome.trialId,
        outcome.harnessMode,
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
  return `${rows.join("\n")}\n`;
}

async function writeRunCentricReport(input: {
  config: HarnessConfig;
  report: unknown;
  reportId: string;
  runName: string;
  mode: "session" | "session-smoke";
  harnessMode: HarnessMode;
  timestamp: string;
  summary: OutcomeSummary;
  legacyJsonPath: string;
  legacyTsvPath: string;
  outcomes: ReportedTrialOutcome[];
  schedulerEvents: SchedulerEvent[];
}): Promise<void> {
  const runDir = join(input.config.logsDir, "runs", safePathSegment(input.reportId));
  const tasksDir = join(runDir, "tasks");
  await rm(runDir, { recursive: true, force: true });
  await ensureDir(tasksDir);

  await writeJson(join(runDir, "report.json"), input.report);
  await writeJson(join(runDir, "summary.json"), input.summary);
  await writeFile(join(runDir, "outcomes.tsv"), formatOutcomesTsv(input.outcomes));
  await writeFile(join(runDir, "scheduler.jsonl"), input.schedulerEvents.map((event) => JSON.stringify(event)).join("\n") + "\n");

  const taskSummaries: TaskSummary[] = [];
  for (const outcome of input.outcomes) {
    taskSummaries.push(await writeTaskRunLog(input.config, input.reportId, tasksDir, outcome));
  }
  const taskSummaryById = new Map(taskSummaries.map((task) => [task.task_id, task]));
  const blockers = input.outcomes
    .filter((outcome) => !outcome.closed || !outcome.answered || !outcome.validation.ok || outcome.error)
    .map((outcome) => {
      const task = taskSummaryById.get(outcome.taskId);
      return {
        task_id: outcome.taskId,
        trial_id: outcome.trialId,
        final_status: task?.final_status ?? (outcome.closed ? "closed" : "left_open"),
        post_run_recovered: task?.post_run_recovered === true,
        closed: outcome.closed,
        answered: outcome.answered,
        audit_ok: outcome.validation.ok,
        closure_skipped_reason: outcome.closureSkippedReason,
        error: outcome.error,
        audit_path: outcome.auditPath,
      };
    });
  await writeJson(join(runDir, "blockers.json"), blockers);

  const manifest: RunManifest = {
    report_id: input.reportId,
    run_name: input.runName,
    mode: input.mode,
    harness_mode: input.harnessMode,
    timestamp: input.timestamp,
    legacy_report_path: input.legacyJsonPath,
    legacy_tsv_path: input.legacyTsvPath,
    summary_path: join(runDir, "summary.json"),
    outcomes_path: join(runDir, "outcomes.tsv"),
    scheduler_path: join(runDir, "scheduler.jsonl"),
    blockers_path: join(runDir, "blockers.json"),
    tasks_dir: tasksDir,
    task_count: input.outcomes.length,
    attempt_count: taskSummaries.reduce((sum, task) => sum + task.attempts.length, 0),
  };
  await writeJson(join(runDir, "manifest.json"), manifest);
}

async function writeTaskRunLog(config: HarnessConfig, reportId: string, tasksDir: string, outcome: ReportedTrialOutcome): Promise<TaskSummary> {
  const taskDir = join(tasksDir, safePathSegment(outcome.taskId));
  await ensureDir(taskDir);
  const outcomeAttempts = attemptsForOutcome(outcome);
  const attempts = [
    ...outcomeAttempts,
    ...(await discoverRecoveryAttempts(
      config.runtimeLogsDir,
      reportId,
      outcome.taskId,
      new Set(outcomeAttempts.map((attempt) => attempt.auditPath)),
    )),
  ];
  const summaries: AttemptSummary[] = [];
  for (const attempt of attempts) {
    const attemptDir = join(taskDir, attempt.dirName ?? `attempt-${attempt.attempt}`);
    await ensureDir(attemptDir);
    const artifactLinksPath = join(attemptDir, "artifact-links.json");
    const traceSlimPath = join(attemptDir, "trace.slim.jsonl");
    await writeArtifactLinks(attemptDir, attempt.auditPath);
    await writeSlimTrace(attempt.auditPath, traceSlimPath);
    const status = await readAttemptStatus(attempt.auditPath);
    summaries.push({
      attempt: attempt.attempt,
      profile_id: attempt.profileId,
      retry: attempt.retry,
      ...(attempt.retryReason ? { retry_reason: attempt.retryReason } : {}),
      kind: attempt.kind ?? attemptKind(attempt.auditPath),
      ...(status.answered === undefined ? {} : { answered: status.answered }),
      ...(status.auditOk === undefined ? {} : { audit_ok: status.auditOk }),
      ...(status.error ? { error: status.error } : {}),
      audit_path: attempt.auditPath,
      attempt_dir: attemptDir,
      artifact_links_path: artifactLinksPath,
      trace_slim_path: traceSlimPath,
    });
  }
  const postRunRecovered = !outcome.closed && summaries.some((attempt) => attempt.kind === "recovery" && attempt.answered && attempt.audit_ok);
  const taskSummary: TaskSummary = {
    task_id: outcome.taskId,
    trial_id: outcome.trialId,
    final_status: outcome.closed ? "closed" : postRunRecovered ? "recovered" : "left_open",
    profile_id: outcome.profileId,
    answered: outcome.answered,
    audit_ok: outcome.validation.ok,
    closed: outcome.closed,
    ...(postRunRecovered ? { post_run_recovered: true } : {}),
    ...(outcome.closureSkippedReason ? { closure_skipped_reason: outcome.closureSkippedReason } : {}),
    ...(outcome.error ? { error: outcome.error } : {}),
    ...(outcome.score === undefined ? {} : { score: outcome.score }),
    ...(outcome.scoreAvailable === undefined ? {} : { score_available: outcome.scoreAvailable }),
    ...(outcome.state === undefined ? {} : { state: outcome.state }),
    score_detail: outcome.scoreDetail ?? [],
    latest_audit_path: outcome.auditPath,
    ...(outcome.sessionId ? { latest_session_id: outcome.sessionId } : {}),
    ...(outcome.sessionFile ? { latest_session_file: outcome.sessionFile } : {}),
    attempts: summaries,
  };
  await writeJson(join(taskDir, "task-summary.json"), taskSummary);
  return taskSummary;
}

function attemptsForOutcome(outcome: ReportedTrialOutcome): AttemptLogInput[] {
  const attempts = (outcome.profileAttempts ?? []).flatMap((attempt) =>
    attempt.auditPath
      ? [
          {
            ...attempt,
            auditPath: attempt.auditPath,
          },
        ]
      : [],
  );
  if (attempts.length > 0) {
    return attempts.map((attempt) => ({
      attempt: attempt.attempt,
      profileId: attempt.profileId,
      retry: attempt.retry,
      ...(attempt.retryReason ? { retryReason: attempt.retryReason } : {}),
      auditPath: attempt.auditPath,
      kind: attemptKind(attempt.auditPath),
    }));
  }
  return [
    {
      attempt: outcome.attempt ?? 1,
      profileId: outcome.profileId,
      retry: false,
      auditPath: outcome.auditPath,
      kind: attemptKind(outcome.auditPath),
    },
  ];
}

async function discoverRecoveryAttempts(
  runtimeLogsDir: string,
  reportId: string,
  taskId: string,
  knownAuditPaths: Set<string>,
): Promise<AttemptLogInput[]> {
  const entries = await readdir(runtimeLogsDir, { withFileTypes: true }).catch(() => []);
  const recoveryMarker = `_recovery_${reportId}_${taskId}_`;
  const matches = entries
    .filter((entry) => entry.isDirectory() && entry.name.includes(recoveryMarker))
    .map((entry) => entry.name)
    .sort();
  const attempts: AttemptLogInput[] = [];
  for (const name of matches) {
    const auditPath = join(runtimeLogsDir, name, "audit.jsonl");
    if (knownAuditPaths.has(auditPath)) {
      continue;
    }
    const attempt = attempts.length + 1;
    attempts.push({
      attempt,
      profileId: profileIdFromRecoveryDir(name, taskId) ?? "unknown",
      retry: false,
      auditPath,
      kind: "recovery",
      dirName: `recovery-${attempt}`,
    });
  }
  return attempts;
}

function profileIdFromRecoveryDir(name: string, taskId: string): string | undefined {
  const marker = `_${taskId}_`;
  const markerIndex = name.indexOf(marker);
  if (markerIndex < 0) {
    return undefined;
  }
  return name
    .slice(markerIndex + marker.length)
    .split("_")
    .find((part) => /^pi-\d+$/.test(part));
}

async function readAttemptStatus(auditPath: string): Promise<AttemptStatus> {
  const text = await readFile(auditPath, "utf8").catch(() => "");
  const events = text
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
  const auditValidation = [...events].reverse().find((event) => event.type === "audit_validation");
  const trialError = [...events].reverse().find((event) => event.type === "trial_error");
  const providerError = [...events].reverse().find(
    (event) => event.type === "message_end" && event.role === "assistant" && event.stopReason === "error",
  );
  const auditOk = auditValidation ? validationOk(auditValidation) : undefined;
  const error = stringField(trialError, "error") ?? stringField(providerError, "errorMessage");
  const answered = events.some(
    (event) =>
      event.type === "tool_result" &&
      event.tool === "answer" &&
      typeof detailField(event, "outcome") === "string" &&
      (detailField(event, "outcome") as string).startsWith("OUTCOME_"),
  );
  return {
    answered: answered || /Answer submitted: outcome=OUTCOME_/.test(text),
    ...(typeof auditOk === "boolean" ? { auditOk } : {}),
    ...(error ? { error } : {}),
  };
}

async function writeArtifactLinks(attemptDir: string, auditPath: string): Promise<void> {
  const artifactDir = dirname(auditPath);
  const names = await readdir(artifactDir).catch(() => []);
  const artifacts = names
    .filter((name) => name !== "audit.jsonl")
    .map((name) => ({
      name,
      source_path: join(artifactDir, name),
      link_path: join(attemptDir, normalizedArtifactName(name)),
    }));
  const links = [
    {
      name: "audit.jsonl",
      source_path: auditPath,
      link_path: join(attemptDir, "audit.jsonl"),
    },
    ...artifacts,
  ];
  for (const link of links) {
    await linkArtifact(link.source_path, link.link_path);
  }
  await writeJson(join(attemptDir, "artifact-links.json"), links);
}

async function linkArtifact(sourcePath: string, linkPath: string): Promise<void> {
  try {
    await lstat(sourcePath);
  } catch {
    return;
  }
  await rm(linkPath, { force: true });
  try {
    await symlink(relative(dirname(linkPath), sourcePath), linkPath);
  } catch {
    await writeJson(`${linkPath}.link.json`, { source_path: sourcePath });
  }
}

async function writeSlimTrace(auditPath: string, tracePath: string): Promise<void> {
  const text = await readFile(auditPath, "utf8").catch(() => "");
  const lines = text
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return slimAuditEvent(JSON.parse(line) as Record<string, unknown>);
      } catch {
        return [];
      }
    });
  await writeFile(tracePath, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
}

function slimAuditEvent(event: Record<string, unknown>): Record<string, unknown>[] {
  const type = typeof event.type === "string" ? event.type : "";
  if (!type) {
    return [];
  }
  if (type === "tool_call" || type === "tool_result") {
    return [
      compactObject({
        timestamp: event.timestamp,
        type,
        tool: event.tool,
        path: pathFromArgs(event.args),
        is_error: event.is_error,
        duration_ms: event.duration_ms,
        outcome: detailField(event, "outcome"),
      }),
    ];
  }
  if (type === "message_end" || type === "turn_end") {
    return [
      compactObject({
        timestamp: event.timestamp,
        type,
        role: event.role,
        stopReason: event.stopReason,
        errorMessage: event.errorMessage,
        toolResultsCount: event.toolResultsCount,
      }),
    ];
  }
  if (
    [
      "audit_start",
      "trial_start",
      "session_resources",
      "active_tools",
      "agent_end",
      "final_answer_recovery_start",
      "final_answer_recovery_end",
      "side_effect_recovery_start",
      "side_effect_recovery_end",
      "audit_validation",
      "mutation_plan_decision",
      "mutation_plan_gate",
      "mutation_plan_consumed",
      "trial_result",
      "trial_closure_skipped",
      "trial_error",
      "auto_retry_start",
      "auto_retry_end",
      "artifact_saved",
    ].includes(type)
  ) {
    return [
      compactObject({
        timestamp: event.timestamp,
        type,
        run_id: event.run_id,
        trial_id: event.trial_id,
        task_id: event.task_id,
        profile_id: event.profile_id,
        tools: event.tools,
        answered: event.answered,
        audit_ok: event.audit_ok,
        error: event.error,
        reason: event.reason,
        allowed: event.allowed,
        accepted: event.accepted,
        plan_id: event.plan_id,
        operation_index: event.operation_index,
        pending_operations: event.pending_operations,
        validation_ok: validationOk(event),
        findings: validationFindingCodes(event),
        score_available: event.score_available,
        score: event.score,
        state: event.state,
        path: event.path,
      }),
    ];
  }
  return [];
}

function compactObject(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined && value !== ""));
}

function pathFromArgs(args: unknown): unknown {
  if (!args || typeof args !== "object") {
    return undefined;
  }
  const record = args as Record<string, unknown>;
  return record.path ?? record.root ?? record.source ?? record.destination;
}

function detailField(event: Record<string, unknown>, key: string): unknown {
  const details = event.details;
  return details && typeof details === "object" ? (details as Record<string, unknown>)[key] : undefined;
}

function validationOk(event: Record<string, unknown>): unknown {
  const validation = event.validation;
  return validation && typeof validation === "object" ? (validation as Record<string, unknown>).ok : undefined;
}

function validationFindingCodes(event: Record<string, unknown>): string[] | undefined {
  const validation = event.validation;
  if (!validation || typeof validation !== "object") {
    return undefined;
  }
  const findings = (validation as Record<string, unknown>).findings;
  if (!Array.isArray(findings)) {
    return undefined;
  }
  return findings
    .map((finding) => (finding && typeof finding === "object" ? (finding as Record<string, unknown>).code : undefined))
    .filter((code): code is string => typeof code === "string");
}

function stringField(event: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = event?.[key];
  return typeof value === "string" ? value : undefined;
}

function attemptKind(auditPath: string): string {
  const dirName = basename(dirname(auditPath));
  if (dirName.includes("side_effect_recovery")) {
    return "side_effect_recovery";
  }
  if (dirName.includes("recovery")) {
    return "recovery";
  }
  if (dirName.includes("session")) {
    return "session";
  }
  if (dirName.includes("smoke")) {
    return "smoke";
  }
  return "attempt";
}

function normalizedArtifactName(name: string): string {
  if (name.startsWith("workspace_snapshot_")) {
    return "workspace_before.json";
  }
  if (name.startsWith("workspace_after_")) {
    return "workspace_after.json";
  }
  if (name.startsWith("pi_session_state_")) {
    return "pi_session_state.json";
  }
  if (name.startsWith("system_prompt_")) {
    return "system_prompt.json";
  }
  return name;
}

function safePathSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 120);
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

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

function formatEtaMs(etaMs: number): string {
  const safeMs = Math.max(0, Math.round(etaMs));
  if (safeMs < 60_000) {
    return formatElapsedMs(safeMs);
  }
  const totalMinutes = Math.max(1, Math.round(safeMs / 60_000));
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  if (hours > 0) {
    return minutes === 0 ? `${hours}h` : `${hours}h${padTwo(minutes)}m`;
  }
  return `${totalMinutes}m`;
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
