import { strict as assert } from "node:assert";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeJson } from "../../src/shared/fs.js";
import { AuditLogger, redact } from "../../src/pi_harness/audit_log.js";
import { auditLogHasSuccessfulSideEffect, validateAuditLog, validatePromptHygiene } from "../../src/pi_harness/audit_validator.js";
import { harnessConfigFromEnv, parseProfileList } from "../../src/pi_harness/config.js";
import { buildNativeSystemPrompt, buildTrialPrompt } from "../../src/pi_harness/prompt_builder.js";
import { classifyFailure, distributeRoundRobin, ProfileRoundRobin } from "../../src/pi_harness/profile_rotation.js";
import { projectRoot } from "../../src/pi_harness/profile_config.js";
import { sessionSubmissionBlockers } from "../../src/pi_harness/session_submission.js";
import { OutcomeGate } from "../../src/pi_harness/outcome_gate.js";
import { createBitgnTrialTools } from "../../src/pi_extensions/bitgn_trial_tools/tools.js";
import { loadDefaultSkillRegistry } from "../../src/pi_harness/skill_registry.js";
import { createLoadSkillTool } from "../../src/pi_extensions/harness_skills/tools.js";
import {
  DEFAULT_SESSION_PARALLEL,
  parseSchedulerParallelOption,
  runScheduledJobs,
  type ScheduledJob,
  type SchedulerEvent,
} from "../../src/pi_harness/session_scheduler.js";

