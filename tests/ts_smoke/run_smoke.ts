import { strict as assert } from "node:assert";
import { lstat, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AuditLogger } from "../../src/pi_harness/audit_log.js";
import { auditLogHasSuccessfulSideEffect, validateAuditLog } from "../../src/pi_harness/audit_validator.js";
import { harnessConfigFromEnv } from "../../src/pi_harness/config.js";
import { buildFinalAnswerRecoveryPrompt, buildNativeSystemPrompt, buildTrialPrompt } from "../../src/pi_harness/prompt_builder.js";
import { reportedOutcomeFromFinal, writeOutcomeReport } from "../../src/pi_harness/outcome_report.js";
import { ChecklistGate } from "../../src/pi_harness/checklist_gate.js";
import { CodeActGate } from "../../src/pi_harness/codeact_gate.js";
import { policyForHarnessMode, parseHarnessMode, HARNESS_MODES, DEFAULT_HARNESS_MODE } from "../../src/pi_harness/harness_mode.js";
import { MutationPlanGate } from "../../src/pi_harness/mutation_plan_gate.js";
import { OutcomeGate } from "../../src/pi_harness/outcome_gate.js";
import { OutcomeReasoningGuard } from "../../src/pi_harness/outcome_reasoning_guard.js";
import { OUTCOME_DECISION_SKILL, SELF_REVIEW_SKILL, SkillGate } from "../../src/pi_harness/skill_gate.js";
import { sessionSubmissionBlockers } from "../../src/pi_harness/session_submission.js";
import { shouldRunFinalAnswerRecovery, type TrialRunOutcome } from "../../src/pi_harness/session_runner.js";
import { type ScheduledJobFinal } from "../../src/pi_harness/session_scheduler.js";
import { loadDefaultSkillRegistry, loadSkillRegistryForMode } from "../../src/pi_harness/skill_registry.js";
import { OPENAI_CODEX_PROVIDER, OPENCODE_AGENT_ID, OPENCODE_GO_PROVIDER } from "../../src/pi_harness/profile_config.js";
import {
  BITGN_TOOL_NAMES,
  ECOM_CODEACT_TOOL_NAMES,
  READ_ONLY_BITGN_TOOL_NAMES,
  createBitgnTrialTools,
} from "../../src/pi_extensions/bitgn_trial_tools/tools.js";
import { createChecklistTool } from "../../src/pi_extensions/checklist/tools.js";
import { createCodeActTools } from "../../src/pi_extensions/codeact/tools.js";
import { createTodoTool } from "../../src/pi_extensions/todo/tools.js";

type MutationPlanCheckName = "security" | "docs_consistency" | "exactness" | "scope" | "capability" | "record_flags";
type MutationPlanCheckStatus = "clear" | "blocked" | "not_applicable";
type SmokeTool = {
  name: string;
  execute: (
    id: string,
    params: Record<string, unknown>,
  ) => Promise<{ content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; details?: Record<string, unknown> }>;
};

const PAC_MUTATION_TOOL_TEXT = /`mkdir`|`move`|write\/delete\/mkdir\/move|mkdir\/move/;

function mutationPlanChecks(
  overrides: Partial<Record<MutationPlanCheckName, MutationPlanCheckStatus>> = {},
): Record<MutationPlanCheckName, { status: MutationPlanCheckStatus; evidence: string }> {
  const names: MutationPlanCheckName[] = ["security", "docs_consistency", "exactness", "scope", "capability", "record_flags"];
  return Object.fromEntries(
    names.map((name) => [
      name,
      {
        status: overrides[name] ?? "clear",
        evidence: `${name} evidence`,
      },
    ]),
  ) as Record<MutationPlanCheckName, { status: MutationPlanCheckStatus; evidence: string }>;
}

function writeOperation(path: string, ifMatch = "sha-read-1"): Record<string, unknown> {
  return {
    tool: "write",
    path,
    if_match_sha256: ifMatch,
    purpose: "write required ECOM artifact",
    evidence_refs: ["/docs/process.md", "/records/source.json"],
    authority: "process permits this write",
    scope: `${path} only`,
    required_by: "task instruction",
    expected_state_change: `write ${path}`,
  };
}

