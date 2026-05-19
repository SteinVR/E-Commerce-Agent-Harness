import { appendFile, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ensureDir, writeJson } from "../shared/fs.js";
import { formatRuntimeLog } from "../shared/logging.js";
import { AuditLogger } from "./audit_log.js";
import { BitgnProxyClient, type TrialInfo, type TrialResult } from "./bitgn_proxy_client.js";
import { harnessConfigFromEnv, type HarnessConfig } from "./config.js";
import { classifyFailure, distributeRoundRobin, isRedispatchableFailure, profileHasAuth, ProfileRoundRobin } from "./profile_rotation.js";
import { type ProfileId, assertProfileId } from "./profile_config.js";
import { runTrialSession, type TrialRunOutcome } from "./session_runner.js";
import { assertSessionSubmittable } from "./session_submission.js";
import { auditEventsHaveSuccessfulAnswer } from "./audit_validator.js";

type Command = "benchmark" | "playground" | "playground-suite" | "session" | "submit" | "probe-session" | "profile-health";

type ScoredTrialOutcome = TrialRunOutcome & {
  score?: number;
  scoreAvailable: boolean;
  scoreDetail: string[];
  state: number;
};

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

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  const config = harnessConfigFromEnv();
  await ensureDir(config.runtimeLogsDir);
  await appendRuntimeLog(config, "INFO", `command=${parsed.command} benchmark=${config.benchmarkId} profiles=${config.profiles.join(",")}`);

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
  const primaryProfile = optionProfile(args, config.profiles[0]);
  const profiles = new ProfileRoundRobin([primaryProfile, ...config.profiles.filter((profile) => profile !== primaryProfile)]);
  const outcome = await runPlaygroundTaskWithRetries(config, proxy, taskId, profiles, "playground");
  console.log(formatScoredOutcome(outcome));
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
): Promise<ScoredTrialOutcome> {
  let lastOutcome: TrialRunOutcome | undefined;
  let lastScored: ScoredTrialOutcome | undefined;
  for (let attempt = 1; attempt <= config.maxRetries; attempt += 1) {
    const profileId = profiles.next();
    const trial = await proxy.startPlayground(config.benchmarkId, taskId);
    const outcome = await runOneAttempt(config, proxy, trial, profileId, `${label}_attempt${attempt}`);
    lastOutcome = outcome;
    const result = await proxy.endTrial(trial.trial_id);
    await appendTrialResult(outcome, result);
    const scored = withTrialResult(outcome, result);
    lastScored = scored;
    const retryReason = retryReasonForScoredAttempt(scored);
    if (!retryReason) {
      return scored;
    }
    console.log(`retrying task=${taskId} profile=${profileId} reason=${retryReason} audit=${outcome.auditPath}`);
    if (outcome.error) {
      profiles.markExhausted(profileId);
    }
    if (profiles.isExhausted || attempt === config.maxRetries) {
      return scored;
    }
  }
  return lastScored ?? fail(`playground task did not run: ${taskId}`);
}

async function cmdPlaygroundSuite(config: HarnessConfig, args: ParsedArgs): Promise<void> {
  await requireHealthyProfiles(config, args);
  const parallel = parseParallel(args, config.parallelProfileGroups.length);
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
    const groupCount = Math.max(1, Math.min(parallel, config.parallelProfileGroups.length, taskIds.length || 1));
    const groups = distributeRoundRobin(taskIds, groupCount);
    const reportId = `playground_${safeIdentifier(suiteName)}_${Date.now()}`;
    console.log(`playground_suite: ${suiteName}`);
    console.log(`benchmark_id: ${benchmark.benchmark_id}`);
    console.log(`task_count: ${taskIds.length}`);
    console.log(`parallel_groups: ${groupCount}`);

    const outcomes = (
      await Promise.all(groups.map((taskGroup, groupIndex) => runPlaygroundSuiteGroup(config, suiteName, groupIndex, taskGroup)))
    ).flat();

    await writeOutcomeReport(config, reportId, suiteName, "playground-suite", outcomes);
    console.log(formatScoreSummary(outcomes));
  });
}

