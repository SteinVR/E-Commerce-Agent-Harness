import { strict as assert } from "node:assert";
import { lstat, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AuditLogger } from "../../src/pi_harness/audit_log.js";
import { validateAuditLog } from "../../src/pi_harness/audit_validator.js";
import { harnessConfigFromEnv } from "../../src/pi_harness/config.js";
import { buildFinalAnswerRecoveryPrompt, buildNativeSystemPrompt, buildTrialPrompt } from "../../src/pi_harness/prompt_builder.js";
import { reportedOutcomeFromFinal, writeOutcomeReport } from "../../src/pi_harness/outcome_report.js";
import { sessionSubmissionBlockers } from "../../src/pi_harness/session_submission.js";
import { shouldRunFinalAnswerRecovery, type TrialRunOutcome } from "../../src/pi_harness/session_runner.js";
import { type ScheduledJobFinal } from "../../src/pi_harness/session_scheduler.js";
import { loadDefaultSkillRegistry } from "../../src/pi_harness/skill_registry.js";
import { BITGN_TOOL_NAMES } from "../../src/pi_extensions/bitgn_trial_tools/tools.js";
import { createTodoTool } from "../../src/pi_extensions/todo/tools.js";

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bitgn-pi-smoke-"));
  const config = { ...harnessConfigFromEnv({}), logsDir: root, runtimeLogsDir: join(root, "runtime") };
  const activeTaskToolNames = BITGN_TOOL_NAMES as readonly string[];

  assert.ok(activeTaskToolNames.includes("answer"));
  assert.equal(activeTaskToolNames.includes("outcome"), false);
  assert.equal(activeTaskToolNames.includes("checklist"), false);

  const prompt = buildTrialPrompt({
    instruction: "Do the task.",
    benchmarkId: "bitgn/pac1-dev",
    taskId: "t01",
    trialId: "trial-1",
  });
  assert.match(prompt, /\btodo\b/);
  assert.match(prompt, /\bload_skill\b/);
  assert.match(prompt, /call answer/i);
  assert.doesNotMatch(prompt, /\bchecklist\b/i);
  assert.doesNotMatch(prompt, /checklist-required/i);
  assert.doesNotMatch(prompt, /outcome-decision-checklist/i);
  assert.doesNotMatch(prompt, /\bcall outcome\b/i);

  const recoveryPrompt = buildFinalAnswerRecoveryPrompt();
  assert.match(recoveryPrompt, /FINAL ANSWER RECOVERY/);
  assert.match(recoveryPrompt, /call answer exactly once/i);
  assert.match(recoveryPrompt, /Do not keep solving broadly/);
  assert.doesNotMatch(recoveryPrompt, /\bchecklist\b/i);

  const skills = await loadDefaultSkillRegistry();
  const systemPrompt = buildNativeSystemPrompt(skills.manifest());
  assert.match(systemPrompt, /decide outcome before acting/i);
  assert.match(systemPrompt, /Run the verification skill `outcome-decision-checklist` before outcome-sensitive work/);
  assert.match(systemPrompt, /Before calling `answer`, run the skill `self-review-gate`/);
  assert.match(systemPrompt, /outcome-decision-checklist/);
  assert.match(systemPrompt, /self-review-gate/);
  assert.doesNotMatch(systemPrompt, /optional skill guidance/i);
  assert.doesNotMatch(systemPrompt, /relevant verification skill/i);
  assert.doesNotMatch(systemPrompt, /\bchecklist\s*\(/i);
  assert.doesNotMatch(systemPrompt, /\boutcome\s*\(/i);

  const outcomeSkill = skills.load("outcome-decision-checklist");
  assert.match(outcomeSkill.body, /answer\.outcome/);
  assert.match(outcomeSkill.body, /agent-side verification guidance/);
  assert.doesNotMatch(outcomeSkill.body, /\bchecklist\s*\(/i);
  assert.doesNotMatch(outcomeSkill.body, /\boutcome\s*\(/i);

  const selfReviewSkill = skills.load("self-review-gate");
  assert.match(selfReviewSkill.body, /\btodo\b/);
  assert.match(selfReviewSkill.body, /1\. Re-read and re-check Task Instruction/);
  assert.match(selfReviewSkill.body, /6\. Re-evaluate Final Answer/);
  assert.doesNotMatch(selfReviewSkill.body, /\bchecklist\b/i);
  assert.doesNotMatch(selfReviewSkill.body, /\boutcome\s*\(/i);

  assert.equal(
    await shouldRunFinalAnswerRecovery({
      answered: false,
      hasSideEffect: true,
      auditPath: join(root, "missing-answer.jsonl"),
    }),
    true,
  );
  assert.equal(
    await shouldRunFinalAnswerRecovery({
      answered: true,
      hasSideEffect: true,
      auditPath: join(root, "missing-answer.jsonl"),
    }),
    false,
  );
  assert.equal(
    await shouldRunFinalAnswerRecovery({
      answered: false,
      hasSideEffect: false,
      auditPath: join(root, "missing-answer.jsonl"),
    }),
    true,
  );
  assert.equal(
    await shouldRunFinalAnswerRecovery({
      answered: false,
      providerError: "provider failed",
      hasSideEffect: false,
      auditPath: join(root, "missing-answer.jsonl"),
    }),
    false,
  );

  const todoAudit = new AuditLogger(join(root, "runtime"), "smoke_todo");
  await todoAudit.init();
  const todoTool = createTodoTool(todoAudit) as never as {
    execute: (
      id: string,
      params: Record<string, unknown>,
    ) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  };
  const todoResult = await todoTool.execute("todo-1", {
    explanation: "Break work into concrete steps.",
    plan: [
      { step: "Inspect workspace", status: "completed" },
      { step: "Decide answer", status: "in_progress" },
      { step: "Submit answer", status: "pending" },
    ],
  });
  assert.equal(todoResult.details?.count, 3);
  assert.equal(todoResult.details?.explanation, "Break work into concrete steps.");
  assert.match(todoResult.content[0]?.text ?? "", /\[in_progress\] Decide answer/);
  await assert.rejects(
    () =>
      todoTool.execute("todo-legacy", {
        action: "set",
        items: ["legacy api"],
      } as never),
  );

  const audit = new AuditLogger(join(root, "runtime"), "smoke_answer_only");
  await audit.init();
  const workspace = join(root, "workspace");
  await audit.event({ type: "trial_start", workspace });
  await audit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 128 }],
    skills: [],
  });
  await audit.event({ type: "prompt_assembled", prompt: "answer-only audit smoke" });
  await audit.event({ type: "active_tools", tools: ["answer"] });
  await audit.event({ type: "agent_end" });

  const validation = await validateAuditLog(audit.jsonlPath);
  assert.deepEqual(validation.findings.map((finding) => finding.code), ["missing_answer"]);

  const answeredAudit = new AuditLogger(join(root, "runtime"), "smoke_answer_present");
  await answeredAudit.init();
  await answeredAudit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_OK" }, is_error: false });
  await answeredAudit.event({ type: "agent_end" });
  assert.equal((await validateAuditLog(answeredAudit.jsonlPath)).ok, true);

  const trialOutcome: TrialRunOutcome = {
    trialId: "trial-1",
    taskId: "t01",
    profileId: "pi-1",
    elapsedMs: 1_234,
    auditPath: audit.jsonlPath,
    workspacePath: workspace,
    sessionId: "session-1",
    sessionFile: "/tmp/session-1.json",
    answered: false,
    validation,
  };
  const final: ScheduledJobFinal<TrialRunOutcome> = {
    jobId: "trial-1",
    label: "session:trial-1",
    completed: false,
    attempts: 1,
    retryReasons: [],
    profileAttempts: [
      {
        attempt: 1,
        profileId: "pi-1",
        retry: false,
        auditPath: audit.jsonlPath,
        trialId: "trial-1",
        taskId: "t01",
      },
    ],
    value: trialOutcome,
  };
  const reported = reportedOutcomeFromFinal(trialOutcome, final);
  assert.equal(reported.closed, false);
  assert.equal(reported.closureSkippedReason, "missing_answer");
  assert.equal(reported.sessionId, "session-1");
  assert.deepEqual(sessionSubmissionBlockers(["trial-1"], [reported]), ["left_open:t01:trial-1:missing_answer"]);

  const recoveryAudit = new AuditLogger(join(root, "runtime"), "recovery_smoke_ablation_min_t01_pi-1");
  await recoveryAudit.init();
  await recoveryAudit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_OK" }, is_error: false });
  await recoveryAudit.event({ type: "audit_validation", validation: { ok: true, findings: [] } });
  await recoveryAudit.event({ type: "trial_result", score_available: false, score_detail: [], state: 3 });

  const originalConsoleLog = console.log;
  console.log = () => undefined;
  try {
    await writeOutcomeReport(config, "smoke_ablation_min", "smoke-ablation-min", "session", [reported]);
  } finally {
    console.log = originalConsoleLog;
  }

  const reportJson = JSON.parse(await readFile(join(root, "sessions", "smoke_ablation_min.json"), "utf8")) as {
    summary?: { left_open?: number };
    outcomes?: Array<{
      closed?: boolean;
      closureSkippedReason?: string;
      sessionId?: string;
      sessionFile?: string;
    }>;
  };
  assert.equal(reportJson.summary?.left_open, 1);
  assert.equal(reportJson.outcomes?.[0]?.closed, false);
  assert.equal(reportJson.outcomes?.[0]?.closureSkippedReason, "missing_answer");
  assert.equal(reportJson.outcomes?.[0]?.sessionId, "session-1");
  assert.equal(reportJson.outcomes?.[0]?.sessionFile, "/tmp/session-1.json");

  const reportTsv = await readFile(join(root, "sessions", "smoke_ablation_min.tsv"), "utf8");
  assert.match(reportTsv, /closed\tclosure_reason\tsession_id\tsession_file\tprofile_attempts/);
  assert.match(reportTsv, /false\tmissing_answer\tsession-1\t\/tmp\/session-1\.json\t1:pi-1/);

  const runManifest = JSON.parse(await readFile(join(root, "runs", "smoke_ablation_min", "manifest.json"), "utf8")) as {
    report_id?: string;
    task_count?: number;
    attempt_count?: number;
  };
  assert.equal(runManifest.report_id, "smoke_ablation_min");
  assert.equal(runManifest.task_count, 1);
  assert.equal(runManifest.attempt_count, 2);

  const taskSummary = JSON.parse(await readFile(join(root, "runs", "smoke_ablation_min", "tasks", "t01", "task-summary.json"), "utf8")) as {
    final_status?: string;
    attempts?: Array<{ audit_path?: string; kind?: string }>;
  };
  assert.equal(taskSummary.final_status, "recovered");
  assert.equal(taskSummary.attempts?.[0]?.audit_path, audit.jsonlPath);
  assert.equal(taskSummary.attempts?.[0]?.kind, "smoke");
  assert.equal(taskSummary.attempts?.[1]?.audit_path, recoveryAudit.jsonlPath);
  assert.equal(taskSummary.attempts?.[1]?.kind, "recovery");

  const auditLink = await lstat(join(root, "runs", "smoke_ablation_min", "tasks", "t01", "attempt-1", "audit.jsonl"));
  assert.equal(auditLink.isSymbolicLink(), true);
  const recoveryLink = await lstat(join(root, "runs", "smoke_ablation_min", "tasks", "t01", "recovery-1", "audit.jsonl"));
  assert.equal(recoveryLink.isSymbolicLink(), true);
  const slimTrace = await readFile(join(root, "runs", "smoke_ablation_min", "tasks", "t01", "attempt-1", "trace.slim.jsonl"), "utf8");
  assert.match(slimTrace, /"type":"trial_start"/);
  assert.match(slimTrace, /"type":"agent_end"/);
  const recoveryTrace = await readFile(join(root, "runs", "smoke_ablation_min", "tasks", "t01", "recovery-1", "trace.slim.jsonl"), "utf8");
  assert.match(recoveryTrace, /"type":"audit_validation"/);
  assert.match(recoveryTrace, /"type":"trial_result"/);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
