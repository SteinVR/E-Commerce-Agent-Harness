import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ensureDir } from "../shared/fs.js";
import { formatRuntimeLog } from "../shared/logging.js";
import { AuditLogger } from "./audit_log.js";
import { BitgnProxyClient, type TrialInfo } from "./bitgn_proxy_client.js";
import { harnessConfigFromEnv, type HarnessConfig } from "./config.js";
import { classifyFailure, isRedispatchableFailure, profileHasAuth, ProfileRoundRobin, type FailureClass } from "./profile_rotation.js";
import {
  type AgentProfileId,
  OPENAI_CODEX_PROVIDER,
  assertAgentProfileId,
  assertProfileId,
} from "./profile_config.js";
import { runTrialSession, type TrialRunOutcome } from "./session_runner.js";
import { assertSessionSubmittable } from "./session_submission.js";
import { auditEventsHaveSuccessfulAnswer, auditLogHasSuccessfulSideEffect } from "./audit_validator.js";
import { isTrialClosureSafe, trialClosureBlocker } from "./trial_lifecycle.js";
import {
  appendTrialClosureSkipped,
  appendTrialResult,
  formatElapsedMs,
  formatProgressSnapshot,
  formatScoreSummary,
  formatScoredOutcome,
  formatUnscoredOutcome,
  isScoredTrialOutcome,
  OutcomeProgressTracker,
  reportedOutcomeFromFinal,
  reportedOutcomesFromFinals,
  withTrialResult,
  writeOutcomeReport,
  type PlaygroundSuiteOutcome,
  type ReportedTrialOutcome,
  type ScoredTrialOutcome,
} from "./outcome_report.js";
import {
  parseSchedulerParallelOption,
  runScheduledJobs,
  type ScheduledJob,
  type ScheduledJobFinal,
  type SchedulerEvent,
  type SchedulerJobResult,
} from "./session_scheduler.js";

type Command = "benchmark" | "playground" | "playground-suite" | "session" | "submit" | "probe-session" | "profile-health";

type ParsedArgs = {
  command: Command;
  options: Record<string, string | boolean>;
  positionals: string[];
};

type ProfileHealth = {
  profileId: string;
  storedAuth: boolean;
  status: string;
  latestTimestamp?: string | undefined;
  taskId?: string | undefined;
  score?: number | undefined;
  answered?: boolean | undefined;
  auditOk?: boolean | undefined;
  reason?: string | undefined;
  auditPath?: string | undefined;
};

const BOOLEAN_OPTIONS = new Set(["fail-on-unhealthy", "live", "no-submit", "require-healthy-profiles"]);

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  const config = harnessConfigFromEnv();
  await ensureDir(config.runtimeLogsDir);
  await appendRuntimeLog(
    config,
    "INFO",
    `command=${parsed.command} benchmark=${config.benchmarkId} provider=${config.provider} model=${config.model} agents=${config.profiles.join(",")}`,
  );

  switch (parsed.command) {
    case "benchmark":
      await withProxy(config, (proxy) => cmdBenchmark(config, proxy));
      break;
    case "playground":
      await withProxy(config, (proxy) => cmdPlayground(config, proxy, parsed));
      break;
    case "playground-suite":
      await cmdPlaygroundSuite(config, parsed);
      break;
    case "session":
      await cmdSession(config, parsed);
      break;
    case "submit":
      await withProxy(config, (proxy) => cmdSubmit(proxy, parsed));
      break;
    case "probe-session":
      await withProxy(config, (proxy) => cmdProbeSession(config, proxy, parsed));
      break;
    case "profile-health":
      await cmdProfileHealth(config, parsed);
      break;
  }
}

async function withProxy<T>(config: HarnessConfig, fn: (proxy: BitgnProxyClient) => Promise<T>): Promise<T> {
  const proxy = new BitgnProxyClient({
    pythonPath: config.pythonPath,
    scriptPath: config.proxyScriptPath,
    host: config.bitgnHost,
    timeoutMs: config.trialTimeoutMs,
  });
  try {
    await proxy.start();
    return await fn(proxy);
  } finally {
    await proxy.stop();
  }
}

