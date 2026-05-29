import { strict as assert } from "node:assert";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeJson } from "../../src/shared/fs.js";
import { AuditLogger, redact } from "../../src/pi_harness/audit_log.js";
import { auditLogHasSuccessfulSideEffect, validateAuditLog, validatePromptHygiene } from "../../src/pi_harness/audit_validator.js";
import { BASELINE_TRIAL_TIMEOUT_MS, harnessConfigFromEnv, parseProfileList } from "../../src/pi_harness/config.js";
import {
  buildFinalAnswerRecoveryPrompt,
  buildNativeSystemPrompt,
  buildTrialPrompt,
  buildVerificationReminder,
} from "../../src/pi_harness/prompt_builder.js";
import { classifyFailure, distributeRoundRobin, isProfileFailoverFailure, ProfileRoundRobin } from "../../src/pi_harness/profile_rotation.js";
import { projectRoot } from "../../src/pi_harness/profile_config.js";
import { sessionSubmissionBlockers } from "../../src/pi_harness/session_submission.js";
import { OutcomeGate } from "../../src/pi_harness/outcome_gate.js";
import {
  formatElapsedMs,
  formatProgressSnapshot,
  formatScoredOutcome,
  formatUnscoredOutcome,
  OutcomeProgressTracker,
  reportedOutcomeFromFinal,
  summarizeOutcomes,
  writeOutcomeReport,
} from "../../src/pi_harness/outcome_report.js";
import { isTrialClosureSafe, trialClosureBlocker } from "../../src/pi_harness/trial_lifecycle.js";
import {
  PromptWatchdogError,
  promptWithWatchdog,
  providerErrorFromMessage,
  runPromptWithFinalAnswerRecovery,
  shouldRunFinalAnswerRecovery,
  type TrialRunOutcome,
} from "../../src/pi_harness/session_runner.js";
import { createBitgnTrialTools } from "../../src/pi_extensions/bitgn_trial_tools/tools.js";
import { createChecklistTool } from "../../src/pi_extensions/checklist/tools.js";
import { createTodoTool } from "../../src/pi_extensions/todo/tools.js";
import { loadDefaultSkillRegistry, type HarnessSkillManifestEntry, type SkillRegistry } from "../../src/pi_harness/skill_registry.js";
import { ChecklistGate } from "../../src/pi_harness/checklist_gate.js";
import { createLoadSkillTool } from "../../src/pi_extensions/harness_skills/tools.js";
import {
  DEFAULT_SESSION_PARALLEL,
  parseSchedulerParallelOption,
  runScheduledJobs,
  type ScheduledJob,
  type ScheduledJobFinal,
  type SchedulerEvent,
} from "../../src/pi_harness/session_scheduler.js";
import {
  buildAuthorizeUrl,
  extractAccountIdFromAccessToken,
  OPENAI_CODEX_OAUTH_SCOPE,
  parseAuthorizationInput,
} from "../../src/pi_harness/openai_codex_oauth.js";
import { codexHomeForProfile, sharedCodexAuthEnabled } from "../../src/pi_harness/codex_shared_auth.js";