async function cmdSession(config: HarnessConfig, args: ParsedArgs): Promise<void> {
  if (!config.bitgnApiKey) {
    throw new Error("BITGN_API_KEY is required for session mode");
  }
  await requireHealthyProfiles(config, args);
  const parallel = Number(args.options.parallel ?? "2");
  const runName = stringOption(args, "run-name");
  if (args.positionals.length > 0) {
    throw new Error("session task filters are not supported because filtered runs would be submitted incomplete; use playground-suite for task filters");
  }
  const groupCount = Math.max(1, Math.min(parallel, config.parallelProfileGroups.length));

  await withProxy(config, async (proxy) => {
    const run = await proxy.startRun(config.benchmarkId, runName, config.bitgnApiKey);
    const groups = distributeRoundRobin(run.trial_ids, groupCount);
    console.log(`run_id: ${run.run_id}`);
    console.log(`parallel_groups: ${groupCount}`);

    const allOutcomes = (
      await Promise.all(
        groups.map((trialIds, groupIndex) => runSessionGroup(config, run.run_id, groupIndex, trialIds)),
      )
    ).flat();

    await writeOutcomeReport(config, run.run_id, runName, "session", allOutcomes);
    assertSessionSubmittable(run.trial_ids, allOutcomes);
    const submit = await proxy.submitRun(run.run_id, true);
    console.log(`submitted: run_id=${submit.run_id} state=${submit.state}`);
  });
}

async function runSessionGroup(
  config: HarnessConfig,
  runId: string,
  groupIndex: number,
  trialIds: string[],
): Promise<ScoredTrialOutcome[]> {
  return withProxy(config, async (proxy) => {
    const profiles = new ProfileRoundRobin(config.parallelProfileGroups[groupIndex] ?? config.profiles);
    const outcomes: ScoredTrialOutcome[] = [];
    for (const trialId of trialIds) {
      const trial = await proxy.startTrial(trialId);
      const outcome = await runSessionTrialWithRetries(config, proxy, trial, profiles, `session_${runId}_g${groupIndex}`);
      const result = await proxy.endTrial(trial.trial_id);
      await appendTrialResult(outcome, result);
      const scored = withTrialResult(outcome, result);
      outcomes.push(scored);
      console.log(`[G${groupIndex}] ${formatScoredOutcome(scored)}`);
      if (outcome.error) {
        const kind = classifyFailure(outcome.error);
        if (isRedispatchableFailure(kind)) {
          profiles.markExhausted(outcome.profileId);
        }
      }
      if (profiles.isExhausted) {
        break;
      }
    }
    return outcomes;
  });
}

async function runPlaygroundSuiteGroup(
  config: HarnessConfig,
  suiteName: string,
  groupIndex: number,
  taskIds: string[],
): Promise<ScoredTrialOutcome[]> {
  return withProxy(config, async (proxy) => {
    const profiles = new ProfileRoundRobin(config.parallelProfileGroups[groupIndex] ?? config.profiles);
    const outcomes: ScoredTrialOutcome[] = [];
    for (const taskId of taskIds) {
      const outcome = await runPlaygroundTaskWithRetries(config, proxy, taskId, profiles, `playground_suite_${suiteName}_g${groupIndex}`);
      outcomes.push(outcome);
      console.log(`[PG${groupIndex}] ${formatScoredOutcome(outcome)}`);
      if (profiles.isExhausted) {
        break;
      }
    }
    return outcomes;
  });
}

async function runSessionTrialWithRetries(
  config: HarnessConfig,
  proxy: BitgnProxyClient,
  trial: TrialInfo,
  profiles: ProfileRoundRobin,
  label: string,
): Promise<TrialRunOutcome> {
  let lastOutcome: TrialRunOutcome | undefined;
  for (let attempt = 1; attempt <= config.maxRetries; attempt += 1) {
    const profile = profiles.next();
    const outcome = await runOneAttempt(config, proxy, trial, profile, `${label}_attempt${attempt}`);
    lastOutcome = outcome;
    const retryReason = retryReasonForAttempt(outcome);
    if (!retryReason) {
      return outcome;
    }
    console.log(`retrying trial=${trial.trial_id} task=${trial.task_id} profile=${profile} reason=${retryReason} audit=${outcome.auditPath}`);
    if (outcome.error) {
      profiles.markExhausted(profile);
    }
    if (profiles.isExhausted) {
      return outcome;
    }
  }
  if (!lastOutcome) {
    throw new Error("trial did not run");
  }
  return lastOutcome;
}

async function cmdSubmit(proxy: BitgnProxyClient, args: ParsedArgs): Promise<void> {
  const runId = stringOption(args, "run-id");
  const result = await proxy.submitRun(runId, true);
  console.log(`run_id: ${result.run_id}`);
  console.log(`state: ${result.state}`);
}

async function cmdProbeSession(config: HarnessConfig, proxy: BitgnProxyClient, args: ParsedArgs): Promise<void> {
  const profileId = optionProfile(args, config.profiles[0]);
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
  profileId: ProfileId,
  label: string,
): Promise<TrialRunOutcome> {
  const audit = new AuditLogger(config.runtimeLogsDir, `${label}_${trial.task_id}_${profileId}`);
  await audit.init();
  return runTrialSession({ config, proxy, trial, profileId, audit });
}