async function cmdBenchmark(config: HarnessConfig, proxy: BitgnProxyClient): Promise<void> {
  const benchmark = await proxy.getBenchmark(config.benchmarkId);
  console.log(`benchmark_id: ${benchmark.benchmark_id}`);
  console.log(`harness_id: ${benchmark.harness_id}`);
  console.log(`policy: ${benchmark.policy}`);
  console.log(`task_count: ${benchmark.tasks.length}`);
  for (const task of benchmark.tasks) {
    console.log(`${task.task_id}\t${task.preview}`);
  }
}

async function cmdPlayground(config: HarnessConfig, proxy: BitgnProxyClient, args: ParsedArgs): Promise<void> {
  const taskId = stringOption(args, "task-id");
  const primaryProfile = optionProfile(args, config.profiles[0], config);
  const profiles = new ProfileRoundRobin([primaryProfile, ...config.profiles.filter((profile) => profile !== primaryProfile)]);
  const outcome = await runPlaygroundTaskWithRetries(config, proxy, taskId, profiles, "playground");
  console.log(isScoredTrialOutcome(outcome) ? formatScoredOutcome(outcome) : formatUnscoredOutcome(outcome));
  if (outcome.error && profiles.isExhausted && isRedispatchableFailure(classifyFailure(outcome.error))) {
    throw new Error(`all profiles exhausted after ${outcome.profileId}: ${outcome.error}`);
  }
}

async function runPlaygroundTaskWithRetries(
  config: HarnessConfig,
  proxy: BitgnProxyClient,
  taskId: string,
  profiles: ProfileRoundRobin,
  label: string,
): Promise<PlaygroundSuiteOutcome> {
  let lastOutcome: TrialRunOutcome | undefined;
  let lastScored: ScoredTrialOutcome | undefined;
  for (let attempt = 1; attempt <= config.maxRetries; attempt += 1) {
    const profileId = profiles.next();
    const trial = await proxy.startPlayground(config.benchmarkId, taskId);
    const outcome = await runOneAttempt(config, proxy, trial, profileId, `${label}_attempt${attempt}`);
    lastOutcome = outcome;
    const unscoredRetryReason = await retryReasonForAttempt(outcome);
    const closureBlocker = trialClosureBlocker(outcome);
    if (closureBlocker) {
      await appendTrialClosureSkipped(outcome, closureBlocker);
      if (unscoredRetryReason) {
        console.log(`retrying task=${taskId} profile=${profileId} reason=${unscoredRetryReason} elapsed=${formatElapsedMs(outcome.elapsedMs)}`);
      } else {
        console.log(`trial_left_open task=${taskId} profile=${profileId} reason=${closureBlocker} elapsed=${formatElapsedMs(outcome.elapsedMs)}`);
      }
      if (outcome.error && isRedispatchableFailure(classifyFailure(outcome.error))) {
        profiles.markExhausted(profileId);
      }
      if (!unscoredRetryReason || profiles.isExhausted || attempt === config.maxRetries) {
        return outcome;
      }
      continue;
    }
    const result = await proxy.endTrial(trial.trial_id);
    await appendTrialResult(outcome, result);
    const scored = withTrialResult(outcome, result);
    lastScored = scored;
    const retryReason = await retryReasonForScoredAttempt(scored);
    if (!retryReason) {
      return scored;
    }
    console.log(`retrying task=${taskId} profile=${profileId} reason=${retryReason} elapsed=${formatElapsedMs(outcome.elapsedMs)}`);
    if (outcome.error && isRedispatchableFailure(classifyFailure(outcome.error))) {
      profiles.markExhausted(profileId);
    }
    if (profiles.isExhausted || attempt === config.maxRetries) {
      return scored;
    }
  }
  return lastScored ?? lastOutcome ?? fail(`playground task did not run: ${taskId}`);
}