function deleteOperation(path: string): Record<string, unknown> {
  return {
    tool: "delete",
    path,
    purpose: "delete required ECOM artifact",
    evidence_refs: ["/docs/process.md"],
    authority: "process permits this delete",
    scope: `${path} only`,
    required_by: "task instruction",
    expected_state_change: `delete ${path}`,
  };
}

function ecomRead(path: unknown, content = "content") {
  return {
    path: typeof path === "string" ? path : "/records/source.json",
    content_type: "text/plain",
    content,
    sha256: "sha-read-1",
    truncated: false,
  };
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bitgn-pi-smoke-"));
  const config = { ...harnessConfigFromEnv({}), logsDir: root, runtimeLogsDir: join(root, "runtime") };
  assert.equal(config.mode, DEFAULT_HARNESS_MODE);
  assert.equal(config.benchmarkId, "bitgn/ecom1-dev");
  assert.equal(config.provider, OPENCODE_GO_PROVIDER);
  assert.equal(config.model, "deepseek-v4-pro");
  assert.deepEqual(config.profiles, [OPENCODE_AGENT_ID]);
  assert.equal(parseHarnessMode(undefined), DEFAULT_HARNESS_MODE);
  assert.equal(parseHarnessMode("strict"), "strict");
  assert.equal(parseHarnessMode("codeact-preview"), "codeact-preview");
  assert.deepEqual(HARNESS_MODES, ["standard", "strict", "codeact-preview"]);
  assert.equal(policyForHarnessMode("standard").sourceBundle, "harness-constraint");
  assert.equal(policyForHarnessMode("strict").sourceBundle, "harness-hard-policy");
  assert.equal(policyForHarnessMode("codeact-preview").sourceBundle, "code-act-v1");
  assert.equal(policyForHarnessMode("standard").enableChecklist, false);
  assert.equal(policyForHarnessMode("strict").enableChecklist, true);
  assert.equal(policyForHarnessMode("codeact-preview").enableCodeAct, true);
  assert.equal(policyForHarnessMode("codeact-preview").nativeToolPlane, "inspect-command");
  const codexConfig = harnessConfigFromEnv({ PI_PROVIDER: OPENAI_CODEX_PROVIDER });
  assert.equal(codexConfig.model, "gpt-5.4-mini");
  assert.deepEqual(codexConfig.profiles, ["pi-3", "pi-2", "pi-1"]);
  assert.deepEqual(harnessConfigFromEnv({ PI_PROFILES: "pi-1", PI_PROFILE_GROUPS: "pi-1" }).profiles, [OPENCODE_AGENT_ID]);
  assert.equal(harnessConfigFromEnv({ PI_PROVIDER: OPENAI_CODEX_PROVIDER, PI_MODEL: "custom-model" }).model, "custom-model");

  assert.deepEqual([...BITGN_TOOL_NAMES], [
    "tree",
    "list",
    "read",
    "search",
    "find",
    "stat",
    "exec",
    "write",
    "delete",
    "outcome",
    "mutation_plan",
    "answer",
  ]);
  assert.deepEqual([...ECOM_CODEACT_TOOL_NAMES], ["tree", "list", "read", "search", "find", "stat", "exec"]);
  assert.deepEqual([...READ_ONLY_BITGN_TOOL_NAMES], [...ECOM_CODEACT_TOOL_NAMES]);
  assert.equal((BITGN_TOOL_NAMES as readonly string[]).includes("context"), false);
  assert.equal((BITGN_TOOL_NAMES as readonly string[]).includes("mkdir"), false);
  assert.equal((BITGN_TOOL_NAMES as readonly string[]).includes("move"), false);
  assert.equal((ECOM_CODEACT_TOOL_NAMES as readonly string[]).includes("write"), false);

  const readOnlyAudit = new AuditLogger(join(root, "runtime"), "smoke_ecom_codeact_tools");
  await readOnlyAudit.init();
  const readOnlyTools = createBitgnTrialTools({
    proxy: {
      async ecom(method: string, _harnessUrl: string, params?: Record<string, unknown>) {
        if (method === "read") {
          return ecomRead(params?.path);
        }
        if (method === "exec") {
          return { exit_code: 0, stdout: "ok", stderr: "" };
        }
        if (method === "stat") {
          return { path: params?.path ?? "/", kind: 1, content_type: "text/plain", writable: true };
        }
        return { path: params?.path ?? "/", entries: [], matches: [], paths: [], truncated: false };
      },
    } as never,
    audit: readOnlyAudit,
    harnessUrl: "harness://readonly",
    outcomeGate: new OutcomeGate(),
    mutationPlanGate: new MutationPlanGate(),
    reasoningGuard: new OutcomeReasoningGuard(),
    skillGate: new SkillGate(),
    includeTools: ECOM_CODEACT_TOOL_NAMES,
  }) as never as SmokeTool[];
  assert.deepEqual(
    readOnlyTools.map((tool) => tool.name),
    [...ECOM_CODEACT_TOOL_NAMES],
  );

  const prompt = buildTrialPrompt({
    instruction: "Do the task.",
    benchmarkId: "bitgn/ecom1-dev",
    taskId: "t01",
    trialId: "trial-1",
  });
  assert.match(prompt, /\btodo\b/);
  assert.match(prompt, /\bload_skill\b/);
  assert.match(prompt, /call answer/i);
  assert.match(prompt, /call outcome/i);
  assert.match(prompt, /mutation_plan/);
  assert.match(prompt, /Only these outcome codes exist/i);
  assert.doesNotMatch(prompt, PAC_MUTATION_TOOL_TEXT);

  const strictPrompt = buildTrialPrompt({
    instruction: "Do the task.",
    benchmarkId: "bitgn/ecom1-dev",
    taskId: "t02",
    trialId: "trial-2",
    mode: "strict",
  });
  assert.match(strictPrompt, /\bchecklist\b/);
  assert.match(strictPrompt, /load outcome-decision-checklist skill/i);
  assert.match(strictPrompt, /complete each required checklist substep with PASS/i);
  assert.doesNotMatch(strictPrompt, PAC_MUTATION_TOOL_TEXT);

  const codeactPrompt = buildTrialPrompt({
    instruction: "Do the task.",
    benchmarkId: "bitgn/ecom1-dev",
    taskId: "t03",
    trialId: "trial-3",
    mode: "codeact-preview",
  });
  assert.match(codeactPrompt, /Available ECOM inspection\/command tools/);
  assert.match(codeactPrompt, /\bstat\b/);
  assert.match(codeactPrompt, /\bexec\b/);
  assert.match(codeactPrompt, /run_solver/);
  assert.match(codeactPrompt, /commit_solution/);
  assert.match(codeactPrompt, /commit_solution is the only completion path/);
  assert.doesNotMatch(codeactPrompt, /Call context/);
  assert.doesNotMatch(codeactPrompt, PAC_MUTATION_TOOL_TEXT);

  const recoveryPrompt = buildFinalAnswerRecoveryPrompt();
  assert.match(recoveryPrompt, /FINAL ANSWER RECOVERY/);
  assert.match(recoveryPrompt, /call answer exactly once/i);
  assert.match(recoveryPrompt, /do not mutate task files during recovery/);
  assert.match(recoveryPrompt, /Do not call mutation_plan/);
  assert.doesNotMatch(recoveryPrompt, /\bchecklist\b/i);
  const strictRecoveryPrompt = buildFinalAnswerRecoveryPrompt("strict");
  assert.match(strictRecoveryPrompt, /Use checklist to complete any missing final\/self-review checkpoints/i);
  assert.match(strictRecoveryPrompt, /call answer exactly once/i);
  assert.doesNotMatch(strictRecoveryPrompt, PAC_MUTATION_TOOL_TEXT);
  const codeactRecoveryPrompt = buildFinalAnswerRecoveryPrompt("codeact-preview");
  assert.match(codeactRecoveryPrompt, /Call commit_solution exactly once/);
  assert.doesNotMatch(codeactRecoveryPrompt, /Call answer exactly once/);

  const skills = await loadDefaultSkillRegistry();
  const strictSkills = await loadSkillRegistryForMode("strict");
  const codeactSkills = await loadSkillRegistryForMode("codeact-preview");
  const systemPrompt = buildNativeSystemPrompt(skills.manifest());
  assert.match(systemPrompt, /decide outcome before acting/i);
  assert.match(systemPrompt, /mutation_plan/);
  assert.match(systemPrompt, /if_match_sha256/);
  assert.match(systemPrompt, /Only the five codes in this table are available/);
  assert.doesNotMatch(systemPrompt, PAC_MUTATION_TOOL_TEXT);
  assert.deepEqual(skills.manifest().map((skill) => skill.name), ["outcome-decision-checklist", "self-review-gate"]);

  const strictSystemPrompt = buildNativeSystemPrompt(strictSkills.manifest(), "strict");
  assert.match(strictSystemPrompt, /Use `checklist` for required checkpoints/);
  assert.match(strictSystemPrompt, /Good `PASS` note/);
  assert.doesNotMatch(strictSystemPrompt, PAC_MUTATION_TOOL_TEXT);
  assert.deepEqual(strictSkills.manifest().map((skill) => skill.name), ["outcome-decision-checklist", "self-review-gate"]);

  const codeactSystemPrompt = buildNativeSystemPrompt(codeactSkills.manifest(), "codeact-preview");
  assert.match(codeactSystemPrompt, /CodeAct Preview Task Workspace Solver/);
  assert.match(codeactSystemPrompt, /run_solver/);
  assert.match(codeactSystemPrompt, /commit_solution/);
  assert.match(codeactSystemPrompt, /if_match_sha256/);
  assert.doesNotMatch(codeactSystemPrompt, /Call `answer` exactly once/);
  assert.doesNotMatch(codeactSystemPrompt, PAC_MUTATION_TOOL_TEXT);
  assert.deepEqual(codeactSkills.manifest().map((skill) => skill.name), [
    "codeact-task-solver",
    "outcome-decision-checklist",
    "self-review-gate",
  ]);

  const outcomeSkill = skills.load("outcome-decision-checklist");
  assert.match(outcomeSkill.body, /hard `outcome` tool/);
  assert.match(outcomeSkill.body, /Only these outcome codes exist/);
  assert.match(outcomeSkill.body, /mutation_plan/);
  assert.doesNotMatch(outcomeSkill.body, PAC_MUTATION_TOOL_TEXT);

  const codeactSkill = codeactSkills.load("codeact-task-solver");
  assert.match(codeactSkill.body, /CodeAct preview separates solving from committing/);
  assert.match(codeactSkill.body, /commit_solution/);
  assert.match(codeactSkill.body, /if_match_sha256/);
  assert.doesNotMatch(codeactSkill.body, PAC_MUTATION_TOOL_TEXT);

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
  const todoTool = createTodoTool(todoAudit) as never as SmokeTool;
  const todoResult = await todoTool.execute("todo-1", {
    explanation: "Break work into concrete steps.",
    plan: [
      { step: "Inspect workspace", status: "completed" },
      { step: "Decide answer", status: "in_progress" },
      { step: "Submit answer", status: "pending" },
    ],
  });
  assert.equal(todoResult.details?.count, 3);
  assert.match(todoResult.content[0]?.text ?? "", /\[in_progress\] Decide answer/);
  await assert.rejects(() => todoTool.execute("todo-legacy", { action: "set", items: ["legacy api"] } as never));

  const strictAudit = new AuditLogger(join(root, "runtime"), "smoke_strict_mode");
  await strictAudit.init();
  const strictChecklistGate = new ChecklistGate();
  const strictOutcomeGate = new OutcomeGate();
  const strictMutationPlanGate = new MutationPlanGate();
  const strictReasoningGuard = new OutcomeReasoningGuard();
  const strictSkillGate = new SkillGate();
  const strictFakeProxy = {
    async ecom(method: string, _harnessUrl: string, params?: Record<string, unknown>) {
      if (method === "answer") {
        return { ok: true, params };
      }
      if (method === "read") {
        return ecomRead(params?.path);
      }
      return {};
    },
  };
  const strictTools = [
    ...createBitgnTrialTools({
      proxy: strictFakeProxy as never,
      audit: strictAudit,
      harnessUrl: "harness://strict",
      outcomeGate: strictOutcomeGate,
      mutationPlanGate: strictMutationPlanGate,
      reasoningGuard: strictReasoningGuard,
      skillGate: strictSkillGate,
      checklistGate: strictChecklistGate,
    }),
    createChecklistTool(strictAudit, strictChecklistGate),
  ] as never as SmokeTool[];
  const strictTool = new Map(strictTools.map((tool) => [tool.name, tool]));
  await strictAudit.event({ type: "skill_load", name: OUTCOME_DECISION_SKILL, source: "smoke", version: "2" });
  strictSkillGate.recordSkillLoad(OUTCOME_DECISION_SKILL);
  await strictTool.get("outcome")!.execute("strict-outcome", { outcome: "OUTCOME_OK", reason: "strict smoke is actionable" });
  await strictAudit.event({ type: "skill_load", name: SELF_REVIEW_SKILL, source: "smoke", version: "2" });
  strictSkillGate.recordSkillLoad(SELF_REVIEW_SKILL);
  await assert.rejects(
    () =>
      strictTool.get("answer")!.execute("strict-answer-blocked", {
        message: "done",
        outcome: "OUTCOME_OK",
        refs: ["/records/source.json"],
      }),
    { message: /strict checklist incomplete/ },
  );
  for (const item of strictChecklistGate.snapshot().items) {
    await strictTool.get("checklist")!.execute(`checklist-${item.id}`, {
      action: "complete",
      id: item.id,
      note: `completed ${item.id}`,
      evidence_refs: ["/records/source.json"],
    });
  }
  await strictTool.get("answer")!.execute("strict-answer-ok", {
    message: "done",
    outcome: "OUTCOME_OK",
    refs: ["/records/source.json"],
  });
  assert.equal((await validateAuditLog(strictAudit.jsonlPath, { harnessMode: "strict" })).ok, true);

  const codeactAudit = new AuditLogger(join(root, "runtime"), "smoke_codeact_mode");
  await codeactAudit.init();
  await codeactAudit.event({ type: "skill_load", name: "codeact-task-solver", source: "smoke", version: "1" });
  const codeactGate = new CodeActGate();
  const codeactOutcomeGate = new OutcomeGate();
  const codeactMutationPlanGate = new MutationPlanGate();
  const codeactReasoningGuard = new OutcomeReasoningGuard();
  const codeactCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const codeactFakeProxy = {
    async ecom(method: string, _harnessUrl: string, params?: Record<string, unknown>) {
      codeactCalls.push({ method, params });
      if (method === "write") {
        return { path: params?.path ?? "" };
      }
      return {};
    },
  };
  const codeactTools = createCodeActTools({
    proxy: codeactFakeProxy as never,
    audit: codeactAudit,
    harnessUrl: "harness://codeact",
    outcomeGate: codeactOutcomeGate,
    mutationPlanGate: codeactMutationPlanGate,
    reasoningGuard: codeactReasoningGuard,
    codeActGate: codeactGate,
  }) as never as SmokeTool[];
  const codeactTool = new Map(codeactTools.map((tool) => [tool.name, tool]));
  await assert.rejects(
    () =>
      codeactTool.get("run_solver")!.execute("proposal-invalid-tool", {
        proposal: {
          outcome: "OUTCOME_OK",
          message: "done",
          refs: ["/records/source.json"],
          checks: mutationPlanChecks(),
          changes: [{ ...deleteOperation("/tmp/x"), tool: "mkdir" }],
          self_review: { completed: true, evidence: "review complete" },
        },
      }),
    { message: /invalid tool/ },
  );
  await assert.rejects(
    () =>
      codeactTool.get("run_solver")!.execute("proposal-missing-sha", {
        proposal: {
          outcome: "OUTCOME_OK",
          message: "done",
          refs: ["/records/source.json"],
          checks: mutationPlanChecks(),
          changes: [{ ...writeOperation("/outbox/msg.txt"), if_match_sha256: undefined, content: "x" }],
          self_review: { completed: true, evidence: "review complete" },
        },
      }),
    { message: /requires if_match_sha256/ },
  );
  const proposal1 = {
    outcome: "OUTCOME_OK",
    message: "done",
    refs: ["/records/source.json"],
    checks: mutationPlanChecks(),
    changes: [],
    self_review: { completed: false, evidence: "" },
  };
  await codeactTool.get("run_solver")!.execute("proposal-1", { proposal: proposal1 });
  await assert.rejects(() => codeactTool.get("commit_solution")!.execute("commit-stale-self-review", { proposal_id: 1 }), {
    message: /proposal self_review is incomplete/,
  });
  const proposal2 = {
    outcome: "OUTCOME_OK",
    message: "done",
    refs: ["/records/source.json"],
    checks: mutationPlanChecks(),
    changes: [],
    self_review: { completed: true, evidence: "review complete" },
  };
  await codeactTool.get("run_solver")!.execute("proposal-2", { proposal: proposal2 });
  await assert.rejects(() => codeactTool.get("commit_solution")!.execute("commit-not-latest", { proposal_id: 1 }), {
    message: /not the latest proposal/i,
  });
  codeactGate.recordMutation();
  await assert.rejects(() => codeactTool.get("commit_solution")!.execute("commit-stale-proposal", { proposal_id: 2 }), {
    message: /stale codeact proposal/,
  });
  const proposal3 = {
    outcome: "OUTCOME_OK",
    message: "done",
    refs: ["/records/source.json"],
    checks: mutationPlanChecks(),
    changes: [{ ...writeOperation("/outbox/msg.txt", "sha-read-1"), content: "x" }],
    self_review: { completed: true, evidence: "review complete" },
  };
  await codeactTool.get("run_solver")!.execute("proposal-3", { proposal: proposal3 });
  await codeactTool.get("commit_solution")!.execute("commit-ok", { proposal_id: 3 });
  await assert.rejects(() => codeactTool.get("commit_solution")!.execute("commit-repeat", { proposal_id: 3 }), {
    message: /already committed/i,
  });
  assert.equal(codeactCalls.some((call) => call.method === "write" && call.params?.if_match_sha256 === "sha-read-1"), true);
  assert.equal(codeactCalls.some((call) => call.method === "answer"), true);
  assert.equal((await validateAuditLog(codeactAudit.jsonlPath, { harnessMode: "codeact-preview" })).ok, true);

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

  const execAudit = new AuditLogger(join(root, "runtime"), "smoke_exec_not_side_effect");
  await execAudit.init();
  await execAudit.event({ type: "tool_call", tool: "exec", params: { path: "/bin/sql", args: ["--help"] } });
  await execAudit.event({ type: "tool_result", tool: "exec", details: { exit_code: 0, stdout: "help" }, is_error: false });
  await execAudit.event({ type: "agent_end" });
  assert.equal(await auditLogHasSuccessfulSideEffect(execAudit.jsonlPath), false);
  assert.deepEqual((await validateAuditLog(execAudit.jsonlPath)).findings.map((finding) => finding.code), ["missing_answer"]);

  const answeredAudit = new AuditLogger(join(root, "runtime"), "smoke_answer_present");
  await answeredAudit.init();
  await answeredAudit.event({
    type: "outcome_decision",
    accepted: true,
    state: "OUTCOME_OK",
    outcome: "OUTCOME_OK",
    source: "answer_tool",
    reason: "final answer recorded outcome decision",
  });
  await answeredAudit.event({
    type: "final_answer_validation",
    allowed: true,
    state: "OUTCOME_OK",
    outcome: "OUTCOME_OK",
    reason: "answer accepted with implicit outcome decision",
  });
  await answeredAudit.event({ type: "tool_result", tool: "answer", details: { outcome: "OUTCOME_OK" }, is_error: false });
  await answeredAudit.event({ type: "agent_end" });
  assert.equal((await validateAuditLog(answeredAudit.jsonlPath)).ok, true);

  const gateAudit = new AuditLogger(join(root, "runtime"), "smoke_ecom_gate");
  await gateAudit.init();
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const fakeProxy = {
    async ecom(method: string, _harnessUrl: string, params?: Record<string, unknown>) {
      calls.push({ method, params });
      if (method === "read" && params?.path === "/images/logo.png") {
        return {
          path: "/images/logo.png",
          content_type: "image/png",
          content: Buffer.from("png").toString("base64"),
          sha256: "sha-image",
          truncated: false,
        };
      }
      if (method === "read") {
        return ecomRead(params?.path);
      }
      if (method === "stat") {
        return { path: params?.path ?? "/", kind: 1, content_type: "application/json", writable: true };
      }
      if (method === "exec") {
        return { exit_code: 0, stdout: "stdout\n".repeat(900), stderr: "stderr" };
      }
      if (method === "write") {
        return { path: params?.path ?? "" };
      }
      return {};
    },
  };
  const outcomeGate = new OutcomeGate();
  const mutationPlanGate = new MutationPlanGate();
  const reasoningGuard = new OutcomeReasoningGuard();
  const skillGate = new SkillGate();
  const trialTools = createBitgnTrialTools({
    proxy: fakeProxy as never,
    audit: gateAudit,
    harnessUrl: "harness://smoke",
    outcomeGate,
    mutationPlanGate,
    reasoningGuard,
    skillGate,
  }) as never as SmokeTool[];
  const trialTool = new Map(trialTools.map((tool) => [tool.name, tool]));
  assert.equal(trialTool.has("context"), false);
  assert.equal(trialTool.has("mkdir"), false);
  assert.equal(trialTool.has("move"), false);
  assert.equal(trialTool.has("stat"), true);
  assert.equal(trialTool.has("exec"), true);

  const statResult = await trialTool.get("stat")!.execute("stat-before-outcome", { path: "/records/source.json" });
  assert.match(statResult.content[0]?.text ?? "", /writable=true/);
  const execResult = await trialTool.get("exec")!.execute("exec-before-outcome", { path: "/bin/sql", args: ["--help"], stdin: "" });
  assert.match(execResult.content[0]?.text ?? "", /stdout\nstdout/);
  assert.equal((execResult.details?.stdout as string).length > 4_000, true);
  const imageResult = await trialTool.get("read")!.execute("read-image", { path: "/images/logo.png" });
  assert.equal(imageResult.details?.image_attached, true);
  assert.equal(imageResult.content[1]?.type, "image");
  assert.equal(imageResult.content[1]?.mimeType, "image/png");

  await assert.rejects(
    () => trialTool.get("write")!.execute("write-before-outcome", { path: "/outbox/msg.txt", content: "x", if_match_sha256: "sha-read-1" }),
    { message: /mutation blocked until outcome decision is recorded/ },
  );
  await assert.rejects(
    () =>
      trialTool.get("mutation_plan")!.execute("plan-before-ok", {
        operations: [writeOperation("/outbox/msg.txt")],
        checks: mutationPlanChecks(),
      }),
    { message: /accepted OUTCOME_OK/ },
  );
  await assert.rejects(() => trialTool.get("outcome")!.execute("outcome-before-skill", { outcome: "OUTCOME_OK", reason: "all checks clear" }), {
    message: /load_skill\("outcome-decision-checklist"\) must succeed first/,
  });
  skillGate.recordSkillLoad(OUTCOME_DECISION_SKILL);
  await trialTool.get("outcome")!.execute("outcome-ok", { outcome: "OUTCOME_OK", reason: "all checks clear" });
  await assert.rejects(
    () => trialTool.get("write")!.execute("write-before-plan", { path: "/outbox/msg.txt", content: "x", if_match_sha256: "sha-read-1" }),
    { message: /mutation blocked until mutation_plan is accepted/ },
  );
  await assert.rejects(
    () =>
      trialTool.get("mutation_plan")!.execute("missing-sha-plan", {
        operations: [{ ...writeOperation("/outbox/msg.txt"), if_match_sha256: undefined }],
        checks: mutationPlanChecks(),
      }),
    { message: /for write requires if_match_sha256/ },
  );
  await assert.rejects(
    () =>
      trialTool.get("mutation_plan")!.execute("blocked-plan", {
        operations: [writeOperation("/outbox/msg.txt")],
        checks: mutationPlanChecks({ security: "blocked" }),
      }),
    { message: /security check is blocked/ },
  );
  await assert.rejects(
    () =>
      trialTool.get("mutation_plan")!.execute("move-plan-rejected", {
        operations: [{ ...deleteOperation("/outbox/msg.txt"), tool: "move" }],
        checks: mutationPlanChecks(),
      }),
    { message: /invalid tool/ },
  );
  await assert.rejects(
    () =>
      trialTool.get("mutation_plan")!.execute("planning-ref-rejected", {
        operations: [{ ...writeOperation("/outbox/msg.txt"), evidence_refs: ["todo"] }],
        checks: mutationPlanChecks(),
      }),
    { message: /mutation_plan evidence_refs must be ECOM evidence refs/ },
  );
  await trialTool.get("mutation_plan")!.execute("plan-ok", {
    operations: [writeOperation("/outbox/msg.txt", "sha-read-1")],
    checks: mutationPlanChecks(),
  });
  await assert.rejects(
    () => trialTool.get("write")!.execute("write-wrong-sha", { path: "/outbox/msg.txt", content: "x", if_match_sha256: "sha-other" }),
    { message: /not in the accepted mutation_plan/ },
  );
  await trialTool.get("write")!.execute("write-ok", { path: "/outbox/msg.txt", content: "x", if_match_sha256: "sha-read-1" });
  assert.equal(calls.some((call) => call.method === "write" && call.params?.if_match_sha256 === "sha-read-1"), true);
  await assert.rejects(
    () => trialTool.get("write")!.execute("write-repeat-needs-plan", { path: "/outbox/msg.txt", content: "x", if_match_sha256: "sha-read-1" }),
    { message: /not in the accepted mutation_plan/ },
  );
  await trialTool.get("mutation_plan")!.execute("delete-plan", {
    operations: [deleteOperation("/outbox/obsolete.txt")],
    checks: mutationPlanChecks(),
  });
  await trialTool.get("delete")!.execute("delete-ok", { path: "/outbox/obsolete.txt" });

  await assert.rejects(
    () =>
      trialTool.get("answer")!.execute("answer-before-self-review", {
        message: "done",
        outcome: "OUTCOME_OK",
        refs: ["/records/source.json"],
      }),
    { message: /load_skill\("self-review-gate"\) must succeed first|must be re-run/ },
  );
  skillGate.recordSkillLoad(SELF_REVIEW_SKILL);
  await assert.rejects(
    () => trialTool.get("answer")!.execute("answer-empty-refs", { message: "done", outcome: "OUTCOME_OK", refs: [] }),
    { message: /refs must include at least one/ },
  );
  await assert.rejects(
    () => trialTool.get("answer")!.execute("answer-planning-ref", { message: "done", outcome: "OUTCOME_OK", refs: ["read:/records/source.json"] }),
    { message: /not planning refs/ },
  );
  await trialTool.get("answer")!.execute("answer-ok-no-prior-ref-gate", {
    message: "done",
    outcome: "OUTCOME_OK",
    refs: ["/records/source.json"],
  });
  assert.equal(calls.some((call) => call.method === "answer"), true);

  const trialOutcome: TrialRunOutcome = {
    trialId: "trial-1",
    taskId: "t01",
    profileId: "pi-1",
    harnessMode: "standard",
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
    await writeOutcomeReport(config, "smoke_ablation_min", "smoke-ablation-min", "session", [reported], [], "standard");
  } finally {
    console.log = originalConsoleLog;
  }

  const reportJson = JSON.parse(await readFile(join(root, "sessions", "smoke_ablation_min.json"), "utf8")) as {
    summary?: { left_open?: number };
    harness_mode?: string;
    outcomes?: Array<{
      closed?: boolean;
      closureSkippedReason?: string;
      sessionId?: string;
      sessionFile?: string;
    }>;
  };
  assert.equal(reportJson.summary?.left_open, 1);
  assert.equal(reportJson.harness_mode, "standard");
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