async function writeOutcomeReport(
  config: HarnessConfig,
  reportId: string,
  runName: string,
  mode: "session" | "playground-suite",
  outcomes: ScoredTrialOutcome[],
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
    outcomes,
  });
  const rows = ["task_id\ttrial_id\tprofile\tscore\tscore_available\tstate\tanswered\taudit_ok\terror\taudit\tscore_detail"];
  for (const outcome of outcomes) {
    rows.push(
      [
        outcome.taskId,
        outcome.trialId,
        outcome.profileId,
        outcome.score === undefined ? "" : String(outcome.score),
        String(outcome.scoreAvailable),
        String(outcome.state),
        String(outcome.answered),
        String(outcome.validation.ok),
        (outcome.error ?? "").replace(/\s+/g, " "),
        outcome.auditPath,
        outcome.scoreDetail.join(" | ").replace(/\s+/g, " "),
      ].join("\t"),
    );
  }
  await writeFile(tsvPath, `${rows.join("\n")}\n`);
  console.log(`session_report: ${jsonPath}`);
  console.log(`session_tsv: ${tsvPath}`);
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
      storedAuth: await profileHasAuth(assertProfileId(profileId)),
    });
  }
  return rows;
}

function unhealthyProfiles(config: HarnessConfig, rows: ProfileHealth[]): ProfileHealth[] {
  const configured = new Set(config.profiles);
  return rows.filter((row) => configured.has(assertProfileId(row.profileId)) && row.status !== "ok");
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
      const reason = stringField(outcome, "error") || stringArrayField(outcome, "scoreDetail").join(" | ");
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

function formatScoredOutcome(outcome: ScoredTrialOutcome): string {
  const scoreText = outcome.score === undefined ? "hidden" : outcome.score.toFixed(3);
  const errorText = outcome.error ? ` error=${outcome.error}` : "";
  const validationText = outcome.validation.ok ? "audit=ok" : `audit_findings=${outcome.validation.findings.length}`;
  const detail = outcome.scoreDetail.length > 0 ? ` detail=${outcome.scoreDetail.join(" | ")}` : "";
  return `task=${outcome.taskId} trial=${outcome.trialId} profile=${outcome.profileId} score=${scoreText} answered=${outcome.answered} ${validationText} audit=${outcome.auditPath}${errorText}${detail}`;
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

function retryReasonForAttempt(outcome: TrialRunOutcome): string | undefined {
  if (outcome.error) {
    const kind = classifyFailure(outcome.error);
    return isRedispatchableFailure(kind) ? kind : undefined;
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
  if (outcome.error) {
    const kind = classifyFailure(outcome.error);
    return isRedispatchableFailure(kind) ? kind : undefined;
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

function withTrialResult(outcome: TrialRunOutcome, result: TrialResult): ScoredTrialOutcome {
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

function validationWithTrialResult(outcome: TrialRunOutcome, result: TrialResult): TrialRunOutcome["validation"] {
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

function summarizeOutcomes(outcomes: ScoredTrialOutcome[]): Record<string, unknown> {
  const score = outcomes.reduce((sum, outcome) => sum + (outcome.score ?? 0), 0);
  return {
    total: outcomes.length,
    answered: outcomes.filter((outcome) => outcome.answered).length,
    audit_ok: outcomes.filter((outcome) => outcome.validation.ok).length,
    errors: outcomes.filter((outcome) => outcome.error).length,
    score,
    score_text: `${score.toFixed(3)}/${outcomes.length}`,
  };
}

function formatScoreSummary(outcomes: ScoredTrialOutcome[]): string {
  const summary = summarizeOutcomes(outcomes);
  return `score_summary: ${summary.score_text} answered=${summary.answered}/${summary.total} audit_ok=${summary.audit_ok}/${summary.total} errors=${summary.errors}`;
}

async function appendTrialResult(outcome: TrialRunOutcome, result: TrialResult): Promise<void> {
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

function parseParallel(args: ParsedArgs, maxGroups: number): number {
  const value = args.options.parallel;
  const parsed = typeof value === "string" ? Number.parseInt(value, 10) : 2;
  return Math.max(1, Math.min(Number.isFinite(parsed) ? parsed : 2, Math.max(1, maxGroups)));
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

function optionProfile(args: ParsedArgs, fallback: ProfileId | undefined): ProfileId {
  const value = args.options.profile;
  if (typeof value === "string") {
    return assertProfileId(value);
  }
  if (!fallback) {
    throw new Error("no profile configured");
  }
  return fallback;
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