async function cmdPlaygroundSuite(config: HarnessConfig, args: ParsedArgs): Promise<void> {
  await requireHealthyProfiles(config, args);
  const parallel = parseSchedulerParallelOption(args.options.parallel);
  const suiteName = optionalStringOption(args, "run-name") ?? `playground-suite-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const taskFilter = new Set(args.positionals);

  await withProxy(config, async (proxy) => {
    const benchmark = await proxy.getBenchmark(config.benchmarkId);
    const benchmarkTaskIds = benchmark.tasks.map((task) => task.task_id);
    const missing = [...taskFilter].filter((taskId) => !benchmarkTaskIds.includes(taskId));
    if (missing.length > 0) {
      throw new Error(`unknown task id(s): ${missing.join(",")}`);
    }
    const taskIds = taskFilter.size > 0 ? benchmarkTaskIds.filter((taskId) => taskFilter.has(taskId)) : benchmarkTaskIds;
    const schedulerEvents: SchedulerEvent[] = [];
    const reportId = `playground_${safeIdentifier(suiteName)}_${Date.now()}`;
    console.log(`playground_suite: ${suiteName}`);
    console.log(`benchmark_id: ${benchmark.benchmark_id}`);
    console.log(`task_count: ${taskIds.length}`);
    console.log(`parallel_sessions: ${Math.max(1, Math.min(parallel, taskIds.length || 1))}`);

    const jobs = taskIds.map((taskId) => createPlaygroundSuiteJob(config, suiteName, taskId));
    const progress = new OutcomeProgressTracker(jobs.length);
    const progressLine = startProgressLine(progress);
    progressLine.render();
    let finals: Array<ScheduledJobFinal<PlaygroundSuiteOutcome>> = [];
    try {
      finals = await runScheduledJobs({
        jobs,
        profiles: config.profiles,
        parallel,
        maxAttempts: config.maxRetries,
        onEvent: (event) => {
          schedulerEvents.push(event);
          progress.observeSchedulerEvent(event);
        },
        onJobFinal: (final) => {
          progress.recordFinal(final, final.value ? reportedOutcomeFromFinal(final.value, final) : undefined);
          progressLine.render();
        },
      });
    } finally {
      progressLine.stop();
    }
    const outcomes = reportedOutcomesFromFinals(finals);

    await writeOutcomeReport(config, reportId, suiteName, "playground-suite", outcomes, schedulerEvents);
    console.log(formatScoreSummary(outcomes));
  });
}

async function cmdSession(config: HarnessConfig, args: ParsedArgs): Promise<void> {
  if (!config.bitgnApiKey) {
    throw new Error("BITGN_API_KEY is required for session mode");
  }
  await requireHealthyProfiles(config, args);
  const parallel = parseSchedulerParallelOption(args.options.parallel);
  const runName = stringOption(args, "run-name");
  const taskFilter = new Set(args.positionals);
  const shouldSubmit = args.options["no-submit"] !== true;
  if (taskFilter.size > 0 && shouldSubmit) {
    throw new Error("session task filters require --no-submit because filtered runs would be submitted incomplete");
  }

  await withProxy(config, async (proxy) => {
    const benchmark = await proxy.getBenchmark(config.benchmarkId);
    const benchmarkTaskIds = benchmark.tasks.map((task) => task.task_id);
    const missing = [...taskFilter].filter((taskId) => !benchmarkTaskIds.includes(taskId));
    if (missing.length > 0) {
      throw new Error(`unknown task id(s): ${missing.join(",")}`);
    }
    const run = await proxy.startRun(config.benchmarkId, runName, config.bitgnApiKey);
    if (benchmarkTaskIds.length !== run.trial_ids.length) {
      throw new Error(
        `benchmark task count ${benchmarkTaskIds.length} does not match run trial count ${run.trial_ids.length}; cannot map task filters`,
      );
    }
    const trialIds = taskFilter.size > 0
      ? run.trial_ids.filter((_trialId, index) => taskFilter.has(benchmarkTaskIds[index]!))
      : run.trial_ids;
    const schedulerEvents: SchedulerEvent[] = [];
    console.log(`run_id: ${run.run_id}`);
    if (taskFilter.size > 0) {
      console.log(`task_filter: ${[...taskFilter].join(",")}`);
      console.log(`filtered_trials: ${trialIds.length}/${run.trial_ids.length}`);
    }
    console.log(`parallel_sessions: ${Math.max(1, Math.min(parallel, trialIds.length || 1))}`);
    if (!shouldSubmit) {
      console.log("submit: disabled (--no-submit)");
    }

    const jobs = trialIds.map((trialId) => createSessionJob(config, run.run_id, trialId));
    const reportedByJobId = new Map<string, ReportedTrialOutcome>();
    const progress = new OutcomeProgressTracker(jobs.length);
    const progressLine = startProgressLine(progress);
    progressLine.render();
    let finals: Array<ScheduledJobFinal<TrialRunOutcome>> = [];
    try {
      finals = await runScheduledJobs({
        jobs,
        profiles: config.profiles,
        parallel,
        maxAttempts: config.maxRetries,
        onEvent: (event) => {
          schedulerEvents.push(event);
          progress.observeSchedulerEvent(event);
        },
        onJobFinal: async (final) => {
          const reported = await scoreSessionFinal(config, final);
          progress.recordFinal(final, reported);
          if (reported) {
            reportedByJobId.set(final.jobId, reported);
            progressLine.log(isScoredTrialOutcome(reported) ? formatScoredOutcome(reported) : formatUnscoredOutcome(reported));
          } else {
            progressLine.render();
          }
        },
      });
    } finally {
      progressLine.stop();
    }
    const allOutcomes = finals.flatMap((final) => {
      const reported = reportedByJobId.get(final.jobId);
      return reported ? [reported] : [];
    });

    await writeOutcomeReport(config, run.run_id, runName, "session", allOutcomes, schedulerEvents);
    if (!shouldSubmit) {
      console.log(`not_submitted: run_id=${run.run_id} reason=no-submit`);
      return;
    }
    assertSessionSubmittable(run.trial_ids, allOutcomes);
    const submit = await proxy.submitRun(run.run_id, false);
    console.log(`submitted: run_id=${submit.run_id} state=${submit.state}`);
  });
}

function createPlaygroundSuiteJob(config: HarnessConfig, suiteName: string, taskId: string): ScheduledJob<PlaygroundSuiteOutcome> {
  return {
    id: taskId,
    label: `playground:${taskId}`,
    async run({ profileId, attempt }) {
      return withProxy(config, async (proxy) => {
        const trial = await proxy.startPlayground(config.benchmarkId, taskId);
        const outcome = await runOneAttempt(config, proxy, trial, profileId, `playground_suite_${suiteName}_attempt${attempt}`);
        const unscoredRetryReason = await retryReasonForAttempt(outcome);
        const closureBlocker = trialClosureBlocker(outcome);
        if (closureBlocker) {
          await appendTrialClosureSkipped(outcome, closureBlocker);
          if (unscoredRetryReason) {
            console.log(`retrying task=${taskId} profile=${profileId} reason=${unscoredRetryReason} elapsed=${formatElapsedMs(outcome.elapsedMs)}`);
          } else {
            console.log(`trial_left_open task=${taskId} profile=${profileId} reason=${closureBlocker} elapsed=${formatElapsedMs(outcome.elapsedMs)}`);
          }
          return schedulerResultForOutcome(outcome, unscoredRetryReason);
        }
        const result = await proxy.endTrial(trial.trial_id);
        await appendTrialResult(outcome, result);
        const scored = withTrialResult(outcome, result);
        const retryReason = retryReasonForScoredAttempt(scored);
        if (retryReason) {
          console.log(`retrying task=${taskId} profile=${profileId} reason=${retryReason} elapsed=${formatElapsedMs(outcome.elapsedMs)}`);
        }
        return schedulerResultForOutcome(scored, retryReason);
      });
    },
  };
}

function createSessionJob(config: HarnessConfig, runId: string, trialId: string): ScheduledJob<TrialRunOutcome> {
  let trial: TrialInfo | undefined;
  let sideEffectRecovery = false;
  let sideEffectRecoveryProfile: AgentProfileId | undefined;
  return {
    id: trialId,
    label: `session:${trialId}`,
    async run({ profileId, attempt }) {
      return withProxy(config, async (proxy) => {
        trial = trial ?? (await proxy.startTrial(trialId));
        const attemptTrial = sideEffectRecovery ? trialWithSideEffectRecoveryInstruction(trial) : trial;
        const attemptProfileId = sideEffectRecoveryProfile ?? profileId;
        const outcome = await runOneAttempt(
          config,
          proxy,
          attemptTrial,
          attemptProfileId,
          `${sideEffectRecovery ? "session_side_effect_recovery" : "session"}_${runId}_attempt${attempt}`,
          sideEffectRecovery,
        );
        const retryReason = await retryReasonForAttempt(outcome, { retryAfterSideEffect: true });
        if (retryReason && (sideEffectRecovery || (await attemptNeedsSideEffectRecovery(outcome)))) {
          sideEffectRecovery = true;
          sideEffectRecoveryProfile = outcome.profileId;
        }
        if (retryReason) {
          console.log(
            `retrying task=${trial.task_id} profile=${outcome.profileId} reason=${retryReason} elapsed=${formatElapsedMs(outcome.elapsedMs)}`,
          );
        }
        return schedulerResultForOutcome(outcome, retryReason, {
          retryProfileId: sideEffectRecovery ? sideEffectRecoveryProfile : undefined,
        });
      });
    },
  };
}

function trialWithSideEffectRecoveryInstruction(trial: TrialInfo): TrialInfo {
  return {
    ...trial,
    instruction: `${trial.instruction}

SIDE-EFFECT RECOVERY:
A previous attempt in this same trial changed task workspace data but did not submit a final answer.
This retry is pinned to the same profile that made those changes.
Inspect the existing workspace state first. Do not repeat mutations that are already present.
If the task is already satisfied, complete the required self-review and call answer exactly once with OUTCOME_OK and explicit refs.
If the task is not yet satisfied, continue only the missing work from the current workspace state, then self-review and call answer exactly once.`,
  };
}

function schedulerResultForOutcome<T extends TrialRunOutcome>(
  outcome: T,
  retryReason: string | undefined,
  options: { retryProfileId?: AgentProfileId | undefined } = {},
): SchedulerJobResult<T> {
  return {
    value: outcome,
    ...(retryReason ? { retryReason, failureClass: failureClassForRetry(outcome, retryReason) } : {}),
    ...(retryReason && options.retryProfileId ? { retryProfileId: options.retryProfileId } : {}),
    auditPath: outcome.auditPath,
    trialId: outcome.trialId,
    taskId: outcome.taskId,
  };
}

function failureClassForRetry(outcome: TrialRunOutcome, retryReason: string): FailureClass {
  if (outcome.error) {
    return classifyFailure(outcome.error);
  }
  if (retryReason === "auth" || retryReason === "quota" || retryReason === "stall" || retryReason === "runtime") {
    return retryReason;
  }
  return "task";
}

async function scoreSessionFinal(
  config: HarnessConfig,
  final: ScheduledJobFinal<TrialRunOutcome>,
): Promise<ReportedTrialOutcome | undefined> {
  const outcome = final.value;
  if (!outcome) {
    return undefined;
  }
  const closureBlocker = final.completed ? trialClosureBlocker(outcome) : final.error ?? "scheduler_failed";
  if (closureBlocker || !isTrialClosureSafe(outcome)) {
    const reason = closureBlocker || "unsafe_to_close";
    await appendTrialClosureSkipped(outcome, reason);
    return reportedOutcomeFromFinal(outcome, final, reason);
  }
  const scored = await withProxy(config, async (proxy) => {
    const result = await proxy.endTrial(outcome.trialId);
    await appendTrialResult(outcome, result);
    return withTrialResult(outcome, result);
  });
  return reportedOutcomeFromFinal(scored, final);
}

async function cmdSubmit(proxy: BitgnProxyClient, args: ParsedArgs): Promise<void> {
  const runId = stringOption(args, "run-id");
  const result = await proxy.submitRun(runId, false);
  console.log(`run_id: ${result.run_id}`);
  console.log(`state: ${result.state}`);
}

async function cmdProbeSession(config: HarnessConfig, proxy: BitgnProxyClient, args: ParsedArgs): Promise<void> {
  const profileId = optionProfile(args, config.profiles[0], config);
  const live = args.options.live === true;
  const audit = new AuditLogger(config.runtimeLogsDir, `probe_${profileId}`);
  await audit.init();
  if (!live) {
    await audit.event({ type: "probe_dry_run", profile_id: profileId, note: "live model call skipped" });
    console.log(`probe_audit: ${audit.jsonlPath}`);
    return;
  }
  await audit.event({ type: "probe_live_rejected", profile_id: profileId, reason: "live probe requires a real BitGN trial" });
  throw new Error("live probe requires a real trial; use playground for authenticated model-session startup proof");
}

async function cmdProfileHealth(config: HarnessConfig, args: ParsedArgs): Promise<void> {
  const sinceMinutes = parsePositiveOption(args, "since-minutes", 24 * 60);
  const rows = await buildProfileHealthRows(config, sinceMinutes);

  console.log(["profile", "stored_auth", "status", "task", "score", "answered", "audit_ok", "reason", "audit"].join("\t"));
  for (const row of rows) {
    console.log(
      [
        row.profileId,
        String(row.storedAuth),
        row.status,
        row.taskId ?? "",
        row.score === undefined ? "" : String(row.score),
        row.answered === undefined ? "" : String(row.answered),
        row.auditOk === undefined ? "" : String(row.auditOk),
        (row.reason ?? "").replace(/\s+/g, " "),
        row.auditPath ?? "",
      ].join("\t"),
    );
  }
  if (args.options["fail-on-unhealthy"] === true) {
    const unhealthy = unhealthyProfiles(config, rows);
    if (unhealthy.length > 0) {
      throw new Error(formatUnhealthyProfiles(unhealthy, sinceMinutes));
    }
  }
}

async function runOneAttempt(
  config: HarnessConfig,
  proxy: BitgnProxyClient,
  trial: TrialInfo,
  profileId: AgentProfileId,
  label: string,
  sideEffectRecovery = false,
): Promise<TrialRunOutcome> {
  const audit = new AuditLogger(config.runtimeLogsDir, `${label}_${trial.task_id}_${profileId}`);
  await audit.init();
  return runTrialSession({ config, proxy, trial, profileId, audit, sideEffectRecovery });
}

async function requireHealthyProfiles(config: HarnessConfig, args: ParsedArgs): Promise<void> {
  if (args.options["require-healthy-profiles"] !== true) {
    return;
  }
  const sinceMinutes = parsePositiveOption(args, "health-since-minutes", 240);
  const rows = await buildProfileHealthRows(config, sinceMinutes);
  const unhealthy = unhealthyProfiles(config, rows);
  if (unhealthy.length > 0) {
    throw new Error(formatUnhealthyProfiles(unhealthy, sinceMinutes));
  }
}

async function buildProfileHealthRows(config: HarnessConfig, sinceMinutes: number): Promise<ProfileHealth[]> {
  const cutoff = Date.now() - sinceMinutes * 60 * 1000;
  const observations = [...(await readRecentAuditObservations(config, cutoff)), ...(await readRecentReportObservations(config, cutoff))];
  const profileIds = [...config.profiles].sort();
  const rows: ProfileHealth[] = [];
  for (const profileId of profileIds) {
    const latest = observations
      .filter((observation) => observation.profileId === profileId)
      .sort((a, b) => Date.parse(b.latestTimestamp ?? "") - Date.parse(a.latestTimestamp ?? ""))[0];
    rows.push({
      ...(latest ?? {
        profileId,
        status: "no_recent_live_evidence",
      }),
      profileId,
      storedAuth: await profileHasAuth(assertAgentProfileId(profileId), config.provider),
    });
  }
  return rows;
}

function unhealthyProfiles(config: HarnessConfig, rows: ProfileHealth[]): ProfileHealth[] {
  const configured = new Set(config.profiles);
  return rows.filter((row) => configured.has(assertAgentProfileId(row.profileId)) && row.status !== "ok");
}

function formatUnhealthyProfiles(rows: ProfileHealth[], sinceMinutes: number): string {
  const summary = rows.map((row) => `${row.profileId}=${row.status}`).join(", ");
  return `profile health preflight failed over last ${sinceMinutes} minutes: ${summary}. Run npm run profile-health -- --since-minutes ${sinceMinutes}`;
}

async function readRecentAuditObservations(config: HarnessConfig, cutoffMs: number): Promise<ProfileHealth[]> {
  const entries = await readdir(config.runtimeLogsDir, { withFileTypes: true }).catch(() => []);
  const observations: ProfileHealth[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const auditPath = join(config.runtimeLogsDir, entry.name, "audit.jsonl");
    const events = await readAuditEvents(auditPath);
    if (events.length === 0) {
      continue;
    }
    const latestTimestamp = latestEventTimestamp(events);
    if (!latestTimestamp || Date.parse(latestTimestamp) < cutoffMs) {
      continue;
    }
    const trialStart = events.find((event) => event.type === "trial_start");
    const profileId = stringField(trialStart, "profile_id");
    if (!profileId) {
      continue;
    }
    const trialResult = [...events].reverse().find((event) => event.type === "trial_result");
    const auditValidation = [...events].reverse().find((event) => event.type === "audit_validation");
    const trialError = [...events].reverse().find((event) => event.type === "trial_error");
    const providerError = [...events].reverse().find(
      (event) => event.type === "message_end" && event.role === "assistant" && event.stopReason === "error",
    );
    const reason = stringField(trialError, "error") || stringField(providerError, "errorMessage") || scoreDetail(trialResult).join(" | ");
    const answered = auditEventsHaveSuccessfulAnswer(events);
    const auditOk = auditOkField(auditValidation);
    const score = numberField(trialResult, "score");
    observations.push({
      profileId,
      storedAuth: false,
      status: statusFromObservation({ answered, auditOk, score, reason }),
      latestTimestamp,
      taskId: stringField(trialStart, "task_id"),
      ...(score === undefined ? {} : { score }),
      answered,
      auditOk,
      reason,
      auditPath,
    });
  }
  return observations;
}

async function readRecentReportObservations(config: HarnessConfig, cutoffMs: number): Promise<ProfileHealth[]> {
  const reportDir = join(config.logsDir, "sessions");
  const entries = await readdir(reportDir, { withFileTypes: true }).catch(() => []);
  const observations: ProfileHealth[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) {
      continue;
    }
    const reportPath = join(reportDir, entry.name);
    const report = await readJsonObject(reportPath);
    const timestamp = stringField(report, "timestamp");
    if (!timestamp || Date.parse(timestamp) < cutoffMs || !Array.isArray(report.outcomes)) {
      continue;
    }
    for (const item of report.outcomes) {
      const outcome = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
      const profileId = stringField(outcome, "profileId");
      if (!profileId) {
        continue;
      }
      const validation = outcome.validation && typeof outcome.validation === "object" ? (outcome.validation as Record<string, unknown>) : {};
      const score = numberField(outcome, "score");
      const answered = booleanField(outcome, "answered") ?? false;
      const auditOk = typeof validation.ok === "boolean" ? validation.ok : undefined;
      const reason = stringField(outcome, "error") || stringField(outcome, "closureSkippedReason") || stringArrayField(outcome, "scoreDetail").join(" | ");
      observations.push({
        profileId,
        storedAuth: false,
        status: statusFromObservation({ answered, auditOk, score, reason }),
        latestTimestamp: timestamp,
        taskId: stringField(outcome, "taskId"),
        ...(score === undefined ? {} : { score }),
        answered,
        auditOk,
        reason,
        auditPath: stringField(outcome, "auditPath") ?? reportPath,
      });
    }
  }
  return observations;
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  const text = await readFile(path, "utf8").catch(() => "");
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function readAuditEvents(path: string): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(path, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        return {};
      }
    })
    .filter((event) => typeof event.type === "string");
}

function latestEventTimestamp(events: Array<Record<string, unknown>>): string | undefined {
  return [...events]
    .reverse()
    .map((event) => stringField(event, "timestamp"))
    .find((timestamp): timestamp is string => !!timestamp);
}

function statusFromObservation(input: { answered: boolean; auditOk?: boolean | undefined; score?: number | undefined; reason: string }): string {
  if (input.reason) {
    const kind = classifyFailure(input.reason);
    if (kind !== "unknown" && kind !== "task") {
      return kind;
    }
  }
  if (!input.answered) {
    return "missing_answer";
  }
  if (input.auditOk === false) {
    return "audit_failed";
  }
  if (input.score === undefined) {
    return "unknown";
  }
  return input.score > 0 ? "ok" : "task_failed";
}

function scoreDetail(event: Record<string, unknown> | undefined): string[] {
  const value = event?.score_detail;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function stringArrayField(event: Record<string, unknown> | undefined, key: string): string[] {
  const value = event?.[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function stringField(event: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = event?.[key];
  return typeof value === "string" ? value : undefined;
}

function numberField(event: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = event?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function booleanField(event: Record<string, unknown> | undefined, key: string): boolean | undefined {
  const value = event?.[key];
  return typeof value === "boolean" ? value : undefined;
}

function auditOkField(event: Record<string, unknown> | undefined): boolean | undefined {
  const validation = event?.validation;
  if (!validation || typeof validation !== "object") {
    return undefined;
  }
  const ok = (validation as Record<string, unknown>).ok;
  return typeof ok === "boolean" ? ok : undefined;
}

async function retryReasonForAttempt(
  outcome: TrialRunOutcome,
  options: { retryAfterSideEffect?: boolean | undefined } = {},
): Promise<string | undefined> {
  const reason = retryReasonForCompletedAttempt(outcome);
  if (!reason || options.retryAfterSideEffect === true || !(await auditLogHasSuccessfulSideEffect(outcome.auditPath))) {
    return reason;
  }
  return undefined;
}

async function attemptNeedsSideEffectRecovery(outcome: TrialRunOutcome): Promise<boolean> {
  return !!retryReasonForCompletedAttempt(outcome) && (await auditLogHasSuccessfulSideEffect(outcome.auditPath));
}

function retryReasonForCompletedAttempt(outcome: TrialRunOutcome): string | undefined {
  if (outcome.error) {
    const kind = classifyFailure(outcome.error);
    return isRedispatchableFailure(kind) ? kind : "attempt_error";
  }
  if (!outcome.answered) {
    return "missing_answer";
  }
  if (!outcome.validation.ok) {
    const codes = outcome.validation.findings.map((finding) => finding.code).join(",");
    return codes || "audit_validation_failed";
  }
  return undefined;
}

function retryReasonForScoredAttempt(outcome: ScoredTrialOutcome): string | undefined {
  return retryReasonForCompletedAttempt(outcome);
}

function parseArgs(argv: string[]): ParsedArgs {
  const [commandInput, ...rest] = argv;
  if (!isCommand(commandInput)) {
    throw new Error("Usage: harness <benchmark|playground|playground-suite|session|submit|probe-session|profile-health> [options]");
  }
  const options: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg) {
      continue;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (BOOLEAN_OPTIONS.has(key)) {
        options[key] = true;
        continue;
      }
      const next = rest[index + 1];
      if (!next || next.startsWith("--")) {
        options[key] = true;
      } else {
        options[key] = next;
        index += 1;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { command: commandInput, options, positionals };
}

function isCommand(input: string | undefined): input is Command {
  return (
    input === "benchmark" ||
    input === "playground" ||
    input === "playground-suite" ||
    input === "session" ||
    input === "submit" ||
    input === "probe-session" ||
    input === "profile-health"
  );
}

function stringOption(args: ParsedArgs, key: string): string {
  const value = args.options[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`missing --${key}`);
  }
  return value;
}

function optionalStringOption(args: ParsedArgs, key: string): string | undefined {
  const value = args.options[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parsePositiveOption(args: ParsedArgs, key: string, fallback: number): number {
  const value = args.options[key];
  const parsed = typeof value === "string" ? Number.parseInt(value, 10) : fallback;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function safeIdentifier(input: string): string {
  return input.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80) || "run";
}

function fail(message: string): never {
  throw new Error(message);
}

function optionProfile(args: ParsedArgs, fallback: AgentProfileId | undefined, config?: HarnessConfig): AgentProfileId {
  const value = args.options.profile;
  if (typeof value === "string") {
    if (config?.provider !== OPENAI_CODEX_PROVIDER) {
      throw new Error("--profile is only supported with PI_PROVIDER=openai-codex");
    }
    return assertProfileId(value);
  }
  if (!fallback) {
    throw new Error("no profile configured");
  }
  return fallback;
}

type ProgressLine = {
  render: () => void;
  log: (line: string) => void;
  stop: () => void;
};

function startProgressLine(progress: OutcomeProgressTracker): ProgressLine {
  const inline = process.stdout.isTTY === true;
  let visible = false;
  let lastText = "";

  const clear = () => {
    if (!inline || !visible) {
      return;
    }
    process.stdout.write("\r\x1b[2K");
    visible = false;
  };

  const render = () => {
    const text = formatProgressSnapshot(progress.snapshot());
    if (!inline) {
      if (text !== lastText) {
        console.log(text);
        lastText = text;
      }
      return;
    }

    process.stdout.write(`\r\x1b[2K${fitTerminalLine(text)}`);
    visible = true;
  };

  return {
    render,
    log(line: string) {
      clear();
      console.log(line);
      render();
    },
    stop() {
      clear();
    },
  };
}

function fitTerminalLine(text: string): string {
  const columns = process.stdout.columns;
  if (typeof columns !== "number" || !Number.isFinite(columns) || columns <= 0 || text.length < columns) {
    return text;
  }
  if (columns <= 3) {
    return text.slice(0, columns);
  }
  return `${text.slice(0, columns - 3)}...`;
}

async function appendRuntimeLog(config: HarnessConfig, level: "INFO" | "WARN" | "ERROR", message: string): Promise<void> {
  await ensureDir(config.runtimeLogsDir);
  await writeFile(join(config.runtimeLogsDir, "harness.log"), `${formatRuntimeLog(level, message)}\n`, { flag: "a" });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`ERROR ${message}`);
  process.exitCode = 1;
});