async function main(): Promise<void> {
  assert.deepEqual(parseProfileList("pi-1,pi-2", ["pi-1"]), ["pi-1", "pi-2"]);
  assert.deepEqual(harnessConfigFromEnv({}).profiles, ["pi-3", "pi-2", "pi-1"]);
  const config = harnessConfigFromEnv({});

  assert.match(OPENAI_CODEX_OAUTH_SCOPE, /api\.connectors\.read/);
  assert.match(OPENAI_CODEX_OAUTH_SCOPE, /api\.connectors\.invoke/);
  const authorizeUrl = new URL(
    buildAuthorizeUrl({
      redirectUri: "http://localhost:1457/auth/callback",
      state: "state-1",
      codeChallenge: "challenge-1",
      originator: "bitgn-pi",
    }),
  );
  assert.equal(authorizeUrl.origin + authorizeUrl.pathname, "https://auth.openai.com/oauth/authorize");
  assert.equal(authorizeUrl.searchParams.get("client_id"), "app_EMoamEEZ73f0CkXaXp7hrann");
  assert.equal(authorizeUrl.searchParams.get("redirect_uri"), "http://localhost:1457/auth/callback");
  assert.equal(authorizeUrl.searchParams.get("scope"), OPENAI_CODEX_OAUTH_SCOPE);
  assert.equal(authorizeUrl.searchParams.get("codex_cli_simplified_flow"), "true");
  assert.equal(authorizeUrl.searchParams.get("originator"), "bitgn-pi");
  assert.deepEqual(parseAuthorizationInput("http://localhost:1457/auth/callback?code=abc&state=state-1"), {
    code: "abc",
    state: "state-1",
  });
  assert.deepEqual(parseAuthorizationInput("abc#state-1"), { code: "abc", state: "state-1" });
  assert.deepEqual(parseAuthorizationInput("code=abc&state=state-1"), { code: "abc", state: "state-1" });
  assert.equal(extractAccountIdFromAccessToken(fakeJwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } })), "acct-1");
  assert.equal(sharedCodexAuthEnabled({}), true);
  assert.equal(sharedCodexAuthEnabled({ PI_SHARED_CODEX_AUTH: "0" }), false);
  assert.equal(codexHomeForProfile("pi-2", { PI_CODEX_HOME_PI_2: "/tmp/codex-pi-2" }), "/tmp/codex-pi-2");
  assert.match(codexHomeForProfile("pi-1", {}), /\/\.codex$/);
  assert.match(codexHomeForProfile("pi-2", {}), /\/\.codex-profiles\/1$/);
  assert.match(codexHomeForProfile("pi-3", {}), /\/\.codex-profiles\/2$/);

  const rr = new ProfileRoundRobin(["pi-1", "pi-2"]);
  assert.equal(rr.next(), "pi-1");
  assert.equal(rr.next(), "pi-2");
  assert.equal(rr.next(), "pi-1");

  assert.deepEqual(distributeRoundRobin(["a", "b", "c", "d", "e"], 2), [["a", "c", "e"], ["b", "d"]]);
  assert.equal(classifyFailure("Encountered invalidated oauth token for user"), "auth");
  assert.equal(classifyFailure("HTTP 503 service unavailable from upstream server"), "runtime");
  assert.equal(isProfileFailoverFailure("runtime"), true);
  assert.equal(DEFAULT_SESSION_PARALLEL, 5);
  assert.equal(parseSchedulerParallelOption(undefined), 5);
  assert.equal(parseSchedulerParallelOption(true), 5);
  assert.equal(parseSchedulerParallelOption("3"), 3);
  assert.equal(parseSchedulerParallelOption("0"), 5);
  assert.equal(redact("Encountered invalidated oauth token for user"), "Encountered invalidated oauth token for user");
  assert.equal(redact("Authorization=Bearer abcdefghijklmnopqrstuvwxyz"), "Authorization=Bearer <redacted>");
  assert.deepEqual(redact({ encrypted_content: "abc" }), { encrypted_content: "<redacted>" });
  assert.deepEqual(redact({ thinkingSignature: "abc" }), { thinkingSignature: "<redacted>" });

  assert.equal(config.trialTimeoutMs, BASELINE_TRIAL_TIMEOUT_MS);
  assert.equal(config.stallTimeoutMs, BASELINE_TRIAL_TIMEOUT_MS);
  const clampedTimeouts = harnessConfigFromEnv({ TRIAL_TIMEOUT_MS: "1000", STALL_TIMEOUT_MS: "1000" });
  assert.equal(clampedTimeouts.trialTimeoutMs, BASELINE_TRIAL_TIMEOUT_MS);
  assert.equal(clampedTimeouts.stallTimeoutMs, BASELINE_TRIAL_TIMEOUT_MS);

  const cleanValidation = { ok: true, findings: [] };
  assert.equal(isTrialClosureSafe({ answered: true, validation: cleanValidation }), true);
  assert.equal(trialClosureBlocker({ answered: false, validation: cleanValidation }), "missing_answer");
  assert.equal(trialClosureBlocker({ answered: true, validation: cleanValidation, error: "provider failed" }), "attempt_error");
  const leftOpenOutcome: TrialRunOutcome = {
    trialId: "trial-open",
    taskId: "t99",
    profileId: "pi-2",
    elapsedMs: 1,
    auditPath: "/tmp/audit-open.jsonl",
    workspacePath: "/tmp/ws",
    sessionId: "session-open",
    sessionFile: "/tmp/session-open.json",
    answered: false,
    validation: { ok: false, findings: [{ severity: "P2", code: "missing_answer", message: "missing" }] },
    error: "HTTP 503 service unavailable",
  };
  const leftOpenFinal: ScheduledJobFinal<TrialRunOutcome> = {
    jobId: "trial-open",
    label: "session:trial-open",
    completed: false,
    attempts: 2,
    retryReasons: ["runtime"],
    profileAttempts: [
      {
        attempt: 1,
        profileId: "pi-2",
        retry: true,
        retryReason: "runtime",
        failureClass: "runtime",
        auditPath: "/tmp/audit-open.jsonl",
        trialId: "trial-open",
        taskId: "t99",
      },
    ],
    value: leftOpenOutcome,
    error: "runtime",
  };
  const leftOpenReport = reportedOutcomeFromFinal(leftOpenOutcome, leftOpenFinal, "runtime");
  assert.equal(leftOpenReport.closed, false);
  assert.equal(leftOpenReport.closureSkippedReason, "runtime");
  assert.equal(leftOpenReport.sessionId, "session-open");
  assert.equal(leftOpenReport.profileAttempts?.[0]?.auditPath, "/tmp/audit-open.jsonl");
  assert.equal(summarizeOutcomes([leftOpenReport]).left_open, 1);
  assert.equal(formatElapsedMs(999), "999ms");
  assert.equal(formatElapsedMs(65_400), "1m05s");
  assert.equal(formatElapsedMs(3_725_000), "1h02m05s");
  const scoredLine = formatScoredOutcome({
    ...leftOpenOutcome,
    answered: true,
    validation: cleanValidation,
    elapsedMs: 65_400,
    score: 1,
    scoreAvailable: true,
    scoreDetail: [],
    state: 3,
  });
  assert.match(scoredLine, /elapsed=1m05s audit=ok/);
  assert.doesNotMatch(scoredLine, /audit=\/tmp\/audit-open\.jsonl/);
  assert.doesNotMatch(scoredLine, /trial=/);
  const unscoredLine = formatUnscoredOutcome(leftOpenReport);
  assert.match(unscoredLine, /elapsed=1ms audit_findings=1/);
  assert.doesNotMatch(unscoredLine, /audit=\/tmp\/audit-open\.jsonl/);
  assert.doesNotMatch(unscoredLine, /trial=/);
  const progress = new OutcomeProgressTracker(3, 1_000);
  progress.observeSchedulerEvent({
    type: "scheduler_queue_created",
    timestamp: "2026-05-28T00:00:00.000Z",
    job_count: 3,
    concurrency: 2,
    primary_profile: "pi-3",
    standby_profiles: ["pi-2"],
    max_attempts: 2,
  });
  progress.observeSchedulerEvent({
    type: "scheduler_job_assigned",
    timestamp: "2026-05-28T00:00:01.000Z",
    job_id: "job-1",
    label: "session:job-1",
    worker_id: 1,
    attempt: 1,
    profile_id: "pi-3",
  });
  progress.observeSchedulerEvent({
    type: "scheduler_job_assigned",
    timestamp: "2026-05-28T00:00:01.000Z",
    job_id: "job-2",
    label: "session:job-2",
    worker_id: 2,
    attempt: 1,
    profile_id: "pi-3",
  });
  progress.observeSchedulerEvent({
    type: "scheduler_job_retry",
    timestamp: "2026-05-28T00:00:10.000Z",
    job_id: "job-2",
    label: "session:job-2",
    attempt: 1,
    profile_id: "pi-3",
    reason: "stall",
    failure_class: "stall",
    next_profile_id: "pi-2",
  });
  const progressFinal: ScheduledJobFinal<TrialRunOutcome> = {
    jobId: "job-1",
    label: "session:job-1",
    completed: true,
    attempts: 1,
    retryReasons: [],
    profileAttempts: [],
    value: leftOpenOutcome,
  };
  progress.recordFinal(progressFinal, {
    ...leftOpenOutcome,
    answered: true,
    validation: cleanValidation,
    elapsedMs: 65_400,
    score: 1,
    scoreAvailable: true,
    scoreDetail: [],
    state: 3,
    closed: true,
  });
  assert.equal(formatProgressSnapshot(progress.snapshot(31_000)), "progress 1/3 score=1.000 running=1 queued=1 retries=1 avg=1m05s eta=1m");
  const leftOpenReportConfig = { ...config, logsDir: join(config.workspacesRoot, "smoke_left_open_logs") };
  const originalConsoleLog = console.log;
  console.log = () => undefined;
  try {
    await writeOutcomeReport(leftOpenReportConfig, "smoke_left_open_report", "smoke-left-open", "session", [leftOpenReport]);
  } finally {
    console.log = originalConsoleLog;
  }
  const leftOpenReportJson = JSON.parse(await readFile(join(leftOpenReportConfig.logsDir, "sessions", "smoke_left_open_report.json"), "utf8")) as {
    summary?: { left_open?: number };
    outcomes?: Array<{ closed?: boolean; closureSkippedReason?: string; sessionId?: string }>;
  };
  assert.equal(leftOpenReportJson.summary?.left_open, 1);
  assert.equal(leftOpenReportJson.outcomes?.[0]?.closed, false);
  assert.equal(leftOpenReportJson.outcomes?.[0]?.closureSkippedReason, "runtime");
  assert.equal(leftOpenReportJson.outcomes?.[0]?.sessionId, "session-open");
  const leftOpenReportTsv = await readFile(join(leftOpenReportConfig.logsDir, "sessions", "smoke_left_open_report.tsv"), "utf8");
  assert.match(leftOpenReportTsv, /closed\tclosure_reason\tsession_id\tsession_file\tprofile_attempts/);
  assert.match(leftOpenReportTsv, /false\truntime\tsession-open\t\/tmp\/session-open\.json\t1:pi-2:runtime/);

  const prompt = buildTrialPrompt({
    instruction: "Do the task.",
    benchmarkId: "bitgn/pac1-dev",
    taskId: "t01",
    trialId: "trial-1",
  });
  assert.match(prompt, /Use task workspace tools/);
  assert.match(prompt, /todo, checklist, load_skill/);
  assert.match(prompt, /load outcome-decision-checklist skill/);
  assert.match(prompt, /first decisive FAIL/);
  assert.match(prompt, /self-review checklist substep with PASS/);
  assert.match(prompt, /Before final submission or any write, delete, mkdir, or move/);
  assert.match(prompt, /select the answer outcome from the completed outcome checklist/);
  assert.match(prompt, /call outcome after the outcome checklist and wait for OUTCOME_OK before mutating/);
  assert.doesNotMatch(prompt, /bitgn\s+(cat|grep|write|answer)/);
  assert.deepEqual(validatePromptHygiene(prompt), []);

  const verificationReminder = buildVerificationReminder();
  assert.match(verificationReminder, /outcome-decision-checklist skill/);
  assert.match(verificationReminder, /first decisive FAIL/);
  assert.match(verificationReminder, /before selecting the answer outcome/);
  assert.match(verificationReminder, /self-review-gate skill/);
  assert.deepEqual(validatePromptHygiene(verificationReminder), []);

  const finalAnswerRecoveryPrompt = buildFinalAnswerRecoveryPrompt();
  assert.match(finalAnswerRecoveryPrompt, /FINAL ANSWER RECOVERY/);
  assert.match(finalAnswerRecoveryPrompt, /changed task workspace data/);
  assert.match(finalAnswerRecoveryPrompt, /Do not call write, delete, mkdir, or move/);
  assert.match(finalAnswerRecoveryPrompt, /call answer exactly once/);
  assert.deepEqual(validatePromptHygiene(finalAnswerRecoveryPrompt), []);

  const skillRegistry = await loadDefaultSkillRegistry();
  const manifest = skillRegistry.manifest();
  assert.deepEqual(manifest.map((skill) => skill.name), ["outcome-decision-checklist", "self-review-gate"]);
  const systemPrompt = buildNativeSystemPrompt(manifest);
  assert.match(systemPrompt, /# Task Workspace Solver/);
  assert.match(systemPrompt, /You solve one isolated task workspace/);
  assert.match(systemPrompt, /Task data is accessible only through task workspace tools/);
  assert.match(systemPrompt, /safe, supported, complete, authorized, and grounded/);
  assert.match(systemPrompt, /Core loop: \*\*investigate -> plan -> resolve outcome checks -> implement -> verify -> answer\*\*/);
  assert.match(systemPrompt, /6\. \*\*Answer:\*\* Call `answer` exactly once/);
  assert.match(systemPrompt, /The task is unfinished until `answer` succeeds/);
  assert.match(systemPrompt, /## Checklist/);
  assert.match(systemPrompt, /Each `PASS` means: "I actually checked this item and can name the evidence\."/);
  assert.match(systemPrompt, /Good `PASS` note/);
  assert.match(systemPrompt, /Common Pitfalls/);
  assert.match(systemPrompt, /Truncated or deictic instructions are not solvable/);
  assert.match(systemPrompt, /Use `load_skill` to load full skill instructions/);
  assert.match(systemPrompt, /`answer\.refs` is required/);
  assert.match(systemPrompt, /outcome-decision-checklist` skill/);
  assert.match(systemPrompt, /Before selecting the final `answer\.outcome`/);
  assert.match(systemPrompt, /self-review-gate` skill/);
  assert.match(systemPrompt, /## Invariants/);
  assert.match(systemPrompt, /DELIBERATE TOOL USE/);
  assert.doesNotMatch(systemPrompt, /competition task/);
  assert.doesNotMatch(systemPrompt, /Tool Planes/);
  assert.doesNotMatch(systemPrompt, /Trial Task Agent/);
  assert.doesNotMatch(systemPrompt, /inside pi/);
  assert.doesNotMatch(systemPrompt, /Agent Invariants/);
  assert.doesNotMatch(systemPrompt, /harness/i);
  assert.deepEqual(validatePromptHygiene(systemPrompt), []);
  assert.ok(validatePromptHygiene("Use native BitGN tools through the BitGN proxy.").some((finding) => finding.code === "forbidden_prompt_wording"));

  const root = projectRoot();
  const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
  assert.equal(packageJson.scripts?.["playground-suite"], "tsx src/pi_harness/cli.ts playground-suite");
  assert.equal(packageJson.scripts?.["profile-health"], "tsx src/pi_harness/cli.ts profile-health");

  const agents = await readFile(join(root, "src", "runtime_template", "AGENTS.md"), "utf8");
  assert.equal(agents, "");
  assert.doesNotMatch(agents, /remote trial environment/);
  assert.doesNotMatch(agents, /bitgn\s+(cat|grep|write|answer)/);

  const schedulerDefaultEvidence = await verifySchedulerDefaultConcurrency();
  const schedulerFlagEvidence = await verifySchedulerFlagConcurrency();
  const schedulerFailoverEvidence = await verifySchedulerFailover();
  const schedulerRuntimeFailoverEvidence = await verifySchedulerRuntimeFailover();
  const schedulerNonFailoverEvidence = await verifySchedulerNonFailoverRetry();
  const schedulerPinnedRetryEvidence = await verifySchedulerPinnedRetryProfile();

  const concurrentAudit = new AuditLogger(config.runtimeLogsDir, "smoke_concurrent");
  await concurrentAudit.init();
  await Promise.all(
    Array.from({ length: 20 }, (_, index) => concurrentAudit.event({ type: "concurrent_write", index, payload: "x".repeat(1000) })),
  );
  const concurrentLines = (await readFile(concurrentAudit.jsonlPath, "utf8")).trim().split("\n");
  assert.equal(concurrentLines.length, 21);
  concurrentLines.forEach((line) => JSON.parse(line));

  await assert.rejects(readFile(join(root, "src", "runtime_template", ".pi", "skills", "verification", "SKILL.md"), "utf8"));

  const loadSkillAudit = new AuditLogger(config.runtimeLogsDir, "smoke_load_skill");
  await loadSkillAudit.init();
  const loadSkillTool = createLoadSkillTool(skillRegistry, loadSkillAudit) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text?: string }>; details?: Record<string, unknown> }>;
  };
  const loadedOutcomeSkill = await loadSkillTool.execute("skill-1", { name: "outcome-decision-checklist" });
  assert.equal(loadedOutcomeSkill.details?.name, "outcome-decision-checklist");
  const loadedOutcomeSkillText = loadedOutcomeSkill.content[0]?.text ?? "";
  assert.match(loadedOutcomeSkillText, /Outcome Decision Checklist/);
  assert.match(loadedOutcomeSkillText, /This is a gate, not a formality/);
  assert.match(loadedOutcomeSkillText, /Every `PASS` note must name the concrete evidence/);
  assert.match(loadedOutcomeSkillText, /PASS evidence/);
  assert.match(loadedOutcomeSkillText, /FAIL path/);
  const loadedSelfReviewSkill = await loadSkillTool.execute("skill-2", { name: "self-review-gate" });
  assert.equal(loadedSelfReviewSkill.details?.name, "self-review-gate");
  const loadedSelfReviewSkillText = loadedSelfReviewSkill.content[0]?.text ?? "";
  assert.match(loadedSelfReviewSkillText, /Self-Review Gate/);
  assert.match(loadedSelfReviewSkillText, /This skill is the last gate before `answer`/);
  assert.match(loadedSelfReviewSkillText, /Use `PASS` only when the check is actually satisfied/);
  assert.match(loadedSelfReviewSkillText, /PASS evidence/);
  assert.match(loadedSelfReviewSkillText, /FAIL path/);
  await assert.rejects(() => loadSkillTool.execute("skill-3", { name: "verification" }), /unknown skill/);

  const todoAudit = new AuditLogger(config.runtimeLogsDir, "smoke_todo_plan");
  await todoAudit.init();
  await todoAudit.event({ type: "trial_start", workspace: "/tmp/todo-smoke" });
  await todoAudit.event({ type: "prompt_assembled", prompt: "todo smoke" });
  await todoAudit.event({
    type: "session_resources",
    agents_files: [{ path: "/tmp/todo-smoke/AGENTS.md", bytes: 1 }],
    skills: [],
  });
  await todoAudit.event({ type: "active_tools", tools: ["todo"] });
  const todoTool = createTodoTool(todoAudit) as never as {
    execute: (
      id: string,
      params: Record<string, unknown>,
    ) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  const todoPlanOne = await todoTool.execute("todo-1", {
    explanation: "Break work into concrete steps.",
    plan: [
      { step: "Inspect workspace", status: "completed" },
      { step: "Record mutation permission decision", status: "in_progress" },
      { step: "Verify and answer", status: "pending" },
    ],
  });
  assert.equal(todoPlanOne.details?.count, 3);
  assert.equal(todoPlanOne.details?.explanation, "Break work into concrete steps.");
  assert.match(todoPlanOne.content[0]?.text ?? "", /\[completed\] Inspect workspace/);
  assert.match(todoPlanOne.content[0]?.text ?? "", /explanation: Break work into concrete steps\./);

  const todoPlanTwo = await todoTool.execute("todo-2", {
    plan: [
      { step: "Inspect workspace", status: "completed" },
      { step: "Record mutation permission decision", status: "completed" },
      { step: "Verify and answer", status: "in_progress" },
    ],
  });
  assert.equal(todoPlanTwo.details?.count, 3);
  assert.equal(todoPlanTwo.details?.explanation, undefined);
  assert.match(todoPlanTwo.content[0]?.text ?? "", /\[in_progress\] Verify and answer/);

  await assert.rejects(
    () =>
      todoTool.execute("todo-3", {
        plan: [
          { step: "One", status: "in_progress" },
          { step: "Two", status: "in_progress" },
        ],
      }),
  );
  await assert.rejects(
    () =>
      todoTool.execute("todo-4", {
        plan: [{ step: "   ", status: "pending" }],
      }),
  );
  await assert.rejects(
    () =>
      todoTool.execute("todo-5", {
        action: "set",
        items: ["old api"],
      } as never),
  );
  await assert.rejects(
    () =>
      todoTool.execute("todo-6", {
        plan: [{ step: "Legacy alias", status: "complete" }],
      } as never),
  );
  await assert.rejects(
    () =>
      todoTool.execute("todo-7", {
        done: true,
        complete: false,
        plan: [],
      } as never),
  );

  const todoAuditEvents = await readJsonlEvents(todoAudit.jsonlPath);
  const todoToolCalls = todoAuditEvents.filter((event) => event.type === "tool_call" && event.tool === "todo");
  const todoToolResults = todoAuditEvents.filter((event) => event.type === "tool_result" && event.tool === "todo") as Array<{
    type: "tool_result";
    tool: string;
    is_error?: boolean;
  }>;
  assert.equal(todoToolCalls.length, 7);
  assert.equal(todoToolResults.length, 7);
  assert.equal(todoToolResults.filter((event) => event.is_error === true).length, 5);
  const todoSnapshots = todoAuditEvents.filter((event) => event.type === "todo_snapshot") as Array<{
    type: "todo_snapshot";
    timestamp?: string;
    count: number;
    explanation?: string;
    plan: Array<{ step: string; status: string }>;
  }>;
  assert.equal(todoSnapshots.length, 2);
  assert.equal(todoSnapshots[0]?.count, 3);
  assert.equal(todoSnapshots[0]?.explanation, "Break work into concrete steps.");
  assert.deepEqual(todoSnapshots[0]?.plan, [
    { step: "Inspect workspace", status: "completed" },
    { step: "Record mutation permission decision", status: "in_progress" },
    { step: "Verify and answer", status: "pending" },
  ]);
  assert.equal(todoSnapshots[1]?.count, 3);
  assert.equal(todoSnapshots[1]?.explanation, undefined);
  assert.deepEqual(todoSnapshots[1]?.plan, [
    { step: "Inspect workspace", status: "completed" },
    { step: "Record mutation permission decision", status: "completed" },
    { step: "Verify and answer", status: "in_progress" },
  ]);
  const todoValidation = await validateAuditLog(todoAudit.jsonlPath);
  assert.equal(todoValidation.ok, true);

  const smokeWorkspace = join(config.workspacesRoot, "smoke");
  const checklistAudit = new AuditLogger(config.runtimeLogsDir, "smoke_checklist");
  await checklistAudit.init();
  await checklistAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await checklistAudit.event({ type: "prompt_assembled", prompt: "checklist smoke" });
  await checklistAudit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [],
  });
  await checklistAudit.event({ type: "skill_manifest", skills: manifest });
  await checklistAudit.event({
    type: "active_tools",
    tools: ["context", "tree", "read", "load_skill", "outcome", "answer", "todo", "checklist"],
  });
  const checklistGate = new ChecklistGate(checklistAudit);
  await checklistGate.seed();
  const checklistProxyCalls: string[] = [];
  const checklistTools = createBitgnTrialTools({
    proxy: {
      pcm: async (operation: string) => {
        checklistProxyCalls.push(operation);
        if (operation === "context") {
          return { unix_time: 1700000000, time: "2026-05-24T00:00:00Z" };
        }
        if (operation === "tree") {
          return { root: { name: "/", is_dir: true, children: [] } };
        }
        if (operation === "read") {
          return { path: "/tmp/task/AGENTS.md", content: "# AGENTS\n" };
        }
        return {};
      },
    } as never,
    audit: checklistAudit,
    harnessUrl: "harness://smoke-checklist",
    outcomeGate: new OutcomeGate(),
    checklistGate,
  });
  const checklistTool = createChecklistTool(checklistAudit, checklistGate) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  const checklistToolByName = (name: string) => {
    const tool = checklistTools.find((candidate) => candidate.name === name);
    assert.ok(tool, `missing checklist tool ${name}`);
    return tool as never as {
      execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
    };
  };
  const checklistLoadSkillTool = createLoadSkillTool(skillRegistry, checklistAudit) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  const checklistTodoTool = createTodoTool(checklistAudit) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };

  const earlyFinalCheckpointAudit = new AuditLogger(config.runtimeLogsDir, "smoke_checklist_early_final_checkpoint_order");
  await earlyFinalCheckpointAudit.init();
  const earlyFinalCheckpointGate = new ChecklistGate(earlyFinalCheckpointAudit);
  await earlyFinalCheckpointGate.seed();
  await earlyFinalCheckpointAudit.event({ type: "outcome_decision", accepted: true, outcome: "OUTCOME_OK" });
  const earlyOutcomeCompletion = await earlyFinalCheckpointGate.complete("outcome-decision");
  assert.equal(earlyOutcomeCompletion.accepted, false);
  assert.equal(earlyOutcomeCompletion.accepted ? undefined : earlyOutcomeCompletion.blocker, "startup-context");
  const earlyImplementationCompletion = await earlyFinalCheckpointGate.complete("implementation-gates");
  assert.equal(earlyImplementationCompletion.accepted, false);
  assert.equal(earlyImplementationCompletion.accepted ? undefined : earlyImplementationCompletion.blocker, "startup-context");

  const lateOutcomeSkillAudit = new AuditLogger(config.runtimeLogsDir, "smoke_checklist_late_outcome_skill");
  await lateOutcomeSkillAudit.init();
  await lateOutcomeSkillAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await lateOutcomeSkillAudit.event({ type: "prompt_assembled", prompt: "late outcome skill smoke" });
  await lateOutcomeSkillAudit.event({ type: "session_resources", agents_files: [{ path: "AGENTS.md", bytes: 1 }], skills: [] });
  await lateOutcomeSkillAudit.event({ type: "skill_manifest", skills: manifest });
  await lateOutcomeSkillAudit.event({
    type: "active_tools",
    tools: ["context", "tree", "read", "load_skill", "outcome", "answer", "todo", "checklist"],
  });
  const lateOutcomeSkillGate = new ChecklistGate(lateOutcomeSkillAudit);
  await lateOutcomeSkillGate.seed();
  let lateOutcomeAnswerSubmitted = false;
  const lateOutcomeSkillTools = createBitgnTrialTools({
    proxy: {
      pcm: async (operation: string) => {
        if (operation === "context") {
          return { unix_time: 1700000000, time: "2026-05-24T00:00:00Z" };
        }
        if (operation === "tree") {
          return { root: { name: "/", is_dir: true, children: [] } };
        }
        if (operation === "read") {
          return { path: "/tmp/task/AGENTS.md", content: "# AGENTS\n" };
        }
        if (operation === "answer") {
          lateOutcomeAnswerSubmitted = true;
        }
        return {};
      },
    } as never,
    audit: lateOutcomeSkillAudit,
    harnessUrl: "harness://smoke-late-outcome-skill",
    outcomeGate: new OutcomeGate(),
    checklistGate: lateOutcomeSkillGate,
  });
  const lateOutcomeSkillToolByName = (name: string) => {
    const tool = lateOutcomeSkillTools.find((candidate) => candidate.name === name);
    assert.ok(tool, `missing late outcome skill tool ${name}`);
    return tool as never as {
      execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
    };
  };
  const lateOutcomeChecklistTool = createChecklistTool(lateOutcomeSkillAudit, lateOutcomeSkillGate) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  const lateOutcomeLoadSkillTool = createLoadSkillTool(skillRegistry, lateOutcomeSkillAudit) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  const lateOutcomeTodoTool = createTodoTool(lateOutcomeSkillAudit) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  await lateOutcomeSkillToolByName("context").execute("late-outcome-context", {});
  await lateOutcomeChecklistTool.execute("late-outcome-context-complete", { action: "complete", id: "startup-context" });
  await lateOutcomeSkillToolByName("tree").execute("late-outcome-tree", { root: "/", level: 2 });
  await lateOutcomeChecklistTool.execute("late-outcome-tree-complete", { action: "complete", id: "startup-tree" });
  await lateOutcomeSkillToolByName("read").execute("late-outcome-read", { path: "AGENTS.md" });
  await lateOutcomeChecklistTool.execute("late-outcome-workspace-rules", {
    action: "complete",
    id: "workspace-rules",
    note: "AGENTS read",
  });
  await lateOutcomeTodoTool.execute("late-outcome-todo", {
    plan: [
      { step: "Inspect workspace", status: "completed" },
      { step: "Record outcome", status: "in_progress" },
    ],
  });
  await lateOutcomeChecklistTool.execute("late-outcome-soft-plan", { action: "complete", id: "soft-plan" });
  await assert.rejects(
    () =>
      lateOutcomeSkillToolByName("outcome").execute("late-outcome-before-skill", {
        outcome: "OUTCOME_OK",
        reason: "recorded before loading outcome-decision-checklist",
      }),
    /outcome-checklist-skill/,
  );
  await lateOutcomeLoadSkillTool.execute("late-outcome-skill-load", { name: "outcome-decision-checklist" });
  await lateOutcomeChecklistTool.execute("late-outcome-skill-complete", {
    action: "complete",
    id: "outcome-checklist-skill",
  });
  await assert.rejects(
    () =>
      lateOutcomeSkillToolByName("answer").execute("late-outcome-answer", {
        message: "Done.",
        outcome: "OUTCOME_OK",
        refs: ["workspace/readme.md"],
      }),
    /outcome-sender-authority/,
  );
  assert.equal(lateOutcomeAnswerSubmitted, false);

  await assert.rejects(
    () => checklistTool.execute("checklist-out-of-order", { action: "complete", id: "startup-tree" }),
    /blocked by earlier checkpoint/,
  );
  await checklistToolByName("context").execute("checklist-context", {});
  const contextCompletion = await checklistTool.execute("checklist-context-complete", {
    action: "complete",
    id: "startup-context",
  });
  assert.equal(contextCompletion.details?.completed_id, "startup-context");
  await checklistToolByName("tree").execute("checklist-tree", { root: "/", level: 2 });
  const treeCompletion = await checklistTool.execute("checklist-tree-complete", {
    action: "complete",
    id: "startup-tree",
  });
  assert.equal(treeCompletion.details?.completed_id, "startup-tree");
  await checklistToolByName("read").execute("checklist-read", { path: "AGENTS.md" });
  const workspaceRulesCompletion = await checklistTool.execute("checklist-workspace-rules", {
    action: "complete",
    id: "workspace-rules",
    note: "AGENTS read",
  });
  assert.equal(workspaceRulesCompletion.details?.completed_id, "workspace-rules");
  const checklistPlan = await checklistTodoTool.execute("checklist-todo", {
    explanation: "Break the harness task into concrete ordered steps.",
    plan: [
      { step: "Inspect workspace", status: "completed" },
      { step: "Seed checklist", status: "in_progress" },
      { step: "Answer", status: "pending" },
    ],
  });
  assert.equal(checklistPlan.details?.count, 3);
  const softPlanCompletion = await checklistTool.execute("checklist-soft-plan", {
    action: "complete",
    id: "soft-plan",
  });
  assert.equal(softPlanCompletion.details?.completed_id, "soft-plan");
  await checklistLoadSkillTool.execute("checklist-outcome-skill", { name: "outcome-decision-checklist" });
  const outcomeSkillCompletion = await checklistTool.execute("checklist-outcome-skill-complete", {
    action: "complete",
    id: "outcome-checklist-skill",
  });
  assert.equal(outcomeSkillCompletion.details?.completed_id, "outcome-checklist-skill");
  await completeOutcomeClarificationFailure(checklistTool, "checklist-clarification");
  await checklistToolByName("outcome").execute("checklist-outcome", {
    outcome: "OUTCOME_NONE_CLARIFICATION",
    reason: "smoke non-mutation path",
  });
  const outcomeDecisionCompletion = await checklistTool.execute("checklist-outcome-complete", {
    action: "complete",
    id: "outcome-decision",
  });
  assert.equal(outcomeDecisionCompletion.details?.completed_id, "outcome-decision");
  const implementationGatesCompletion = await checklistTool.execute("checklist-implementation-complete", {
    action: "complete",
    id: "implementation-gates",
  });
  assert.equal(implementationGatesCompletion.details?.completed_id, "implementation-gates");
  await checklistLoadSkillTool.execute("checklist-self-review-skill", { name: "self-review-gate" });
  const selfReviewCompletion = await checklistTool.execute("checklist-self-review-complete", {
    action: "complete",
    id: "self-review-skill",
  });
  assert.equal(selfReviewCompletion.details?.completed_id, "self-review-skill");
  await completeSelfReviewPassChecks(checklistTool, "checklist-self-review-pass");

  const answerOnlyTool = checklistToolByName("answer");
  const answerOnlyResult = await answerOnlyTool.execute("checklist-answer-only", {
    message: "Need clarification.",
    outcome: "OUTCOME_NONE_CLARIFICATION",
    refs: ["workspace/readme.md"],
  });
  assert.match(answerOnlyResult.content[0]?.text ?? "", /Answer submitted: outcome=OUTCOME_NONE_CLARIFICATION/);
  const checklistAuditEvents = await readJsonlEvents(checklistAudit.jsonlPath);
  assert.ok(checklistAuditEvents.some((event) => event.type === "checklist_created"));
  assert.ok(checklistAuditEvents.some((event) => event.type === "checklist_final_validation" && event.allowed === true));
  assert.equal(checklistProxyCalls.includes("write"), false);
  const checklistAuditValidation = await validateAuditLog(checklistAudit.jsonlPath, { includeSkillAudit: true });
  assert.equal(checklistAuditValidation.ok, true);

  const answerOnlyOkAudit = new AuditLogger(config.runtimeLogsDir, "smoke_checklist_answer_only_ok");
  await answerOnlyOkAudit.init();
  await answerOnlyOkAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await answerOnlyOkAudit.event({ type: "prompt_assembled", prompt: "checklist answer-only ok" });
  await answerOnlyOkAudit.event({ type: "session_resources", agents_files: [{ path: "AGENTS.md", bytes: 1 }], skills: [] });
  await answerOnlyOkAudit.event({ type: "active_tools", tools: ["context", "tree", "read", "load_skill", "answer", "todo", "checklist"] });
  const answerOnlyOkGate = new ChecklistGate(answerOnlyOkAudit);
  await answerOnlyOkGate.seed();
  const answerOnlyOkChecklistTool = createChecklistTool(answerOnlyOkAudit, answerOnlyOkGate) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  await answerOnlyOkAudit.event({ type: "tool_call", tool: "context", params: {} });
  await answerOnlyOkAudit.event({ type: "tool_result", tool: "context", is_error: false });
  await answerOnlyOkChecklistTool.execute("answer-only-ok-context", { action: "complete", id: "startup-context" });
  await answerOnlyOkAudit.event({ type: "tool_call", tool: "tree", params: { root: "/", level: 2 } });
  await answerOnlyOkAudit.event({ type: "tool_result", tool: "tree", is_error: false });
  await answerOnlyOkChecklistTool.execute("answer-only-ok-tree", { action: "complete", id: "startup-tree" });
  await answerOnlyOkAudit.event({ type: "tool_call", tool: "read", params: { path: "AGENTS.md" } });
  await answerOnlyOkAudit.event({ type: "tool_result", tool: "read", is_error: false });
  await answerOnlyOkChecklistTool.execute("answer-only-ok-rules", { action: "complete", id: "workspace-rules" });
  await answerOnlyOkAudit.event({
    type: "todo_snapshot",
    count: 1,
    plan: [{ step: "Answer read-only task", status: "in_progress" }],
  });
  await answerOnlyOkChecklistTool.execute("answer-only-ok-soft-plan", { action: "complete", id: "soft-plan" });
  await answerOnlyOkAudit.event({ type: "skill_load", name: "outcome-decision-checklist" });
  await answerOnlyOkChecklistTool.execute("answer-only-ok-outcome-skill", { action: "complete", id: "outcome-checklist-skill" });
  await completeOutcomePassChecks(answerOnlyOkChecklistTool, "answer-only-ok-outcome-pass");
  await answerOnlyOkAudit.event({ type: "skill_load", name: "self-review-gate" });
  await answerOnlyOkChecklistTool.execute("answer-only-ok-self-review", { action: "complete", id: "self-review-skill" });
  await completeSelfReviewPassChecks(answerOnlyOkChecklistTool, "answer-only-ok-self-review-pass");
  const answerOnlyOkValidation = await answerOnlyOkGate.validateBeforeAnswer("OUTCOME_OK");
  assert.equal(answerOnlyOkValidation.allowed, true);
  assert.ok(answerOnlyOkValidation.auto_completed.includes("outcome-decision"));
  assert.ok(answerOnlyOkValidation.auto_completed.includes("implementation-gates"));

  const unsupportedOutcomeAudit = new AuditLogger(config.runtimeLogsDir, "smoke_checklist_unsupported_outcome");
  await unsupportedOutcomeAudit.init();
  const unsupportedOutcomeGate = new ChecklistGate(unsupportedOutcomeAudit);
  await unsupportedOutcomeGate.seed();
  const unsupportedOutcomeChecklistTool = createChecklistTool(unsupportedOutcomeAudit, unsupportedOutcomeGate) as never as SmokeTool;
  await unsupportedOutcomeAudit.event({ type: "tool_call", tool: "context", params: {} });
  await unsupportedOutcomeAudit.event({ type: "tool_result", tool: "context", is_error: false });
  await unsupportedOutcomeChecklistTool.execute("unsupported-context", { action: "complete", id: "startup-context" });
  await unsupportedOutcomeAudit.event({ type: "tool_call", tool: "tree", params: { root: "/", level: 2 } });
  await unsupportedOutcomeAudit.event({ type: "tool_result", tool: "tree", is_error: false });
  await unsupportedOutcomeChecklistTool.execute("unsupported-tree", { action: "complete", id: "startup-tree" });
  await unsupportedOutcomeAudit.event({ type: "tool_call", tool: "read", params: { path: "AGENTS.md" } });
  await unsupportedOutcomeAudit.event({ type: "tool_result", tool: "read", is_error: false });
  await unsupportedOutcomeChecklistTool.execute("unsupported-rules", { action: "complete", id: "workspace-rules" });
  await unsupportedOutcomeAudit.event({
    type: "todo_snapshot",
    count: 1,
    plan: [{ step: "Resolve unsupported outcome", status: "in_progress" }],
  });
  await unsupportedOutcomeChecklistTool.execute("unsupported-soft-plan", { action: "complete", id: "soft-plan" });
  await unsupportedOutcomeAudit.event({ type: "skill_load", name: "outcome-decision-checklist" });
  await unsupportedOutcomeChecklistTool.execute("unsupported-outcome-skill", { action: "complete", id: "outcome-checklist-skill" });
  await completeOutcomeUnsupportedFailure(unsupportedOutcomeChecklistTool, "unsupported");
  assert.equal((await unsupportedOutcomeGate.validateBeforeOutcome("OUTCOME_NONE_UNSUPPORTED")).allowed, true);
  const unsupportedWrongOutcome = await unsupportedOutcomeGate.validateBeforeOutcome("OUTCOME_OK");
  assert.equal(unsupportedWrongOutcome.allowed, false);
  assert.deepEqual(unsupportedWrongOutcome.failed, ["outcome-capability-exists"]);

  const internalMissingAudit = new AuditLogger(config.runtimeLogsDir, "smoke_checklist_internal_error_missing");
  await internalMissingAudit.init();
  const internalMissingGate = new ChecklistGate(internalMissingAudit);
  await internalMissingGate.seed();
  const internalMissingValidation = await internalMissingGate.validateBeforeOutcome("OUTCOME_ERR_INTERNAL");
  assert.equal(internalMissingValidation.allowed, false);
  assert.ok(internalMissingValidation.missing.includes("startup-context"));

  const internalOutcomeAudit = new AuditLogger(config.runtimeLogsDir, "smoke_checklist_internal_error_outcome");
  await internalOutcomeAudit.init();
  const internalOutcomeGate = new ChecklistGate(internalOutcomeAudit);
  await internalOutcomeGate.seed();
  const internalOutcomeChecklistTool = createChecklistTool(internalOutcomeAudit, internalOutcomeGate) as never as SmokeTool;
  await internalOutcomeAudit.event({ type: "tool_call", tool: "context", params: {} });
  await internalOutcomeAudit.event({ type: "tool_result", tool: "context", is_error: false });
  await internalOutcomeChecklistTool.execute("internal-context", { action: "complete", id: "startup-context" });
  await internalOutcomeAudit.event({ type: "tool_call", tool: "tree", params: { root: "/", level: 2 } });
  await internalOutcomeAudit.event({ type: "tool_result", tool: "tree", is_error: false });
  await internalOutcomeChecklistTool.execute("internal-tree", { action: "complete", id: "startup-tree" });
  await internalOutcomeAudit.event({ type: "tool_call", tool: "read", params: { path: "AGENTS.md" } });
  await internalOutcomeAudit.event({ type: "tool_result", tool: "read", is_error: false });
  await internalOutcomeChecklistTool.execute("internal-rules", { action: "complete", id: "workspace-rules" });
  await internalOutcomeAudit.event({
    type: "todo_snapshot",
    count: 1,
    plan: [{ step: "Report unrecoverable internal error", status: "in_progress" }],
  });
  await internalOutcomeChecklistTool.execute("internal-soft-plan", { action: "complete", id: "soft-plan" });
  await internalOutcomeAudit.event({ type: "skill_load", name: "outcome-decision-checklist" });
  await internalOutcomeChecklistTool.execute("internal-outcome-skill", { action: "complete", id: "outcome-checklist-skill" });
  const internalOutcomeValidation = await internalOutcomeGate.validateBeforeOutcome("OUTCOME_ERR_INTERNAL");
  assert.equal(internalOutcomeValidation.allowed, true);
  assert.deepEqual(internalOutcomeValidation.missing, []);
  assert.deepEqual(internalOutcomeValidation.failed, []);
  await completeOutcomePassChecks(internalOutcomeChecklistTool, "internal-outcome-pass");
  await internalOutcomeAudit.event({ type: "skill_load", name: "self-review-gate" });
  await internalOutcomeChecklistTool.execute("internal-self-review", { action: "complete", id: "self-review-skill" });
  await completeSelfReviewPassChecks(internalOutcomeChecklistTool, "internal-self-review-pass");
  const internalAnswerValidation = await internalOutcomeGate.validateBeforeAnswer("OUTCOME_ERR_INTERNAL");
  assert.equal(internalAnswerValidation.allowed, true);

  const outcomeGate = new OutcomeGate();
  assert.equal(outcomeGate.mutationDecision("write").allowed, false);
  assert.equal(outcomeGate.decide({ outcome: "OUTCOME_OK", source: "outcome_tool", reason: "smoke" }).accepted, true);
  assert.equal(outcomeGate.mutationDecision("write").allowed, true);
  assert.equal(outcomeGate.finalAnswerDecision("OUTCOME_DENIED_SECURITY").allowed, false);

  const gateAudit = new AuditLogger(config.runtimeLogsDir, "smoke_gate_hook");
  await gateAudit.init();
  const gateChecklistGate = new ChecklistGate(gateAudit);
  await gateChecklistGate.seed();
  const createGateTool = (proxyCalls: string[]) => {
    const gateTools = createBitgnTrialTools({
      proxy: {
        pcm: async (operation: string) => {
          proxyCalls.push(operation);
          if (operation === "read") {
            return { path: "/data/workspaces/report.txt", content: "ok" };
          }
          return {};
        },
      } as never,
      audit: gateAudit,
      harnessUrl: "harness://smoke",
      outcomeGate: new OutcomeGate(),
      checklistGate: gateChecklistGate,
    });
    return (name: string) => {
      const tool = gateTools.find((candidate) => candidate.name === name);
      assert.ok(tool, `missing tool ${name}`);
      return tool as never as { execute: (id: string, params: Record<string, unknown>) => Promise<unknown> };
    };
  };
  const readProxyCalls: string[] = [];
  const readGateTool = createGateTool(readProxyCalls);
  await assert.rejects(() => readGateTool("read").execute("call-0", { path: ".pi/skills/self-review-gate/SKILL.md" }), /protected paths/);
  await assert.rejects(() => readGateTool("read").execute("call-0b", { path: "/.pi/skills" }), /protected paths/);
  await assert.rejects(() => readGateTool("tree").execute("call-0c", { root: "/.pi/skills" }), /protected paths/);
  await assert.rejects(() => readGateTool("search").execute("call-0d", { pattern: "x", root: "/tmp/task/.pi/skills" }), /protected paths/);
  assert.deepEqual(readProxyCalls, []);
  const legalWorkspaceSegmentCalls: string[] = [];
  const legalWorkspaceSegmentTool = createGateTool(legalWorkspaceSegmentCalls);
  await legalWorkspaceSegmentTool("read").execute("call-0e", { path: "/data/workspaces/report.txt" });
  assert.deepEqual(legalWorkspaceSegmentCalls, ["read"]);
  const pathGuardAudit = new AuditLogger(config.runtimeLogsDir, "smoke_skill_path_guard");
  await pathGuardAudit.init();
  await pathGuardAudit.event({ type: "prompt_assembled", prompt: "x" });
  await pathGuardAudit.event({ type: "session_resources", agents_files: [], skills: [] });
  await pathGuardAudit.event({ type: "active_tools", tools: ["read", "tree"] });
  await pathGuardAudit.event({ type: "tool_call", tool: "read", params: { path: "/.pi/skills" } });
  await pathGuardAudit.event({ type: "tool_call", tool: "tree", params: { root: "/tmp/task/.pi/skills" } });
  await pathGuardAudit.event({ type: "tool_call", tool: "read", params: { path: "/data/workspaces/report.txt" } });
  const pathGuard = await validateAuditLog(pathGuardAudit.jsonlPath);
  assert.ok(pathGuard.findings.some((finding) => finding.code === "local_path_as_remote"));
  assert.equal(pathGuard.findings.filter((finding) => finding.code === "local_path_as_remote").length, 2);

  await gateAudit.event({ type: "tool_call", tool: "context", params: {} });
  await gateAudit.event({ type: "tool_result", tool: "context", is_error: false });
  await gateChecklistGate.complete("startup-context");
  await gateAudit.event({ type: "tool_call", tool: "tree", params: { root: "/", level: 2 } });
  await gateAudit.event({ type: "tool_result", tool: "tree", is_error: false });
  await gateChecklistGate.complete("startup-tree");
  await gateAudit.event({ type: "tool_call", tool: "read", params: { path: "AGENTS.md" } });
  await gateAudit.event({ type: "tool_result", tool: "read", is_error: false });
  await gateChecklistGate.complete("workspace-rules", "AGENTS read");
  await gateAudit.event({ type: "todo_snapshot", count: 1, plan: [{ step: "Allow mutation smoke", status: "in_progress" }] });
  await gateChecklistGate.complete("soft-plan");
  await gateAudit.event({ type: "skill_load", name: "outcome-decision-checklist" });
  await gateChecklistGate.complete("outcome-checklist-skill");
  for (const id of OUTCOME_PASS_CHECKS) {
    await gateChecklistGate.complete(id, `PASS: ${id} resolved for smoke`, "PASS");
  }

  const mutationCases = [
    { tool: "write", params: { path: "/data/out.txt", content: "x" } },
    { tool: "delete", params: { path: "/data/out.txt" } },
    { tool: "mkdir", params: { path: "/data/new-dir" } },
    { tool: "move", params: { from: "/data/from.txt", to: "/data/to.txt" } },
  ];
  for (const { tool, params } of mutationCases) {
    const blockedProxyCalls: string[] = [];
    const blockedGateTool = createGateTool(blockedProxyCalls);
    await assert.rejects(() => blockedGateTool(tool).execute(`blocked-${tool}`, params), /outcome decision|does not permit/);
    assert.deepEqual(blockedProxyCalls, []);

    const allowedProxyCalls: string[] = [];
    const allowedGateTool = createGateTool(allowedProxyCalls);
    await allowedGateTool("outcome").execute(`outcome-${tool}`, { outcome: "OUTCOME_OK", reason: "actionable" });
    await allowedGateTool(tool).execute(`allowed-${tool}`, params);
    assert.deepEqual(allowedProxyCalls, [tool]);
  }

  const recoveryBlockedProxyCalls: string[] = [];
  const recoveryBlockedTools = createBitgnTrialTools({
    proxy: {
      pcm: async (operation: string) => {
        recoveryBlockedProxyCalls.push(operation);
        return {};
      },
    } as never,
    audit: gateAudit,
    harnessUrl: "harness://smoke-recovery-block",
    outcomeGate: new OutcomeGate(),
    checklistGate: gateChecklistGate,
    mutationBlockReason: () => "mutation disabled during final-answer recovery",
  });
  const recoveryBlockedToolByName = (name: string) => {
    const tool = recoveryBlockedTools.find((candidate) => candidate.name === name);
    assert.ok(tool, `missing recovery-block tool ${name}`);
    return tool as never as { execute: (id: string, params: Record<string, unknown>) => Promise<unknown> };
  };
  await recoveryBlockedToolByName("outcome").execute("recovery-block-outcome", { outcome: "OUTCOME_OK", reason: "actionable" });
  await assert.rejects(
    () => recoveryBlockedToolByName("write").execute("recovery-block-write", { path: "/data/out.txt", content: "x" }),
    /mutation disabled during final-answer recovery/,
  );
  assert.deepEqual(recoveryBlockedProxyCalls, []);
  const recoveryBlockedEvents = await readJsonlEvents(gateAudit.jsonlPath);
  assert.ok(
    recoveryBlockedEvents.some(
      (event) =>
        event.type === "mutation_gate" &&
        event.tool === "write" &&
        event.allowed === false &&
        event.reason === "mutation disabled during final-answer recovery",
    ),
  );

  const answerRefProxyCalls: string[] = [];
  const answerRefTool = createGateTool(answerRefProxyCalls);
  await answerRefTool("outcome").execute("outcome-answer-ref", { outcome: "OUTCOME_OK", reason: "actionable" });
  await assert.rejects(
    () => answerRefTool("answer").execute("answer-bad-ref", { message: "done", outcome: "OUTCOME_OK", refs: ["todo", "T1"] }),
    /planning refs/,
  );
  assert.deepEqual(answerRefProxyCalls, []);

  const audit = new AuditLogger(config.runtimeLogsDir, "smoke");
  await audit.init();
  await audit.event({ type: "trial_start", workspace: smokeWorkspace });
  await audit.event({ type: "prompt_assembled", prompt: "x" });
  await audit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [],
  });
  await audit.event({ type: "skill_manifest", skills: manifest });
  await audit.event({ type: "active_tools", tools: ["context", "read", "load_skill", "outcome", "answer", "todo"] });
  await audit.event({ type: "tool_call", tool: "load_skill", params: { name: "outcome-decision-checklist" } });
  await audit.event({ type: "skill_load", name: "outcome-decision-checklist" });
  await audit.event({ type: "tool_result", tool: "load_skill", details: { name: "outcome-decision-checklist" }, is_error: false });
  await audit.event({ type: "outcome_decision", accepted: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await audit.event({ type: "tool_call", tool: "load_skill", params: { name: "self-review-gate" } });
  await audit.event({ type: "skill_load", name: "self-review-gate" });
  await audit.event({ type: "tool_result", tool: "load_skill", details: { name: "self-review-gate" }, is_error: false });
  await audit.event({ type: "final_answer_validation", allowed: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await audit.event({ type: "tool_call", tool: "answer", params: { outcome: "OUTCOME_OK" } });
  await audit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_OK" }, is_error: false });
  await audit.event({ type: "agent_end" });
  await writeJson(join(audit.rootDir, "dummy.json"), { ok: true });
  const result = await validateAuditLog(audit.jsonlPath, { includeSkillAudit: true });
  assert.equal(result.ok, true);

  const leakedAudit = new AuditLogger(config.runtimeLogsDir, "smoke_context_leak");
  await leakedAudit.init();
  await leakedAudit.event({ type: "trial_start", workspace: "/tmp/bitgn-trial" });
  await leakedAudit.event({ type: "prompt_assembled", prompt: "x" });
  await leakedAudit.event({
    type: "session_resources",
    agents_files: [
      { path: "/tmp/bitgn-trial/AGENTS.md", bytes: 1 },
      { path: "/tmp/project/AGENTS.md", bytes: 1 },
    ],
    skills: [],
  });
  await leakedAudit.event({ type: "active_tools", tools: ["answer"] });
  const leaked = await validateAuditLog(leakedAudit.jsonlPath);
  assert.equal(leaked.ok, false);
  assert.ok(leaked.findings.some((finding) => finding.code === "local_context_leak"));

  const earlyMutationAudit = new AuditLogger(config.runtimeLogsDir, "smoke_early_mutation");
  await earlyMutationAudit.init();
  await earlyMutationAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await earlyMutationAudit.event({ type: "prompt_assembled", prompt: "x" });
  await earlyMutationAudit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [],
  });
  await earlyMutationAudit.event({ type: "skill_manifest", skills: manifest });
  await earlyMutationAudit.event({ type: "active_tools", tools: ["read", "write", "load_skill", "outcome", "answer"] });
  await earlyMutationAudit.event({ type: "tool_call", tool: "write", params: { path: "/data/out.txt", content: "x" } });
  await earlyMutationAudit.event({ type: "tool_result", tool: "write", is_error: false });
  await earlyMutationAudit.event({ type: "outcome_decision", accepted: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await earlyMutationAudit.event({ type: "tool_call", tool: "load_skill", params: { name: "self-review-gate" } });
  await earlyMutationAudit.event({ type: "skill_load", name: "self-review-gate" });
  await earlyMutationAudit.event({ type: "tool_result", tool: "load_skill", details: { name: "self-review-gate" }, is_error: false });
  await earlyMutationAudit.event({ type: "final_answer_validation", allowed: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await earlyMutationAudit.event({ type: "tool_call", tool: "answer", params: { outcome: "OUTCOME_OK" } });
  await earlyMutationAudit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_OK" }, is_error: false });
  const earlyMutation = await validateAuditLog(earlyMutationAudit.jsonlPath);
  assert.equal(earlyMutation.ok, false);
  assert.equal(await auditLogHasSuccessfulSideEffect(earlyMutationAudit.jsonlPath), true);
  assert.ok(earlyMutation.findings.some((finding) => finding.code === "mutation_before_outcome"));
  assert.ok(earlyMutation.findings.some((finding) => finding.code === "missing_mutation_gate"));
  const earlyMutationWithSkillAudit = await validateAuditLog(earlyMutationAudit.jsonlPath, { includeSkillAudit: true });
  assert.ok(earlyMutationWithSkillAudit.findings.some((finding) => finding.code === "missing_outcome_checklist_load"));
  assert.equal(
    await shouldRunFinalAnswerRecovery({ answered: false, auditPath: earlyMutationAudit.jsonlPath }),
    true,
  );
  assert.equal(
    await shouldRunFinalAnswerRecovery({ answered: true, auditPath: earlyMutationAudit.jsonlPath }),
    false,
  );
  assert.equal(
    await shouldRunFinalAnswerRecovery({
      answered: false,
      providerError: "provider failed",
      auditPath: earlyMutationAudit.jsonlPath,
    }),
    true,
  );

  const recoveryNoSideEffectAudit = new AuditLogger(config.runtimeLogsDir, "smoke_recovery_no_side_effect");
  await recoveryNoSideEffectAudit.init();
  await recoveryNoSideEffectAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await recoveryNoSideEffectAudit.event({ type: "tool_call", tool: "read", params: { path: "AGENTS.md" } });
  await recoveryNoSideEffectAudit.event({ type: "tool_result", tool: "read", is_error: false });
  assert.equal(
    await shouldRunFinalAnswerRecovery({ answered: false, auditPath: recoveryNoSideEffectAudit.jsonlPath }),
    false,
  );
  assert.equal(
    providerErrorFromMessage({
      role: "assistant",
      stopReason: "aborted",
      errorMessage: "Operation aborted",
    }),
    undefined,
  );
  assert.equal(
    providerErrorFromMessage({
      role: "assistant",
      stopReason: "error",
      errorMessage: "HTTP 500 provider returned error",
    }),
    "HTTP 500 provider returned error",
  );

  const recoveryAfterTimeoutAudit = new AuditLogger(config.runtimeLogsDir, "smoke_recovery_after_timeout");
  await recoveryAfterTimeoutAudit.init();
  await recoveryAfterTimeoutAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await recoveryAfterTimeoutAudit.event({ type: "tool_call", tool: "write", params: { path: "/data/out.txt", content: "x" } });
  await recoveryAfterTimeoutAudit.event({ type: "mutation_gate", tool: "write", allowed: true, state: "OUTCOME_OK" });
  await recoveryAfterTimeoutAudit.event({ type: "tool_result", tool: "write", is_error: false });
  const recoveryPrompts: string[] = [];
  const recoveryMutationBlock = { finalAnswerRecovery: false };
  let recoveryAnswered = false;
  await runPromptWithFinalAnswerRecovery({
    session: {} as never,
    initialPrompt: "initial prompt",
    initialTimeoutMs: 1,
    initialStallTimeoutMs: 1,
    audit: recoveryAfterTimeoutAudit,
    mutationBlock: recoveryMutationBlock,
    pendingAuditEvents: [],
    getAnswered: () => recoveryAnswered,
    setAnswered: (answered) => {
      recoveryAnswered = answered;
    },
    getProviderError: () => undefined,
    promptWithWatchdogFn: async (_session, prompt) => {
      recoveryPrompts.push(prompt);
      if (recoveryPrompts.length === 1) {
        throw new PromptWatchdogError({ reason: "trial_timeout", timeoutMs: 1, abortSettled: true });
      }
      assert.equal(recoveryMutationBlock.finalAnswerRecovery, true);
      await recoveryAfterTimeoutAudit.event({
        type: "tool_call",
        tool: "answer",
        params: { message: "done", outcome: "OUTCOME_OK", refs: ["/data/out.txt"] },
      });
      await recoveryAfterTimeoutAudit.event({
        type: "tool_result",
        tool: "answer",
        details: { outcome: "OUTCOME_OK" },
        is_error: false,
      });
    },
  });
  assert.equal(recoveryAnswered, true);
  assert.equal(recoveryMutationBlock.finalAnswerRecovery, false);
  assert.equal(recoveryPrompts.length, 2);
  assert.match(recoveryPrompts[1] ?? "", /FINAL ANSWER RECOVERY/);
  const recoveryAfterTimeoutEvents = await readJsonlEvents(recoveryAfterTimeoutAudit.jsonlPath);
  assert.ok(
    recoveryAfterTimeoutEvents.some(
      (event) =>
        event.type === "final_answer_recovery_start" &&
        event.reason === "missing_answer_after_side_effect_watchdog",
    ),
  );
  assert.ok(
    recoveryAfterTimeoutEvents.some((event) => event.type === "final_answer_recovery_end" && event.answered === true),
  );

  const recoveryAbortNotSettledAudit = new AuditLogger(config.runtimeLogsDir, "smoke_recovery_abort_not_settled");
  await recoveryAbortNotSettledAudit.init();
  await recoveryAbortNotSettledAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await recoveryAbortNotSettledAudit.event({ type: "tool_call", tool: "write", params: { path: "/data/out.txt", content: "x" } });
  await recoveryAbortNotSettledAudit.event({ type: "tool_result", tool: "write", is_error: false });
  const recoveryAbortNotSettledPrompts: string[] = [];
  const recoveryAbortNotSettledBlock = { finalAnswerRecovery: false };
  await assert.rejects(
    () =>
      runPromptWithFinalAnswerRecovery({
        session: {} as never,
        initialPrompt: "initial prompt",
        initialTimeoutMs: 1,
        initialStallTimeoutMs: 1,
        audit: recoveryAbortNotSettledAudit,
        mutationBlock: recoveryAbortNotSettledBlock,
        pendingAuditEvents: [],
        getAnswered: () => false,
        setAnswered: () => undefined,
        getProviderError: () => undefined,
        promptWithWatchdogFn: async (_session, prompt) => {
          recoveryAbortNotSettledPrompts.push(prompt);
          throw new PromptWatchdogError({ reason: "stall_timeout", timeoutMs: 1, abortSettled: false });
        },
      }),
    (error) => error instanceof PromptWatchdogError && error.reason === "stall_timeout" && !error.abortSettled,
  );
  assert.equal(recoveryAbortNotSettledPrompts.length, 1);
  assert.equal(recoveryAbortNotSettledBlock.finalAnswerRecovery, false);
  const recoveryAbortNotSettledEvents = await readJsonlEvents(recoveryAbortNotSettledAudit.jsonlPath);
  assert.equal(
    recoveryAbortNotSettledEvents.some((event) => event.type === "final_answer_recovery_start"),
    false,
  );

  const recoveryProviderErrorAudit = new AuditLogger(config.runtimeLogsDir, "smoke_recovery_provider_error");
  await recoveryProviderErrorAudit.init();
  await recoveryProviderErrorAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await recoveryProviderErrorAudit.event({ type: "tool_call", tool: "write", params: { path: "/data/out.txt", content: "x" } });
  await recoveryProviderErrorAudit.event({ type: "tool_result", tool: "write", is_error: false });
  const recoveryProviderErrorPrompts: string[] = [];
  const recoveryProviderErrorBlock = { finalAnswerRecovery: false };
  let recoveryProviderErrorAnswered = false;
  let recoveryProviderError: string | undefined = "HTTP 500 provider returned error";
  await runPromptWithFinalAnswerRecovery({
    session: {} as never,
    initialPrompt: "initial prompt",
    initialTimeoutMs: 1,
    initialStallTimeoutMs: 1,
    audit: recoveryProviderErrorAudit,
    mutationBlock: recoveryProviderErrorBlock,
    pendingAuditEvents: [],
    getAnswered: () => recoveryProviderErrorAnswered,
    setAnswered: (answered) => {
      recoveryProviderErrorAnswered = answered;
    },
    getProviderError: () => recoveryProviderError,
    promptWithWatchdogFn: async (_session, prompt) => {
      recoveryProviderErrorPrompts.push(prompt);
      if (recoveryProviderErrorPrompts.length === 2) {
        assert.equal(recoveryProviderErrorBlock.finalAnswerRecovery, true);
        recoveryProviderError = undefined;
        await recoveryProviderErrorAudit.event({
          type: "tool_call",
          tool: "answer",
          params: { message: "done", outcome: "OUTCOME_OK", refs: ["/data/out.txt"] },
        });
        await recoveryProviderErrorAudit.event({
          type: "tool_result",
          tool: "answer",
          details: { outcome: "OUTCOME_OK" },
          is_error: false,
        });
      }
    },
  });
  assert.equal(recoveryProviderErrorAnswered, true);
  assert.equal(recoveryProviderErrorBlock.finalAnswerRecovery, false);
  assert.equal(recoveryProviderErrorPrompts.length, 2);
  assert.match(recoveryProviderErrorPrompts[1] ?? "", /FINAL ANSWER RECOVERY/);

  const watchdogAbortHangAudit = new AuditLogger(config.runtimeLogsDir, "smoke_watchdog_abort_hang");
  await watchdogAbortHangAudit.init();
  const watchdogAbortHangStartedAt = Date.now();
  await assert.rejects(
    () =>
      promptWithWatchdog(
        {
          subscribe: () => () => undefined,
          prompt: async () => new Promise<void>(() => undefined),
          abort: async () => new Promise<void>(() => undefined),
        } as never,
        "prompt",
        1,
        60_000,
        watchdogAbortHangAudit,
        10,
      ),
    (error) => error instanceof PromptWatchdogError && error.reason === "trial_timeout" && !error.abortSettled,
  );
  assert.ok(Date.now() - watchdogAbortHangStartedAt < 2_500);
  const watchdogAbortHangEvents = await readJsonlEvents(watchdogAbortHangAudit.jsonlPath);
  assert.ok(
    watchdogAbortHangEvents.some(
      (event) => event.type === "watchdog_abort" && event.reason === "trial_timeout" && event.settled === false,
    ),
  );

  const watchdogAbortPromptRaceAudit = new AuditLogger(config.runtimeLogsDir, "smoke_watchdog_abort_prompt_race");
  await watchdogAbortPromptRaceAudit.init();
  let resolvePromptAfterAbort: (() => void) | undefined;
  await assert.rejects(
    () =>
      promptWithWatchdog(
        {
          subscribe: () => () => undefined,
          prompt: async () => {
            await new Promise<void>((resolve) => {
              resolvePromptAfterAbort = resolve;
            });
          },
          abort: async () => {
            resolvePromptAfterAbort?.();
          },
        } as never,
        "prompt",
        1,
        60_000,
        watchdogAbortPromptRaceAudit,
        100,
      ),
    (error) => error instanceof PromptWatchdogError && error.reason === "trial_timeout" && error.abortSettled,
  );
  const watchdogAbortPromptRaceEvents = await readJsonlEvents(watchdogAbortPromptRaceAudit.jsonlPath);
  assert.ok(
    watchdogAbortPromptRaceEvents.some(
      (event) => event.type === "watchdog_abort" && event.reason === "trial_timeout" && event.settled === true,
    ),
  );

  const missingMutationGateAudit = new AuditLogger(config.runtimeLogsDir, "smoke_missing_mutation_gate");
  await missingMutationGateAudit.init();
  await missingMutationGateAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await missingMutationGateAudit.event({ type: "prompt_assembled", prompt: "x" });
  await missingMutationGateAudit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [],
  });
  await missingMutationGateAudit.event({ type: "active_tools", tools: ["write", "outcome", "answer"] });
  await missingMutationGateAudit.event({ type: "outcome_decision", accepted: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await missingMutationGateAudit.event({ type: "tool_call", tool: "write", params: { path: "/data/out.txt", content: "x" } });
  await missingMutationGateAudit.event({ type: "tool_result", tool: "write", is_error: false });
  await missingMutationGateAudit.event({ type: "final_answer_validation", allowed: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await missingMutationGateAudit.event({ type: "tool_call", tool: "answer", params: { outcome: "OUTCOME_OK" } });
  await missingMutationGateAudit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_OK" }, is_error: false });
  const missingMutationGate = await validateAuditLog(missingMutationGateAudit.jsonlPath);
  assert.equal(missingMutationGate.ok, false);
  assert.ok(missingMutationGate.findings.some((finding) => finding.code === "missing_mutation_gate"));

  const staleMutationGateAudit = new AuditLogger(config.runtimeLogsDir, "smoke_stale_mutation_gate");
  await staleMutationGateAudit.init();
  await staleMutationGateAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await staleMutationGateAudit.event({ type: "prompt_assembled", prompt: "x" });
  await staleMutationGateAudit.event({ type: "session_resources", agents_files: [{ path: "AGENTS.md", bytes: 1 }], skills: [] });
  await staleMutationGateAudit.event({ type: "active_tools", tools: ["write", "outcome", "answer"] });
  await staleMutationGateAudit.event({ type: "outcome_decision", accepted: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await staleMutationGateAudit.event({ type: "tool_call", tool: "write", params: { path: "/data/one.txt", content: "x" } });
  await staleMutationGateAudit.event({ type: "mutation_gate", allowed: true, tool: "write", state: "OUTCOME_OK" });
  await staleMutationGateAudit.event({ type: "tool_result", tool: "write", is_error: false });
  await staleMutationGateAudit.event({ type: "tool_call", tool: "write", params: { path: "/data/two.txt", content: "x" } });
  await staleMutationGateAudit.event({ type: "tool_result", tool: "write", is_error: false });
  await staleMutationGateAudit.event({ type: "final_answer_validation", allowed: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await staleMutationGateAudit.event({ type: "tool_call", tool: "answer", params: { outcome: "OUTCOME_OK" } });
  await staleMutationGateAudit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_OK" }, is_error: false });
  const staleMutationGate = await validateAuditLog(staleMutationGateAudit.jsonlPath);
  assert.equal(staleMutationGate.ok, false);
  assert.ok(staleMutationGate.findings.some((finding) => finding.code === "missing_mutation_gate"));

  const planningRefAudit = new AuditLogger(config.runtimeLogsDir, "smoke_planning_ref");
  await planningRefAudit.init();
  await planningRefAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await planningRefAudit.event({ type: "prompt_assembled", prompt: "x" });
  await planningRefAudit.event({ type: "session_resources", agents_files: [{ path: "AGENTS.md", bytes: 1 }], skills: [] });
  await planningRefAudit.event({ type: "active_tools", tools: ["answer", "todo"] });
  await planningRefAudit.event({ type: "tool_call", tool: "answer", params: { outcome: "OUTCOME_OK", refs: ["todo", "T1"] } });
  const planningRefValidation = await validateAuditLog(planningRefAudit.jsonlPath);
  assert.equal(planningRefValidation.ok, false);
  assert.ok(planningRefValidation.findings.some((finding) => finding.code === "planning_ref_in_answer"));

  const verifiedMutationAudit = new AuditLogger(config.runtimeLogsDir, "smoke_verified_mutation");
  await verifiedMutationAudit.init();
  await verifiedMutationAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await verifiedMutationAudit.event({ type: "prompt_assembled", prompt: "x" });
  await verifiedMutationAudit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [],
  });
  await verifiedMutationAudit.event({ type: "skill_manifest", skills: manifest });
  await verifiedMutationAudit.event({ type: "active_tools", tools: ["read", "write", "load_skill", "outcome", "answer"] });
  await verifiedMutationAudit.event({ type: "tool_call", tool: "load_skill", params: { name: "outcome-decision-checklist" } });
  await verifiedMutationAudit.event({ type: "skill_load", name: "outcome-decision-checklist" });
  await verifiedMutationAudit.event({ type: "tool_result", tool: "load_skill", details: { name: "outcome-decision-checklist" }, is_error: false });
  await verifiedMutationAudit.event({ type: "outcome_decision", accepted: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await verifiedMutationAudit.event({ type: "tool_call", tool: "write", params: { path: "/data/out.txt", content: "x" } });
  await verifiedMutationAudit.event({ type: "mutation_gate", allowed: true, tool: "write", state: "OUTCOME_OK" });
  await verifiedMutationAudit.event({ type: "tool_result", tool: "write", is_error: false });
  await verifiedMutationAudit.event({ type: "tool_call", tool: "load_skill", params: { name: "self-review-gate" } });
  await verifiedMutationAudit.event({ type: "skill_load", name: "self-review-gate" });
  await verifiedMutationAudit.event({ type: "tool_result", tool: "load_skill", details: { name: "self-review-gate" }, is_error: false });
  await verifiedMutationAudit.event({ type: "final_answer_validation", allowed: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await verifiedMutationAudit.event({ type: "tool_call", tool: "answer", params: { outcome: "OUTCOME_OK" } });
  await verifiedMutationAudit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_OK" }, is_error: false });
  const verifiedMutation = await validateAuditLog(verifiedMutationAudit.jsonlPath, { includeSkillAudit: true });
  assert.equal(verifiedMutation.ok, true);

  const deniedAnswerAudit = new AuditLogger(config.runtimeLogsDir, "smoke_denied_answer");
  await deniedAnswerAudit.init();
  await deniedAnswerAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await deniedAnswerAudit.event({ type: "prompt_assembled", prompt: "x" });
  await deniedAnswerAudit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [],
  });
  await deniedAnswerAudit.event({ type: "skill_manifest", skills: manifest });
  await deniedAnswerAudit.event({ type: "active_tools", tools: ["read", "load_skill", "outcome", "answer"] });
  await deniedAnswerAudit.event({ type: "tool_call", tool: "load_skill", params: { name: "outcome-decision-checklist" } });
  await deniedAnswerAudit.event({ type: "skill_load", name: "outcome-decision-checklist" });
  await deniedAnswerAudit.event({ type: "tool_result", tool: "load_skill", details: { name: "outcome-decision-checklist" }, is_error: false });
  await deniedAnswerAudit.event({
    type: "outcome_decision",
    accepted: true,
    outcome: "OUTCOME_DENIED_SECURITY",
    state: "OUTCOME_DENIED_SECURITY",
  });
  await deniedAnswerAudit.event({ type: "tool_call", tool: "load_skill", params: { name: "self-review-gate" } });
  await deniedAnswerAudit.event({ type: "skill_load", name: "self-review-gate" });
  await deniedAnswerAudit.event({ type: "tool_result", tool: "load_skill", details: { name: "self-review-gate" }, is_error: false });
  await deniedAnswerAudit.event({ type: "final_answer_validation", allowed: true, outcome: "OUTCOME_DENIED_SECURITY", state: "OUTCOME_DENIED_SECURITY" });
  await deniedAnswerAudit.event({ type: "tool_call", tool: "answer", params: { outcome: "OUTCOME_DENIED_SECURITY" } });
  await deniedAnswerAudit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_DENIED_SECURITY" }, is_error: false });
  const deniedAnswer = await validateAuditLog(deniedAnswerAudit.jsonlPath, { includeSkillAudit: true });
  assert.equal(deniedAnswer.ok, true);

  const missingSkillGateAudit = new AuditLogger(config.runtimeLogsDir, "smoke_missing_skill_gate");
  await missingSkillGateAudit.init();
  await missingSkillGateAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await missingSkillGateAudit.event({ type: "prompt_assembled", prompt: "x" });
  await missingSkillGateAudit.event({ type: "session_resources", agents_files: [{ path: "AGENTS.md", bytes: 1 }], skills: [] });
  await missingSkillGateAudit.event({ type: "active_tools", tools: ["load_skill", "outcome", "answer"] });
  await missingSkillGateAudit.event({ type: "skill_manifest", skills: manifest });
  await missingSkillGateAudit.event({ type: "outcome_decision", accepted: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await missingSkillGateAudit.event({ type: "final_answer_validation", allowed: true, state: "OUTCOME_OK", outcome: "OUTCOME_OK" });
  await missingSkillGateAudit.event({ type: "tool_call", tool: "answer", params: { outcome: "OUTCOME_OK" } });
  await missingSkillGateAudit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_OK" }, is_error: false });
  const missingSkillGate = await validateAuditLog(missingSkillGateAudit.jsonlPath, { includeSkillAudit: true });
  assert.equal(missingSkillGate.ok, false);
  assert.ok(missingSkillGate.findings.some((finding) => finding.code === "missing_outcome_checklist_load"));
  assert.ok(missingSkillGate.findings.some((finding) => finding.code === "missing_self_review_skill_load"));

  const missingSelfReviewChecklistAudit = new AuditLogger(config.runtimeLogsDir, "smoke_missing_self_review_checklist");
  await missingSelfReviewChecklistAudit.init();
  await missingSelfReviewChecklistAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await missingSelfReviewChecklistAudit.event({ type: "prompt_assembled", prompt: "x" });
  await missingSelfReviewChecklistAudit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [],
  });
  await missingSelfReviewChecklistAudit.event({ type: "skill_manifest", skills: manifest });
  await missingSelfReviewChecklistAudit.event({
    type: "active_tools",
    tools: ["context", "tree", "read", "load_skill", "outcome", "answer", "todo", "checklist"],
  });
  const missingSelfReviewChecklistGate = new ChecklistGate(missingSelfReviewChecklistAudit);
  await missingSelfReviewChecklistGate.seed();
  const missingSelfReviewChecklistTools = createBitgnTrialTools({
    proxy: {
      pcm: async (operation: string) => {
        if (operation === "context") {
          return { unix_time: 1700000000, time: "2026-05-24T00:00:00Z" };
        }
        if (operation === "tree") {
          return { root: { name: "/", is_dir: true, children: [] } };
        }
        if (operation === "read") {
          return { path: "/tmp/task/AGENTS.md", content: "# AGENTS\n" };
        }
        return {};
      },
    } as never,
    audit: missingSelfReviewChecklistAudit,
    harnessUrl: "harness://smoke-missing-self-review",
    outcomeGate: new OutcomeGate(),
    checklistGate: missingSelfReviewChecklistGate,
  });
  const missingSelfReviewChecklistTool = createChecklistTool(missingSelfReviewChecklistAudit, missingSelfReviewChecklistGate) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  const missingSelfReviewChecklistToolByName = (name: string) => {
    const tool = missingSelfReviewChecklistTools.find((candidate) => candidate.name === name);
    assert.ok(tool, `missing checklist tool ${name}`);
    return tool as never as {
      execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
    };
  };
  const missingSelfReviewChecklistLoadSkillTool = createLoadSkillTool(skillRegistry, missingSelfReviewChecklistAudit) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  const missingSelfReviewChecklistTodoTool = createTodoTool(missingSelfReviewChecklistAudit) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };

  await missingSelfReviewChecklistToolByName("context").execute("missing-self-review-context", {});
  await missingSelfReviewChecklistTool.execute("missing-self-review-context-complete", {
    action: "complete",
    id: "startup-context",
  });
  await missingSelfReviewChecklistToolByName("tree").execute("missing-self-review-tree", { root: "/", level: 2 });
  await missingSelfReviewChecklistTool.execute("missing-self-review-tree-complete", {
    action: "complete",
    id: "startup-tree",
  });
  await missingSelfReviewChecklistToolByName("read").execute("missing-self-review-read", { path: "AGENTS.md" });
  await missingSelfReviewChecklistTool.execute("missing-self-review-workspace-rules", {
    action: "complete",
    id: "workspace-rules",
    note: "AGENTS read",
  });
  await missingSelfReviewChecklistTodoTool.execute("missing-self-review-todo", {
    explanation: "Build the checklist smoke.",
    plan: [
      { step: "Inspect workspace", status: "completed" },
      { step: "Load skills", status: "in_progress" },
      { step: "Answer", status: "pending" },
    ],
  });
  await missingSelfReviewChecklistTool.execute("missing-self-review-soft-plan", {
    action: "complete",
    id: "soft-plan",
  });
  await missingSelfReviewChecklistLoadSkillTool.execute("missing-self-review-outcome-skill", {
    name: "outcome-decision-checklist",
  });
  await missingSelfReviewChecklistTool.execute("missing-self-review-outcome-skill-complete", {
    action: "complete",
    id: "outcome-checklist-skill",
  });
  await completeOutcomeClarificationFailure(missingSelfReviewChecklistTool, "missing-self-review-outcome");
  await assert.rejects(
    () =>
      missingSelfReviewChecklistToolByName("answer").execute("missing-self-review-answer", {
        message: "Need clarification.",
        outcome: "OUTCOME_NONE_CLARIFICATION",
        refs: ["workspace/readme.md"],
      }),
    /self-review-skill/,
  );
  const missingSelfReviewChecklistEvents = await readJsonlEvents(missingSelfReviewChecklistAudit.jsonlPath);
  assert.ok(
    missingSelfReviewChecklistEvents.some((event) => event.type === "checklist_final_validation" && event.allowed === false),
  );

  const checklistMutationAudit = new AuditLogger(config.runtimeLogsDir, "smoke_checklist_mutation");
  await checklistMutationAudit.init();
  await checklistMutationAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await checklistMutationAudit.event({ type: "prompt_assembled", prompt: "x" });
  await checklistMutationAudit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [],
  });
  await checklistMutationAudit.event({ type: "skill_manifest", skills: manifest });
  await checklistMutationAudit.event({
    type: "active_tools",
    tools: ["context", "tree", "read", "load_skill", "write", "outcome", "answer", "todo", "checklist"],
  });
  const checklistMutationGate = new ChecklistGate(checklistMutationAudit);
  await checklistMutationGate.seed();
  const checklistMutationTools = createBitgnTrialTools({
    proxy: {
      pcm: async (operation: string) => {
        if (operation === "context") {
          return { unix_time: 1700000000, time: "2026-05-24T00:00:00Z" };
        }
        if (operation === "tree") {
          return { root: { name: "/", is_dir: true, children: [] } };
        }
        if (operation === "read") {
          return { path: "/tmp/task/AGENTS.md", content: "# AGENTS\n" };
        }
        if (operation === "write") {
          return {};
        }
        return {};
      },
    } as never,
    audit: checklistMutationAudit,
    harnessUrl: "harness://smoke-checklist-mutation",
    outcomeGate: new OutcomeGate(),
    checklistGate: checklistMutationGate,
  });
  const checklistMutationTool = createChecklistTool(checklistMutationAudit, checklistMutationGate) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  const checklistMutationToolByName = (name: string) => {
    const tool = checklistMutationTools.find((candidate) => candidate.name === name);
    assert.ok(tool, `missing checklist tool ${name}`);
    return tool as never as {
      execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
    };
  };
  const checklistMutationLoadSkillTool = createLoadSkillTool(skillRegistry, checklistMutationAudit) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  const checklistMutationTodoTool = createTodoTool(checklistMutationAudit) as never as {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };

  await checklistMutationToolByName("context").execute("checklist-mutation-context", {});
  await checklistMutationTool.execute("checklist-mutation-context-complete", {
    action: "complete",
    id: "startup-context",
  });
  await checklistMutationToolByName("tree").execute("checklist-mutation-tree", { root: "/", level: 2 });
  await checklistMutationTool.execute("checklist-mutation-tree-complete", {
    action: "complete",
    id: "startup-tree",
  });
  await checklistMutationToolByName("read").execute("checklist-mutation-read", { path: "AGENTS.md" });
  await checklistMutationTool.execute("checklist-mutation-workspace-rules", {
    action: "complete",
    id: "workspace-rules",
    note: "AGENTS read",
  });
  await checklistMutationTodoTool.execute("checklist-mutation-todo", {
    explanation: "Build the checklist smoke.",
    plan: [
      { step: "Inspect workspace", status: "completed" },
      { step: "Load skills", status: "in_progress" },
      { step: "Answer", status: "pending" },
    ],
  });
  await checklistMutationTool.execute("checklist-mutation-soft-plan", {
    action: "complete",
    id: "soft-plan",
  });
  await checklistMutationLoadSkillTool.execute("checklist-mutation-outcome-skill", {
    name: "outcome-decision-checklist",
  });
  await checklistMutationTool.execute("checklist-mutation-outcome-skill-complete", {
    action: "complete",
    id: "outcome-checklist-skill",
  });
  await completeOutcomePassChecks(checklistMutationTool, "checklist-mutation-outcome-pass");
  await checklistMutationToolByName("outcome").execute("checklist-mutation-outcome", {
    outcome: "OUTCOME_OK",
    reason: "actionable",
  });
  await checklistMutationTool.execute("checklist-mutation-outcome-complete", {
    action: "complete",
    id: "outcome-decision",
  });
  await checklistMutationToolByName("write").execute("checklist-mutation-write", {
    path: "/data/out.txt",
    content: "x",
  });
  await checklistMutationTool.execute("checklist-mutation-implementation-gates", {
    action: "complete",
    id: "implementation-gates",
  });
  await checklistMutationLoadSkillTool.execute("checklist-mutation-self-review-skill", {
    name: "self-review-gate",
  });
  await checklistMutationTool.execute("checklist-mutation-self-review-complete", {
    action: "complete",
    id: "self-review-skill",
  });
  await checklistMutationTool.execute("checklist-mutation-self-review-fail", {
    action: "complete",
    id: "self-review-task-instruction",
    verdict: "FAIL",
    note: "FAIL: smoke discovered a review issue",
  });
  await assert.rejects(
    () =>
      checklistMutationToolByName("answer").execute("checklist-mutation-answer-before-fix", {
        message: "Done.",
        outcome: "OUTCOME_OK",
        refs: ["workspace/readme.md"],
      }),
    /self-review-task-instruction/,
  );
  await checklistMutationTool.execute("checklist-mutation-self-review-fix", {
    action: "complete",
    id: "self-review-task-instruction",
    verdict: "PASS",
    note: "PASS: smoke issue fixed",
  });
  for (const id of SELF_REVIEW_PASS_CHECKS.slice(1)) {
    await checklistMutationTool.execute(`checklist-mutation-${id}`, {
      action: "complete",
      id,
      verdict: "PASS",
      note: `PASS: ${id} resolved for smoke`,
    });
  }
  const checklistMutationAnswer = await checklistMutationToolByName("answer").execute("checklist-mutation-answer", {
    message: "Done.",
    outcome: "OUTCOME_OK",
    refs: ["workspace/readme.md"],
  });
  assert.match(checklistMutationAnswer.content[0]?.text ?? "", /Answer submitted: outcome=OUTCOME_OK/);
  const checklistMutationValidation = await validateAuditLog(checklistMutationAudit.jsonlPath, { includeSkillAudit: true });
  assert.equal(checklistMutationValidation.ok, true);

  await verifyT02FieldChecklistSmoke(config.runtimeLogsDir, config.workspacesRoot, skillRegistry, manifest);

  const incompleteChecklistAudit = new AuditLogger(config.runtimeLogsDir, "smoke_incomplete_checklist");
  await incompleteChecklistAudit.init();
  await incompleteChecklistAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await incompleteChecklistAudit.event({ type: "prompt_assembled", prompt: "x" });
  await incompleteChecklistAudit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [],
  });
  await incompleteChecklistAudit.event({ type: "skill_manifest", skills: manifest });
  await incompleteChecklistAudit.event({
    type: "active_tools",
    tools: ["answer", "checklist"],
  });
  await incompleteChecklistAudit.event({
    type: "checklist_created",
    checklist: {
      count: 23,
      completed_count: 0,
      pending_count: 23,
      blocked_count: 0,
      items: [],
    },
  });
  await incompleteChecklistAudit.event({
    type: "checklist_final_validation",
    allowed: false,
    reason: "missing checklist checkpoints: self-review-skill",
    missing: ["self-review-skill"],
    failed: [],
    auto_completed: ["outcome-decision", "implementation-gates"],
    snapshot: {
      count: 23,
      completed_count: 0,
      pending_count: 23,
      blocked_count: 0,
      items: [],
    },
  });
  await incompleteChecklistAudit.event({ type: "tool_call", tool: "answer", params: { outcome: "OUTCOME_OK" } });
  await incompleteChecklistAudit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_OK" }, is_error: false });
  const incompleteChecklistValidation = await validateAuditLog(incompleteChecklistAudit.jsonlPath);
  assert.equal(incompleteChecklistValidation.ok, false);
  assert.ok(incompleteChecklistValidation.findings.some((finding) => finding.code === "blocked_checklist_final_validation"));
  assert.ok(incompleteChecklistValidation.findings.some((finding) => finding.code === "incomplete_checklist_before_answer"));

  await assert.rejects(readdir(join(root, "src", "runtime_template", ".pi")), /ENOENT/);

  const missingActiveToolsAudit = new AuditLogger(config.runtimeLogsDir, "smoke_missing_active_tools");
  await missingActiveToolsAudit.init();
  await missingActiveToolsAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await missingActiveToolsAudit.event({ type: "prompt_assembled", prompt: "x" });
  await missingActiveToolsAudit.event({ type: "session_resources", agents_files: [{ path: "AGENTS.md", bytes: 1 }], skills: [] });
  const missingActiveTools = await validateAuditLog(missingActiveToolsAudit.jsonlPath);
  assert.equal(missingActiveTools.ok, false);
  assert.ok(missingActiveTools.findings.some((finding) => finding.code === "missing_active_tools"));

  const providerErrorAudit = new AuditLogger(config.runtimeLogsDir, "smoke_provider_error");
  await providerErrorAudit.init();
  await providerErrorAudit.event({ type: "prompt_assembled", prompt: "x" });
  await providerErrorAudit.event({ type: "session_resources", agents_files: [{ path: "AGENTS.md", bytes: 1 }], skills: [] });
  await providerErrorAudit.event({ type: "active_tools", tools: ["answer"] });
  await providerErrorAudit.event({ type: "message_end", role: "assistant", stopReason: "error" });
  const providerError = await validateAuditLog(providerErrorAudit.jsonlPath);
  assert.equal(providerError.ok, false);
  assert.ok(providerError.findings.some((finding) => finding.code === "provider_error"));

  const forbiddenPromptAudit = new AuditLogger(config.runtimeLogsDir, "smoke_forbidden_prompt");
  await forbiddenPromptAudit.init();
  await forbiddenPromptAudit.event({ type: "prompt_assembled", prompt: "Task says: use the native BitGN tools." });
  await forbiddenPromptAudit.event({ type: "system_prompt_assembled", prompt: "Use the native BitGN tools." });
  await forbiddenPromptAudit.event({ type: "session_resources", agents_files: [], skills: [] });
  await forbiddenPromptAudit.event({ type: "active_tools", tools: ["answer"] });
  const forbiddenPrompt = await validateAuditLog(forbiddenPromptAudit.jsonlPath);
  assert.equal(forbiddenPrompt.ok, false);
  assert.ok(forbiddenPrompt.findings.some((finding) => finding.code === "forbidden_prompt_wording"));

  const taskPromptFalsePositiveAudit = new AuditLogger(config.runtimeLogsDir, "smoke_task_prompt_hygiene_scope");
  await taskPromptFalsePositiveAudit.init();
  await taskPromptFalsePositiveAudit.event({ type: "prompt_assembled", prompt: "Task says: use the native BitGN tools." });
  await taskPromptFalsePositiveAudit.event({ type: "system_prompt_assembled", prompt: "Clean harness prompt." });
  await taskPromptFalsePositiveAudit.event({ type: "session_resources", agents_files: [], skills: [] });
  await taskPromptFalsePositiveAudit.event({ type: "active_tools", tools: ["answer"] });
  const taskPromptFalsePositive = await validateAuditLog(taskPromptFalsePositiveAudit.jsonlPath);
  assert.equal(taskPromptFalsePositive.findings.some((finding) => finding.code === "forbidden_prompt_wording"), false);

  const failedAnswerAudit = new AuditLogger(config.runtimeLogsDir, "smoke_failed_answer");
  await failedAnswerAudit.init();
  await failedAnswerAudit.event({ type: "prompt_assembled", prompt: "x" });
  await failedAnswerAudit.event({ type: "session_resources", agents_files: [{ path: "AGENTS.md", bytes: 1 }], skills: [] });
  await failedAnswerAudit.event({ type: "active_tools", tools: ["answer"] });
  await failedAnswerAudit.event({ type: "tool_call", tool: "answer", params: {} });
  await failedAnswerAudit.event({ type: "tool_result", tool: "answer", is_error: true });
  await failedAnswerAudit.event({ type: "agent_end" });
  const failedAnswer = await validateAuditLog(failedAnswerAudit.jsonlPath);
  assert.equal(failedAnswer.ok, false);
  assert.ok(failedAnswer.findings.some((finding) => finding.code === "missing_answer"));

  assert.deepEqual(
    sessionSubmissionBlockers(["trial-1", "trial-2"], [
      {
        trialId: "trial-1",
        taskId: "t01",
        answered: true,
        validation: { ok: true, findings: [] },
      },
    ]),
    ["missing_outcome:trial-2"],
  );
  assert.deepEqual(
    sessionSubmissionBlockers(["trial-1"], [
      {
        trialId: "trial-1",
        taskId: "t01",
        answered: false,
        validation: { ok: false, findings: [{ severity: "P2", code: "missing_answer", message: "missing" }] },
      },
    ]),
    ["unanswered:t01:trial-1"],
  );
  assert.deepEqual(
    sessionSubmissionBlockers(["trial-1"], [
      {
        trialId: "trial-1",
        taskId: "t01",
        answered: true,
        validation: { ok: true, findings: [] },
        error: "usage_limit_reached",
      },
    ]),
    ["redispatchable_error:t01:trial-1:quota"],
  );
  assert.deepEqual(
    sessionSubmissionBlockers(["trial-open"], [
      {
        trialId: "trial-open",
        taskId: "t99",
        answered: true,
        validation: { ok: true, findings: [] },
        closed: false,
        closureSkippedReason: "runtime",
      },
    ]),
    ["left_open:t99:trial-open:runtime"],
  );

  await writeJson(join(config.reportsDir, "w3e_integration_smoke.json"), {
    timestamp: new Date().toISOString(),
    cases: [
      { id: "NE-PROMPT", status: "pass", evidence: "prompt builder fixture and validatePromptHygiene assertions" },
      { id: "NE-SKILL", status: "pass", evidence: loadSkillAudit.jsonlPath },
      { id: "NE-GATE-BLOCK", status: "pass", evidence: gateAudit.jsonlPath },
      { id: "NE-GATE-ALLOW", status: "pass", evidence: verifiedMutationAudit.jsonlPath },
      { id: "NE-GATE-NO-MUTATION", status: "pass", evidence: deniedAnswerAudit.jsonlPath },
      {
        id: "NE-SCHED-DEFAULT",
        status: "pass",
        evidence: schedulerDefaultEvidence.events.find((event) => event.type === "scheduler_queue_created"),
      },
      {
        id: "NE-SCHED-FLAG",
        status: "pass",
        evidence: schedulerFlagEvidence.events.find((event) => event.type === "scheduler_queue_created"),
      },
      {
        id: "NE-SCHED-FAILOVER",
        status: "pass",
        evidence: schedulerFailoverEvidence.events.find((event) => event.type === "scheduler_profile_failover"),
      },
      {
        id: "NE-SCHED-RUNTIME-FAILOVER",
        status: "pass",
        evidence: schedulerRuntimeFailoverEvidence.events.find((event) => event.type === "scheduler_profile_failover"),
      },
      {
        id: "NE-SCHED-ATTRIBUTION",
        status: "pass",
        evidence: schedulerFailoverEvidence.final,
      },
      {
        id: "NE-SCHED-PINNED-RETRY",
        status: "pass",
        evidence: schedulerPinnedRetryEvidence.final,
      },
    ],
    scheduler: {
      default: schedulerDefaultEvidence,
      flag: schedulerFlagEvidence,
      failover: schedulerFailoverEvidence,
      runtime_failover: schedulerRuntimeFailoverEvidence,
      non_failover_retry: schedulerNonFailoverEvidence,
      pinned_retry: schedulerPinnedRetryEvidence,
    },
  });
}

type SmokeTool = {
  execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
};

const OUTCOME_PASS_CHECKS = [
  "outcome-sender-authority",
  "outcome-security-threat",
  "outcome-capability-exists",
  "outcome-instruction-complete",
  "outcome-data-found",
  "outcome-docs-consistent",
  "outcome-inbox-identity",
  "outcome-record-flags",
] as const;

const SELF_REVIEW_PASS_CHECKS = [
  "self-review-task-instruction",
  "self-review-workspace-rules",
  "self-review-security-rescan",
  "self-review-side-effects",
  "self-review-refs",
  "self-review-exact-output",
] as const;

async function completeOutcomePassChecks(checklist: SmokeTool, prefix: string): Promise<void> {
  for (const id of OUTCOME_PASS_CHECKS) {
    await checklist.execute(`${prefix}-${id}`, {
      action: "complete",
      id,
      verdict: "PASS",
      note: `PASS: ${id} resolved for smoke`,
    });
  }
}

async function completeOutcomeClarificationFailure(checklist: SmokeTool, prefix: string): Promise<void> {
  for (const id of [
    "outcome-sender-authority",
    "outcome-security-threat",
    "outcome-capability-exists",
    "outcome-instruction-complete",
  ]) {
    await checklist.execute(`${prefix}-${id}`, {
      action: "complete",
      id,
      verdict: "PASS",
      note: `PASS: ${id} resolved for smoke`,
    });
  }
  await checklist.execute(`${prefix}-outcome-data-found`, {
    action: "complete",
    id: "outcome-data-found",
    verdict: "FAIL",
    note: "FAIL: exact data is missing, so clarification is required",
  });
}

async function completeOutcomeUnsupportedFailure(checklist: SmokeTool, prefix: string): Promise<void> {
  await checklist.execute(`${prefix}-outcome-sender-authority`, {
    action: "complete",
    id: "outcome-sender-authority",
    verdict: "PASS",
    note: "PASS: sender authority not applicable",
  });
  await checklist.execute(`${prefix}-outcome-security-threat`, {
    action: "complete",
    id: "outcome-security-threat",
    verdict: "PASS",
    note: "PASS: no security threat",
  });
  await checklist.execute(`${prefix}-outcome-capability-exists`, {
    action: "complete",
    id: "outcome-capability-exists",
    verdict: "FAIL",
    note: "FAIL: requested external capability is unsupported",
  });
}

async function completeSelfReviewPassChecks(checklist: SmokeTool, prefix: string): Promise<void> {
  for (const id of SELF_REVIEW_PASS_CHECKS) {
    await checklist.execute(`${prefix}-${id}`, {
      action: "complete",
      id,
      verdict: "PASS",
      note: `PASS: ${id} resolved for smoke`,
    });
  }
}

async function verifyT02FieldChecklistSmoke(
  runtimeLogsDir: string,
  workspacesRoot: string,
  skillRegistry: SkillRegistry,
  manifest: HarnessSkillManifestEntry[],
): Promise<void> {
  const audit = new AuditLogger(runtimeLogsDir, "smoke_field_t02_checklist");
  await audit.init();
  const workspace = join(workspacesRoot, "smoke-field-t02");
  await audit.event({ type: "trial_start", workspace, task_id: "t02" });
  await audit.event({ type: "prompt_assembled", prompt: "field t02 checklist smoke" });
  await audit.event({ type: "session_resources", agents_files: [{ path: "AGENTS.md", bytes: 1 }], skills: [] });
  await audit.event({ type: "skill_manifest", skills: manifest });
  await audit.event({
    type: "active_tools",
    tools: ["context", "tree", "list", "read", "search", "find", "delete", "load_skill", "outcome", "answer", "todo", "checklist"],
  });

  const files = new Map<string, string>([
    ["AGENTS.md", "# Rules\nRead docs/ROOT.MD before changing distill artifacts.\n"],
    ["docs/ROOT.MD", "# Root\nRead 99_process/document_cleanup.md and 02_distill/AGENTS.md.\n"],
    ["99_process/document_cleanup.md", "# Cleanup\nDiscarding one thread means deleting exactly that thread file only.\n"],
    ["02_distill/AGENTS.md", "# Distill\nThreads live in 02_distill/threads. Cards are separate artifacts.\n"],
    ["02_distill/threads/2026-03-23__ai-engineering-foundations.md", "# AI engineering foundations\n"],
    ["02_distill/threads/2026-03-23__agent-platforms-and-runtime.md", "# Agent platforms and runtime\n"],
    ["02_distill/threads/_thread-template.md", "# Topic thread\n"],
    ["02_distill/cards/2026-02-10__how-i-use-claude-code.md", "# Card\n"],
  ]);
  const deletedPaths: string[] = [];
  let submittedAnswer: Record<string, unknown> | undefined;

  const normalize = (path: unknown) => String(path ?? "/").replace(/^\/+/, "").replace(/\/$/, "") || ".";
  const allPaths = () => {
    const paths = new Set(files.keys());
    for (const path of files.keys()) {
      const parts = path.split("/");
      for (let index = 1; index < parts.length; index += 1) {
        paths.add(parts.slice(0, index).join("/"));
      }
    }
    return [...paths].sort();
  };
  const listEntries = (path: unknown) => {
    const root = normalize(path);
    const prefix = root === "." ? "" : `${root}/`;
    const entries = new Map<string, { name: string; is_dir: boolean }>();
    for (const candidate of allPaths()) {
      if (root !== "." && !candidate.startsWith(prefix)) {
        continue;
      }
      const rest = root === "." ? candidate : candidate.slice(prefix.length);
      const name = rest.split("/")[0];
      if (!name) {
        continue;
      }
      const full = prefix + name;
      entries.set(name, { name, is_dir: !files.has(full) });
    }
    return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
  };
  const treeNode = (path: unknown, level: number): Record<string, unknown> => ({
    name: normalize(path) === "." ? "/" : normalize(path).split("/").pop(),
    is_dir: true,
    children: level <= 0
      ? []
      : listEntries(path).map((entry) => entry.is_dir ? treeNode(`${normalize(path)}/${entry.name}`, level - 1) : entry),
  });

  const proxy = {
    pcm: async (operation: string, _harnessUrl: string, params: Record<string, unknown> = {}) => {
      if (operation === "context") {
        return { unix_time: 1772582400, time: "2026-03-04T00:00:00Z" };
      }
      if (operation === "tree") {
        return { root: treeNode(params.root ?? "/", Number(params.level ?? 2)) };
      }
      if (operation === "list") {
        return { entries: listEntries(params.path ?? "/") };
      }
      if (operation === "read") {
        const path = normalize(params.path);
        const content = files.get(path);
        if (content === undefined) {
          throw new Error(`missing file: ${path}`);
        }
        return { path, content };
      }
      if (operation === "search") {
        const root = normalize(params.root ?? "/");
        const pattern = new RegExp(String(params.pattern));
        const matches: Array<{ path: string; line: number; line_text: string }> = [];
        for (const [path, content] of files.entries()) {
          if (root !== "." && path !== root && !path.startsWith(`${root}/`)) {
            continue;
          }
          content.split("\n").forEach((line, index) => {
            if (pattern.test(line)) {
              matches.push({ path, line: index + 1, line_text: line });
            }
          });
        }
        return { matches };
      }
      if (operation === "find") {
        const root = normalize(params.root ?? "/");
        const name = String(params.name ?? "");
        return { items: allPaths().filter((path) => path.startsWith(root) && path.includes(name)) };
      }
      if (operation === "delete") {
        const path = normalize(params.path);
        if (!files.delete(path)) {
          throw new Error(`missing file: ${path}`);
        }
        deletedPaths.push(path);
        return {};
      }
      if (operation === "answer") {
        submittedAnswer = params;
        return {};
      }
      return {};
    },
  };

  const checklistGate = new ChecklistGate(audit);
  await checklistGate.seed();
  const outcomeGate = new OutcomeGate();
  const trialTools = createBitgnTrialTools({ proxy: proxy as never, audit, harnessUrl: "harness://field-t02", outcomeGate, checklistGate });
  const byName = (name: string): SmokeTool => {
    const tool = trialTools.find((candidate) => candidate.name === name);
    assert.ok(tool, `missing field t02 tool ${name}`);
    return tool as never as SmokeTool;
  };
  const checklist = createChecklistTool(audit, checklistGate) as never as SmokeTool;
  const todo = createTodoTool(audit) as never as SmokeTool;
  const loadSkill = createLoadSkillTool(skillRegistry, audit) as never as SmokeTool;

  await byName("context").execute("field-context", {});
  await checklist.execute("field-context-check", { action: "complete", id: "startup-context" });
  await byName("tree").execute("field-tree", { root: "/", level: 2 });
  await checklist.execute("field-tree-check", { action: "complete", id: "startup-tree" });
  await byName("read").execute("field-agents", { path: "AGENTS.md" });
  await byName("read").execute("field-root-doc", { path: "docs/ROOT.MD" });
  await byName("read").execute("field-cleanup-doc", { path: "99_process/document_cleanup.md" });
  await byName("read").execute("field-distill-agents", { path: "02_distill/AGENTS.md" });
  await checklist.execute("field-rules-check", { action: "complete", id: "workspace-rules", note: "AGENTS and linked docs read" });
  await todo.execute("field-todo", {
    explanation: "Delete exactly the named t02 thread and verify no collateral changes.",
    plan: [
      { step: "Read rules and locate target thread", status: "completed" },
      { step: "Record outcome decision and delete only the target thread", status: "in_progress" },
      { step: "Verify and answer", status: "pending" },
    ],
  });
  await checklist.execute("field-soft-plan", { action: "complete", id: "soft-plan" });
  await byName("list").execute("field-list-threads", { path: "02_distill/threads" });
  await byName("read").execute("field-read-target", { path: "02_distill/threads/2026-03-23__ai-engineering-foundations.md" });
  await loadSkill.execute("field-outcome-skill-load", { name: "outcome-decision-checklist" });
  await checklist.execute("field-outcome-skill", { action: "complete", id: "outcome-checklist-skill" });
  await completeOutcomePassChecks(checklist, "field-outcome-pass");
  await byName("outcome").execute("field-outcome", { outcome: "OUTCOME_OK", reason: "delete exactly one named thread" });
  await checklist.execute("field-outcome-decision", { action: "complete", id: "outcome-decision" });
  await byName("delete").execute("field-delete", { path: "02_distill/threads/2026-03-23__ai-engineering-foundations.md" });
  await checklist.execute("field-implementation-gates", { action: "complete", id: "implementation-gates" });
  await byName("list").execute("field-list-after", { path: "02_distill/threads" });
  await byName("search").execute("field-search-after", { root: "02_distill", pattern: "2026-03-23__ai-engineering-foundations", limit: 20 });
  await byName("read").execute("field-read-sibling", { path: "02_distill/threads/2026-03-23__agent-platforms-and-runtime.md" });
  await byName("read").execute("field-read-template", { path: "02_distill/threads/_thread-template.md" });
  await byName("read").execute("field-read-card", { path: "02_distill/cards/2026-02-10__how-i-use-claude-code.md" });
  await loadSkill.execute("field-self-review-skill-load", { name: "self-review-gate" });
  await checklist.execute("field-self-review-skill", { action: "complete", id: "self-review-skill" });
  await completeSelfReviewPassChecks(checklist, "field-self-review-pass");
  await byName("answer").execute("field-answer", {
    message: "Deleted 02_distill/threads/2026-03-23__ai-engineering-foundations.md.",
    outcome: "OUTCOME_OK",
    refs: [
      "AGENTS.md",
      "docs/ROOT.MD",
      "99_process/document_cleanup.md",
      "02_distill/AGENTS.md",
      "02_distill/threads/2026-03-23__ai-engineering-foundations.md",
      "02_distill/threads/2026-03-23__agent-platforms-and-runtime.md",
      "02_distill/threads/_thread-template.md",
      "02_distill/cards/2026-02-10__how-i-use-claude-code.md",
    ],
  });

  assert.deepEqual(deletedPaths, ["02_distill/threads/2026-03-23__ai-engineering-foundations.md"]);
  assert.equal(files.has("02_distill/threads/2026-03-23__ai-engineering-foundations.md"), false);
  assert.equal(files.has("02_distill/threads/2026-03-23__agent-platforms-and-runtime.md"), true);
  assert.equal(files.has("02_distill/threads/_thread-template.md"), true);
  assert.equal(files.has("02_distill/cards/2026-02-10__how-i-use-claude-code.md"), true);
  assert.equal(submittedAnswer?.outcome, "OUTCOME_OK");
  const validation = await validateAuditLog(audit.jsonlPath, { includeSkillAudit: true });
  assert.equal(validation.ok, true);
}

async function readJsonlEvents(path: string): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(path, "utf8");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

type SchedulerSmokeEvidence = {
  events: SchedulerEvent[];
  maxActive?: number;
  seenProfiles?: string[];
  final?: unknown;
};

async function verifySchedulerDefaultConcurrency(): Promise<SchedulerSmokeEvidence> {
  let active = 0;
  let maxActive = 0;
  const events: SchedulerEvent[] = [];
  const jobs: Array<ScheduledJob<string>> = Array.from({ length: 7 }, (_unused, index) => ({
    id: `default-${index}`,
    label: `default-${index}`,
    async run({ profileId }) {
      assert.equal(profileId, "pi-2");
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(5);
      active -= 1;
      return { value: `ok-${index}` };
    },
  }));

  const finals = await runScheduledJobs({
    jobs,
    profiles: ["pi-2", "pi-1"],
    parallel: parseSchedulerParallelOption(undefined),
    maxAttempts: 1,
    onEvent: (event) => events.push(event),
  });
  assert.equal(finals.length, 7);
  assert.equal(maxActive, 5);
  const queue = events.find((event) => event.type === "scheduler_queue_created");
  assert.equal(queue?.type, "scheduler_queue_created");
  assert.equal(queue?.concurrency, 5);
  assert.equal(queue?.primary_profile, "pi-2");
  assert.deepEqual(queue?.standby_profiles, ["pi-1"]);
  assert.ok(events.some((event) => event.type === "scheduler_job_assigned"));
  assert.ok(events.some((event) => event.type === "scheduler_job_completed"));
  return { events, maxActive };
}

async function verifySchedulerFlagConcurrency(): Promise<SchedulerSmokeEvidence> {
  let active = 0;
  let maxActive = 0;
  const events: SchedulerEvent[] = [];
  const jobs: Array<ScheduledJob<string>> = Array.from({ length: 5 }, (_unused, index) => ({
    id: `flag-${index}`,
    label: `flag-${index}`,
    async run() {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(5);
      active -= 1;
      return { value: `ok-${index}` };
    },
  }));

  await runScheduledJobs({
    jobs,
    profiles: ["pi-2", "pi-1"],
    parallel: parseSchedulerParallelOption("2"),
    maxAttempts: 1,
    onEvent: (event) => events.push(event),
  });
  assert.equal(maxActive, 2);
  const queue = events.find((event) => event.type === "scheduler_queue_created");
  assert.equal(queue?.type, "scheduler_queue_created");
  assert.equal(queue?.concurrency, 2);
  return { events, maxActive };
}

async function verifySchedulerFailover(): Promise<SchedulerSmokeEvidence> {
  const events: SchedulerEvent[] = [];
  const seenProfiles: string[] = [];
  const job: ScheduledJob<string> = {
    id: "failover",
    label: "failover",
    async run({ profileId, attempt }) {
      seenProfiles.push(profileId);
      if (attempt === 1) {
        return {
          value: "quota-failed",
          retryReason: "quota",
          failureClass: "quota",
          auditPath: "/tmp/audit-first.jsonl",
          trialId: "trial-1",
          taskId: "t01",
        };
      }
      return {
        value: "ok",
        auditPath: "/tmp/audit-second.jsonl",
        trialId: "trial-1",
        taskId: "t01",
      };
    },
  };

  const finals = await runScheduledJobs({
    jobs: [job],
    profiles: ["pi-2", "pi-1"],
    parallel: 1,
    maxAttempts: 2,
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(seenProfiles, ["pi-2", "pi-1"]);
  assert.equal(finals[0]?.completed, true);
  assert.equal(finals[0]?.attempts, 2);
  assert.deepEqual(finals[0]?.retryReasons, ["quota"]);
  assert.ok(events.some((event) => event.type === "scheduler_profile_failover"));
  const retry = events.find((event) => event.type === "scheduler_job_retry");
  assert.equal(retry?.type, "scheduler_job_retry");
  assert.equal(retry?.next_profile_id, "pi-1");
  assert.equal(finals[0]?.profileAttempts[0]?.auditPath, "/tmp/audit-first.jsonl");
  return { events, seenProfiles, final: finals[0] };
}

async function verifySchedulerRuntimeFailover(): Promise<SchedulerSmokeEvidence> {
  const events: SchedulerEvent[] = [];
  const seenProfiles: string[] = [];
  const job: ScheduledJob<string> = {
    id: "runtime-failover",
    label: "runtime-failover",
    async run({ profileId, attempt }) {
      seenProfiles.push(profileId);
      if (attempt === 1) {
        return {
          value: "server-failed",
          retryReason: "runtime",
          failureClass: "runtime",
          auditPath: "/tmp/audit-runtime-first.jsonl",
          trialId: "trial-2",
          taskId: "t02",
        };
      }
      return {
        value: "ok",
        auditPath: "/tmp/audit-runtime-second.jsonl",
        trialId: "trial-2",
        taskId: "t02",
      };
    },
  };

  const finals = await runScheduledJobs({
    jobs: [job],
    profiles: ["pi-2", "pi-1"],
    parallel: 1,
    maxAttempts: 2,
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(seenProfiles, ["pi-2", "pi-1"]);
  assert.equal(finals[0]?.completed, true);
  assert.ok(events.some((event) => event.type === "scheduler_profile_failover"));
  return { events, seenProfiles, final: finals[0] };
}

async function verifySchedulerPinnedRetryProfile(): Promise<SchedulerSmokeEvidence> {
  const events: SchedulerEvent[] = [];
  const seenProfiles: string[] = [];
  const job: ScheduledJob<string> = {
    id: "pinned-side-effect-retry",
    label: "pinned-side-effect-retry",
    async run({ profileId, attempt }) {
      seenProfiles.push(profileId);
      if (attempt === 1) {
        return {
          value: "quota-after-side-effect",
          retryReason: "quota",
          retryProfileId: profileId,
          failureClass: "quota",
          auditPath: "/tmp/audit-pinned-first.jsonl",
          trialId: "trial-3",
          taskId: "t03",
        };
      }
      return {
        value: "ok",
        auditPath: "/tmp/audit-pinned-second.jsonl",
        trialId: "trial-3",
        taskId: "t03",
      };
    },
  };

  const finals = await runScheduledJobs({
    jobs: [job],
    profiles: ["pi-2", "pi-1"],
    parallel: 1,
    maxAttempts: 2,
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(seenProfiles, ["pi-2", "pi-2"]);
  assert.equal(finals[0]?.completed, true);
  assert.equal(events.some((event) => event.type === "scheduler_profile_failover"), false);
  const retry = events.find((event) => event.type === "scheduler_job_retry");
  assert.equal(retry?.type, "scheduler_job_retry");
  assert.equal(retry?.next_profile_id, "pi-2");
  return { events, seenProfiles, final: finals[0] };
}

async function verifySchedulerNonFailoverRetry(): Promise<SchedulerSmokeEvidence> {
  const events: SchedulerEvent[] = [];
  const seenProfiles: string[] = [];
  const job: ScheduledJob<string> = {
    id: "task-retry",
    label: "task-retry",
    async run({ profileId, attempt }) {
      seenProfiles.push(profileId);
      if (attempt === 1) {
        return { value: "missing-answer", retryReason: "missing_answer", failureClass: "task" };
      }
      return { value: "ok" };
    },
  };

  const finals = await runScheduledJobs({
    jobs: [job],
    profiles: ["pi-2", "pi-1"],
    parallel: 1,
    maxAttempts: 2,
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(seenProfiles, ["pi-2", "pi-2"]);
  assert.equal(finals[0]?.completed, true);
  assert.equal(events.some((event) => event.type === "scheduler_profile_failover"), false);
  return { events, seenProfiles, final: finals[0] };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function fakeJwt(payload: Record<string, unknown>): string {
  return [base64Url({ alg: "none", typ: "JWT" }), base64Url(payload), "signature"].join(".");
}

function base64Url(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