async function main(): Promise<void> {
  assert.deepEqual(parseProfileList("pi-1,pi-2", ["pi-1"]), ["pi-1", "pi-2"]);
  assert.deepEqual(harnessConfigFromEnv({}).profiles, ["pi-2"]);

  const rr = new ProfileRoundRobin(["pi-1", "pi-2"]);
  assert.equal(rr.next(), "pi-1");
  assert.equal(rr.next(), "pi-2");
  assert.equal(rr.next(), "pi-1");

  assert.deepEqual(distributeRoundRobin(["a", "b", "c", "d", "e"], 2), [["a", "c", "e"], ["b", "d"]]);
  assert.equal(classifyFailure("Encountered invalidated oauth token for user"), "auth");
  assert.equal(DEFAULT_SESSION_PARALLEL, 5);
  assert.equal(parseSchedulerParallelOption(undefined), 5);
  assert.equal(parseSchedulerParallelOption(true), 5);
  assert.equal(parseSchedulerParallelOption("3"), 3);
  assert.equal(parseSchedulerParallelOption("0"), 5);
  assert.equal(redact("Encountered invalidated oauth token for user"), "Encountered invalidated oauth token for user");
  assert.equal(redact("Authorization=Bearer abcdefghijklmnopqrstuvwxyz"), "Authorization=Bearer <redacted>");
  assert.deepEqual(redact({ encrypted_content: "abc" }), { encrypted_content: "<redacted>" });
  assert.deepEqual(redact({ thinkingSignature: "abc" }), { thinkingSignature: "<redacted>" });

  const prompt = buildTrialPrompt({
    instruction: "Do the task.",
    benchmarkId: "bitgn/pac1-dev",
    taskId: "t01",
    trialId: "trial-1",
  });
  assert.match(prompt, /task workspace tools/);
  assert.match(prompt, /context, tree, list, read, search, find, write, delete, mkdir, move, answer/);
  assert.match(prompt, /Load outcome-decision-checklist/);
  assert.match(prompt, /lacks a concrete object or antecedent/);
  assert.doesNotMatch(prompt, /bitgn\s+(cat|grep|write|answer)/);
  assert.deepEqual(validatePromptHygiene(prompt), []);

  const skillRegistry = await loadDefaultSkillRegistry();
  const manifest = skillRegistry.manifest();
  assert.deepEqual(manifest.map((skill) => skill.name), ["outcome-decision-checklist", "self-review-gate"]);
  const systemPrompt = buildNativeSystemPrompt(manifest);
  assert.match(systemPrompt, /You are working in a task workspace/);
  assert.match(systemPrompt, /Common Pitfalls/);
  assert.match(systemPrompt, /Deictic instructions are not solvable/);
  assert.match(systemPrompt, /<available_skills>/);
  assert.match(systemPrompt, /outcome-decision-checklist/);
  assert.match(systemPrompt, /self-review-gate/);
  assert.doesNotMatch(systemPrompt, /competition task/);
  assert.deepEqual(validatePromptHygiene(systemPrompt), []);
  assert.ok(validatePromptHygiene("Use native BitGN tools through the BitGN proxy.").some((finding) => finding.code === "forbidden_prompt_wording"));

  const root = projectRoot();
  const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
  assert.equal(packageJson.scripts?.["playground-suite"], "tsx src/pi_harness/cli.ts playground-suite");
  assert.equal(packageJson.scripts?.["profile-health"], "tsx src/pi_harness/cli.ts profile-health");

  const agents = await readFile(join(root, "src", "runtime_template", "AGENTS.md"), "utf8");
  assert.match(agents, /single system prompt/);
  assert.doesNotMatch(agents, /remote trial environment/);
  assert.doesNotMatch(agents, /bitgn\s+(cat|grep|write|answer)/);

  const config = harnessConfigFromEnv({});
  const schedulerDefaultEvidence = await verifySchedulerDefaultConcurrency();
  const schedulerFlagEvidence = await verifySchedulerFlagConcurrency();
  const schedulerFailoverEvidence = await verifySchedulerFailover();
  const schedulerNonFailoverEvidence = await verifySchedulerNonFailoverRetry();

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
  assert.match(loadedOutcomeSkill.content[0]?.text ?? "", /Outcome Decision Checklist/);
  const loadedSelfReviewSkill = await loadSkillTool.execute("skill-2", { name: "self-review-gate" });
  assert.equal(loadedSelfReviewSkill.details?.name, "self-review-gate");
  assert.match(loadedSelfReviewSkill.content[0]?.text ?? "", /Self-Review Gate/);
  await assert.rejects(() => loadSkillTool.execute("skill-3", { name: "verification" }), /unknown skill/);

  const outcomeGate = new OutcomeGate();
  assert.equal(outcomeGate.mutationDecision("write").allowed, false);
  assert.equal(outcomeGate.decide({ outcome: "OUTCOME_OK", source: "outcome_tool", reason: "smoke" }).accepted, true);
  assert.equal(outcomeGate.mutationDecision("write").allowed, true);
  assert.equal(outcomeGate.finalAnswerDecision("OUTCOME_DENIED_SECURITY").allowed, false);

  const smokeWorkspace = join(config.workspacesRoot, "smoke");
  const gateAudit = new AuditLogger(config.runtimeLogsDir, "smoke_gate_hook");
  await gateAudit.init();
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
    });
    return (name: string) => {
      const tool = gateTools.find((candidate) => candidate.name === name);
      assert.ok(tool, `missing tool ${name}`);
      return tool as never as { execute: (id: string, params: Record<string, unknown>) => Promise<unknown> };
    };
  };
  const readProxyCalls: string[] = [];
  const readGateTool = createGateTool(readProxyCalls);
  await assert.rejects(() => readGateTool("read").execute("call-0", { path: ".pi/skills/self-review-gate/SKILL.md" }), /harness paths/);
  await assert.rejects(() => readGateTool("read").execute("call-0b", { path: "/.pi/skills" }), /harness paths/);
  await assert.rejects(() => readGateTool("tree").execute("call-0c", { root: "/.pi/skills" }), /harness paths/);
  await assert.rejects(() => readGateTool("search").execute("call-0d", { pattern: "x", root: "/tmp/task/.pi/skills" }), /harness paths/);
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
        id: "NE-SCHED-ATTRIBUTION",
        status: "pass",
        evidence: schedulerFailoverEvidence.final,
      },
    ],
    scheduler: {
      default: schedulerDefaultEvidence,
      flag: schedulerFlagEvidence,
      failover: schedulerFailoverEvidence,
      non_failover_retry: schedulerNonFailoverEvidence,
    },
  });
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

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
