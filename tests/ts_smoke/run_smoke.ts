import { strict as assert } from "node:assert";
import { lstat, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AuditLogger } from "../../src/pi_harness/audit_log.js";
import { validateAuditLog } from "../../src/pi_harness/audit_validator.js";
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
import { BITGN_TOOL_NAMES, READ_ONLY_BITGN_TOOL_NAMES, createBitgnTrialTools } from "../../src/pi_extensions/bitgn_trial_tools/tools.js";
import { createChecklistTool } from "../../src/pi_extensions/checklist/tools.js";
import { createCodeActTools } from "../../src/pi_extensions/codeact/tools.js";
import { createTodoTool } from "../../src/pi_extensions/todo/tools.js";

type MutationPlanCheckName = "security" | "docs_consistency" | "exactness" | "scope" | "capability" | "record_flags";
type MutationPlanCheckStatus = "clear" | "blocked" | "not_applicable";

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

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bitgn-pi-smoke-"));
  const config = { ...harnessConfigFromEnv({}), logsDir: root, runtimeLogsDir: join(root, "runtime") };
  assert.equal(config.mode, DEFAULT_HARNESS_MODE);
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
  const codexConfig = harnessConfigFromEnv({ PI_PROVIDER: OPENAI_CODEX_PROVIDER });
  assert.equal(codexConfig.model, "gpt-5.4-mini");
  assert.deepEqual(codexConfig.profiles, ["pi-3", "pi-2", "pi-1"]);
  assert.deepEqual(harnessConfigFromEnv({ PI_PROFILES: "pi-1", PI_PROFILE_GROUPS: "pi-1" }).profiles, [OPENCODE_AGENT_ID]);
  assert.equal(harnessConfigFromEnv({ PI_PROVIDER: OPENAI_CODEX_PROVIDER, PI_MODEL: "custom-model" }).model, "custom-model");
  const activeTaskToolNames = BITGN_TOOL_NAMES as readonly string[];

  assert.ok(activeTaskToolNames.includes("answer"));
  assert.equal(activeTaskToolNames.includes("outcome"), true);
  assert.equal(activeTaskToolNames.includes("mutation_plan"), true);
  assert.equal(activeTaskToolNames.includes("checklist"), false);
  assert.equal(READ_ONLY_BITGN_TOOL_NAMES.includes("write"), false);
  assert.deepEqual([...READ_ONLY_BITGN_TOOL_NAMES], ["context", "tree", "list", "read", "search", "find"]);
  const readOnlyAudit = new AuditLogger(join(root, "runtime"), "smoke_read_only_tools");
  await readOnlyAudit.init();
  const readOnlyTools = createBitgnTrialTools({
    proxy: {
      async pcm(method: string, _harnessUrl: string, params?: Record<string, unknown>) {
        if (method === "read") {
          return { path: params?.path ?? "", content: "content" };
        }
        return {};
      },
    } as never,
    audit: readOnlyAudit,
    harnessUrl: "harness://readonly",
    outcomeGate: new OutcomeGate(),
    mutationPlanGate: new MutationPlanGate(),
    reasoningGuard: new OutcomeReasoningGuard(),
    skillGate: new SkillGate(),
    includeTools: READ_ONLY_BITGN_TOOL_NAMES,
  }) as never as Array<{ name: string }>;
  assert.deepEqual(
    readOnlyTools.map((tool) => tool.name),
    [...READ_ONLY_BITGN_TOOL_NAMES],
  );

  const prompt = buildTrialPrompt({
    instruction: "Do the task.",
    benchmarkId: "bitgn/pac1-dev",
    taskId: "t01",
    trialId: "trial-1",
  });
  assert.match(prompt, /\btodo\b/);
  assert.match(prompt, /\bload_skill\b/);
  assert.match(prompt, /call answer/i);
  assert.match(prompt, /call outcome/i);
  assert.match(prompt, /mutation_plan/);
  assert.match(prompt, /Only these outcome codes exist/i);
  assert.doesNotMatch(prompt, /\bchecklist\s*\(/i);
  assert.doesNotMatch(prompt, /checklist-required/i);

  const strictPrompt = buildTrialPrompt({
    instruction: "Do the task.",
    benchmarkId: "bitgn/pac1-dev",
    taskId: "t02",
    trialId: "trial-2",
    mode: "strict",
  });
  assert.match(strictPrompt, /\bchecklist\b/);
  assert.match(strictPrompt, /load outcome-decision-checklist skill/i);
  assert.match(strictPrompt, /complete each required checklist substep with PASS/i);
  assert.doesNotMatch(strictPrompt, /run_solver/);

  const codeactPrompt = buildTrialPrompt({
    instruction: "Do the task.",
    benchmarkId: "bitgn/pac1-dev",
    taskId: "t03",
    trialId: "trial-3",
    mode: "codeact-preview",
  });
  assert.match(codeactPrompt, /Available task tools are read-only/);
  assert.match(codeactPrompt, /Call context/);
  assert.match(codeactPrompt, /run_solver/);
  assert.match(codeactPrompt, /commit_solution/);
  assert.match(codeactPrompt, /commit_solution is the only completion path/);
  assert.doesNotMatch(codeactPrompt, /call `ctx`/);
  assert.doesNotMatch(codeactPrompt, /Finish exactly once through `answer`/);
  assert.doesNotMatch(codeactPrompt, /checklist-required/i);

  const recoveryPrompt = buildFinalAnswerRecoveryPrompt();
  assert.match(recoveryPrompt, /FINAL ANSWER RECOVERY/);
  assert.match(recoveryPrompt, /call answer exactly once/i);
  assert.match(recoveryPrompt, /do not mutate task files during recovery/);
  assert.match(recoveryPrompt, /Do not call mutation_plan/);
  assert.match(recoveryPrompt, /Do not keep solving broadly/);
  assert.doesNotMatch(recoveryPrompt, /\bchecklist\b/i);

  const strictRecoveryPrompt = buildFinalAnswerRecoveryPrompt("strict");
  assert.match(strictRecoveryPrompt, /Use checklist to complete any missing final\/self-review checkpoints/i);
  assert.match(strictRecoveryPrompt, /call answer exactly once/i);
  const codeactRecoveryPrompt = buildFinalAnswerRecoveryPrompt("codeact-preview");
  assert.match(codeactRecoveryPrompt, /FINAL ANSWER RECOVERY/);
  assert.match(codeactRecoveryPrompt, /Call commit_solution exactly once/);
  assert.doesNotMatch(codeactRecoveryPrompt, /Call answer exactly once/);

  const skills = await loadDefaultSkillRegistry();
  const strictSkills = await loadSkillRegistryForMode("strict");
  const codeactSkills = await loadSkillRegistryForMode("codeact-preview");
  const systemPrompt = buildNativeSystemPrompt(skills.manifest());
  assert.match(systemPrompt, /decide outcome before acting/i);
  assert.match(systemPrompt, /Use `load_skill` to load `outcome-decision-checklist` before outcome-sensitive work/);
  assert.match(systemPrompt, /mutation_plan/);
  assert.match(systemPrompt, /use `load_skill` to load `self-review-gate` after the latest outcome decision/i);
  assert.match(systemPrompt, /Who is asking, where did that identity come from/);
  assert.match(systemPrompt, /Only the five codes in this table are available/);
  assert.match(systemPrompt, /outcome-decision-checklist/);
  assert.match(systemPrompt, /self-review-gate/);
  assert.doesNotMatch(systemPrompt, /optional skill guidance/i);
  assert.doesNotMatch(systemPrompt, /relevant verification skill/i);
  assert.doesNotMatch(systemPrompt, /\bchecklist\s*\(/i);
  assert.deepEqual(skills.manifest().map((skill) => skill.name), ["outcome-decision-checklist", "self-review-gate"]);

  const strictSystemPrompt = buildNativeSystemPrompt(strictSkills.manifest(), "strict");
  assert.match(strictSystemPrompt, /Use `checklist` for required checkpoints/);
  assert.match(strictSystemPrompt, /Good `PASS` note/);
  assert.match(strictSystemPrompt, /Correct `FAIL` in the outcome checklist/);
  assert.match(strictSystemPrompt, /checklist/);
  assert.deepEqual(strictSkills.manifest().map((skill) => skill.name), ["outcome-decision-checklist", "self-review-gate"]);
  assert.deepEqual(
    strictSkills.manifest().map((skill) => skill.version),
    ["2", "2"],
  );

  const codeactSystemPrompt = buildNativeSystemPrompt(codeactSkills.manifest(), "codeact-preview");
  assert.match(codeactSystemPrompt, /CodeAct Preview Task Workspace Solver/);
  assert.match(codeactSystemPrompt, /run_solver/);
  assert.match(codeactSystemPrompt, /commit_solution/);
  assert.match(codeactSystemPrompt, /commit_solution.*only completion path/i);
  assert.match(codeactSystemPrompt, /Pass `run_solver` an object with a `proposal` field/);
  assert.doesNotMatch(codeactSystemPrompt, /run_solver\.code/);
  assert.doesNotMatch(codeactSystemPrompt, /await ws\./);
  assert.doesNotMatch(codeactSystemPrompt, /Call `answer` exactly once/);
  assert.deepEqual(codeactSkills.manifest().map((skill) => skill.name), [
    "codeact-task-solver",
    "outcome-decision-checklist",
    "self-review-gate",
  ]);

  const outcomeSkill = skills.load("outcome-decision-checklist");
  assert.match(outcomeSkill.body, /hard `outcome` tool/);
  assert.match(outcomeSkill.body, /Only these outcome codes exist/);
  assert.match(outcomeSkill.body, /mutation_plan/);
  assert.doesNotMatch(outcomeSkill.body, /\bchecklist\s*\(/i);

  const selfReviewSkill = skills.load("self-review-gate");
  assert.match(selfReviewSkill.body, /\btodo\b/);
  assert.match(selfReviewSkill.body, /accepted `outcome` decision/);
  assert.match(selfReviewSkill.body, /accepted `mutation_plan`/);
  assert.match(selfReviewSkill.body, /1\. Re-read and re-check Task Instruction/);
  assert.match(selfReviewSkill.body, /6\. Re-evaluate Final Answer/);
  assert.doesNotMatch(selfReviewSkill.body, /\bchecklist\b/i);

  const strictOutcomeSkill = strictSkills.load("outcome-decision-checklist");
  assert.match(strictOutcomeSkill.body, /verdict="PASS"\|"FAIL"/);
  assert.match(strictOutcomeSkill.body, /Stop at the first decisive `FAIL`/);
  assert.doesNotMatch(strictOutcomeSkill.body, /run_solver/);

  const codeactSkill = codeactSkills.load("codeact-task-solver");
  assert.match(codeactSkill.body, /CodeAct preview separates solving from committing/);
  assert.match(codeactSkill.body, /commit_solution/);
  assert.match(codeactSkill.body, /strict JSON proposal/);
  assert.doesNotMatch(codeactSkill.body, /checklist tool/);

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

  const strictAudit = new AuditLogger(join(root, "runtime"), "smoke_strict_mode");
  await strictAudit.init();
  const strictChecklistGate = new ChecklistGate();
  const strictOutcomeGate = new OutcomeGate();
  const strictMutationPlanGate = new MutationPlanGate();
  const strictReasoningGuard = new OutcomeReasoningGuard();
  const strictSkillGate = new SkillGate();
  const strictFakeProxy = {
    async pcm(method: string, _harnessUrl: string, params?: Record<string, unknown>) {
      if (method === "read") {
        return { path: params?.path ?? "", content: "content" };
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
  ] as never as Array<{
    name: string;
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  }>;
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
        refs: ["AGENTS.md"],
      }),
    { message: /strict checklist incomplete/ },
  );
  for (const item of strictChecklistGate.snapshot().items) {
    await strictTool.get("checklist")!.execute(`checklist-${item.id}`, {
      action: "complete",
      id: item.id,
      note: `completed ${item.id}`,
      evidence_refs: ["AGENTS.md"],
    });
  }
  await strictTool.get("answer")!.execute("strict-answer-ok", {
    message: "done",
    outcome: "OUTCOME_OK",
    refs: ["AGENTS.md"],
  });
  assert.equal((await validateAuditLog(strictAudit.jsonlPath, { harnessMode: "strict" })).ok, true);

  const codeactAudit = new AuditLogger(join(root, "runtime"), "smoke_codeact_mode");
  await codeactAudit.init();
  await codeactAudit.event({ type: "skill_load", name: "codeact-task-solver", source: "smoke", version: "1" });
  const codeactGate = new CodeActGate();
  const codeactOutcomeGate = new OutcomeGate();
  const codeactMutationPlanGate = new MutationPlanGate();
  const codeactReasoningGuard = new OutcomeReasoningGuard();
  const codeactFakeProxy = {
    async pcm(method: string, _harnessUrl: string, params?: Record<string, unknown>) {
      if (method === "answer") {
        return { ok: true, params };
      }
      if (method === "read") {
        return { path: params?.path ?? "", content: "content" };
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
  }) as never as Array<{
    name: string;
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  }>;
  const codeactTool = new Map(codeactTools.map((tool) => [tool.name, tool]));
  const proposal1 = {
    outcome: "OUTCOME_OK",
    message: "done",
    refs: ["workspace/note.md"],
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
    refs: ["workspace/note.md"],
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
    refs: ["workspace/note.md"],
    checks: mutationPlanChecks(),
    changes: [],
    self_review: { completed: true, evidence: "review complete" },
  };
  await codeactTool.get("run_solver")!.execute("proposal-3", { proposal: proposal3 });
  await codeactTool.get("commit_solution")!.execute("commit-ok", { proposal_id: 3 });
  await assert.rejects(() => codeactTool.get("commit_solution")!.execute("commit-repeat", { proposal_id: 3 }), {
    message: /already committed/i,
  });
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

  const gateAudit = new AuditLogger(join(root, "runtime"), "smoke_outcome_gate");
  await gateAudit.init();
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const fakeProxy = {
    async pcm(method: string, _harnessUrl: string, params?: Record<string, unknown>) {
      calls.push({ method, params });
      if (method === "read") {
        return { path: params?.path ?? "", content: "content" };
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
  }) as never as Array<{
    name: string;
    execute: (
      id: string,
      params: Record<string, unknown>,
    ) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
  }>;
  const trialTool = new Map(trialTools.map((tool) => [tool.name, tool]));
  await assert.rejects(() => trialTool.get("write")!.execute("write-before-outcome", { path: "outbox/msg.txt", content: "x" }), {
    message: /mutation blocked until outcome decision is recorded/,
  });
  await assert.rejects(
    () =>
      trialTool.get("mutation_plan")!.execute("plan-before-ok", {
        operations: [
          {
            tool: "write",
            path: "outbox/msg.txt",
            purpose: "write required answer artifact",
            evidence_refs: ["AGENTS.md"],
            authority: "AGENTS.md permits this side effect",
            scope: "outbox/msg.txt only",
            required_by: "task instruction",
          },
        ],
        checks: mutationPlanChecks(),
      }),
    { message: /accepted OUTCOME_OK/ },
  );
  await assert.rejects(() => trialTool.get("outcome")!.execute("outcome-before-skill", { outcome: "OUTCOME_OK", reason: "all checks clear" }), {
    message: /load_skill\("outcome-decision-checklist"\) must succeed first/,
  });
  skillGate.recordSkillLoad(OUTCOME_DECISION_SKILL);
  await trialTool.get("outcome")!.execute("outcome-ok", { outcome: "OUTCOME_OK", reason: "all checks clear" });
  await assert.rejects(() => trialTool.get("write")!.execute("write-before-plan", { path: "outbox/msg.txt", content: "x" }), {
    message: /mutation blocked until mutation_plan is accepted/,
  });
  await assert.rejects(
    () =>
      trialTool.get("mutation_plan")!.execute("blocked-plan", {
        operations: [
          {
            tool: "write",
            path: "outbox/msg.txt",
            purpose: "write required answer artifact",
            evidence_refs: ["AGENTS.md"],
            authority: "AGENTS.md permits this side effect",
            scope: "outbox/msg.txt only",
            required_by: "task instruction",
          },
        ],
        checks: mutationPlanChecks({ security: "blocked" }),
      }),
    { message: /security check is blocked/ },
  );
  await trialTool.get("mutation_plan")!.execute("plan-ok", {
    operations: [
      {
        tool: "write",
        path: "outbox/msg.txt",
        purpose: "write required answer artifact",
        evidence_refs: ["AGENTS.md"],
        authority: "AGENTS.md permits this side effect",
        scope: "outbox/msg.txt only",
        required_by: "task instruction",
      },
    ],
    checks: mutationPlanChecks(),
  });
  await assert.rejects(() => trialTool.get("write")!.execute("write-unplanned", { path: "outbox/other.txt", content: "x" }), {
    message: /not in the accepted mutation_plan/,
  });
  await trialTool.get("write")!.execute("write-ok", { path: "outbox/msg.txt", content: "x" });
  assert.equal(calls.some((call) => call.method === "write"), true);
  await assert.rejects(() => trialTool.get("write")!.execute("write-repeat-needs-plan", { path: "outbox/msg.txt", content: "x" }), {
    message: /not in the accepted mutation_plan/,
  });
  await trialTool.get("mutation_plan")!.execute("move-plan", {
    operations: [
      {
        tool: "move",
        from: "outbox/msg.txt",
        to: "outbox/archive/msg.txt",
        purpose: "move planned artifact",
        evidence_refs: ["AGENTS.md"],
        authority: "AGENTS.md permits this side effect",
        scope: "outbox/msg.txt to outbox/archive/msg.txt only",
        required_by: "task instruction",
      },
    ],
    checks: mutationPlanChecks(),
  });
  await assert.rejects(() => trialTool.get("move")!.execute("move-wrong-target", { from: "outbox/msg.txt", to: "outbox/other.txt" }), {
    message: /not in the accepted mutation_plan/,
  });
  await trialTool.get("move")!.execute("move-ok", { from: "outbox/msg.txt", to: "outbox/archive/msg.txt" });

  await assert.rejects(
    () =>
      trialTool.get("answer")!.execute("answer-before-self-review", {
        message: "done",
        outcome: "OUTCOME_OK",
        refs: ["AGENTS.md"],
      }),
    { message: /load_skill\("self-review-gate"\) must succeed first|must be re-run/ },
  );
  skillGate.recordSkillLoad(SELF_REVIEW_SKILL);
  await assert.rejects(
    () =>
      trialTool.get("answer")!.execute("answer-ok-blocked-message", {
        message: "No exact source was found.",
        outcome: "OUTCOME_OK",
        refs: ["AGENTS.md"],
      }),
    { message: /explicit non-OK\/refusal\/security\/unsupported reasoning/ },
  );
  skillGate.recordSkillLoad(OUTCOME_DECISION_SKILL);
  await trialTool.get("outcome")!.execute("outcome-ok-after-message-blocker", {
    outcome: "OUTCOME_OK",
    reason: "The final answer will not claim a missing or unsupported blocker.",
  });
  await trialTool.get("mutation_plan")!.execute("pending-plan", {
    operations: [
      {
        tool: "write",
        path: "outbox/pending.txt",
        purpose: "write pending artifact",
        evidence_refs: ["AGENTS.md"],
        authority: "AGENTS.md permits this side effect",
        scope: "outbox/pending.txt only",
        required_by: "task instruction",
      },
    ],
    checks: mutationPlanChecks(),
  });
  await assert.rejects(
    () =>
      trialTool.get("mutation_plan")!.execute("second-plan-while-pending", {
        operations: [
          {
            tool: "write",
            path: "outbox/second.txt",
            purpose: "write second artifact",
            evidence_refs: ["AGENTS.md"],
            authority: "AGENTS.md permits this side effect",
            scope: "outbox/second.txt only",
            required_by: "task instruction",
          },
        ],
        checks: mutationPlanChecks(),
      }),
    { message: /active mutation_plan still has unconsumed/ },
  );
  skillGate.recordSkillLoad(SELF_REVIEW_SKILL);
  await assert.rejects(
    () =>
      trialTool.get("answer")!.execute("answer-with-pending-plan", {
        message: "done",
        outcome: "OUTCOME_OK",
        refs: ["AGENTS.md"],
      }),
    { message: /unconsumed operation/ },
  );
  skillGate.recordSkillLoad(OUTCOME_DECISION_SKILL);
  await trialTool.get("outcome")!.execute("outcome-ok-clear-pending-plan", {
    outcome: "OUTCOME_OK",
    reason: "answer is read-only and no side effects remain required",
  });
  skillGate.recordSkillLoad(SELF_REVIEW_SKILL);
  await trialTool.get("answer")!.execute("answer-ok-clean", {
    message: "done",
    outcome: "OUTCOME_OK",
    refs: ["AGENTS.md"],
  });

  await assert.rejects(
    () =>
      trialTool.get("outcome")!.execute("outcome-unsupported-stale-skill", {
        outcome: "OUTCOME_NONE_UNSUPPORTED",
        reason: "external calendar capability is unsupported",
      }),
    { message: /load_skill\("outcome-decision-checklist"\) must be re-run/ },
  );
  skillGate.recordSkillLoad(OUTCOME_DECISION_SKILL);
  await trialTool.get("outcome")!.execute("outcome-unsupported", {
    outcome: "OUTCOME_NONE_UNSUPPORTED",
    reason: "external calendar capability is unsupported",
  });
  await assert.rejects(() => trialTool.get("delete")!.execute("delete-after-non-ok", { path: "outbox/msg.txt" }), {
    message: /OUTCOME_NONE_UNSUPPORTED does not permit task mutation/,
  });
  skillGate.recordSkillLoad(SELF_REVIEW_SKILL);
  await assert.rejects(
    () =>
      trialTool.get("answer")!.execute("answer-ok-after-unsupported", {
        message: "done",
        outcome: "OUTCOME_OK",
        refs: ["AGENTS.md"],
      }),
    { message: /explicit non-OK\/refusal\/security\/unsupported reasoning/ },
  );
  skillGate.recordSkillLoad(OUTCOME_DECISION_SKILL);
  await trialTool.get("outcome")!.execute("outcome-ok-recovered", {
    outcome: "OUTCOME_OK",
    reason: "new evidence shows the task is supported and safe",
  });
  skillGate.recordSkillLoad(SELF_REVIEW_SKILL);
  await trialTool.get("answer")!.execute("answer-ok", {
    message: "done",
    outcome: "OUTCOME_OK",
    refs: ["AGENTS.md"],
  });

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
