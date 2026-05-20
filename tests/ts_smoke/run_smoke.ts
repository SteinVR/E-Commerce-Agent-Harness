import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeJson } from "../../src/shared/fs.js";
import { AuditLogger, redact } from "../../src/pi_harness/audit_log.js";
import { auditLogHasSuccessfulSideEffect, validateAuditLog } from "../../src/pi_harness/audit_validator.js";
import { harnessConfigFromEnv, parseProfileList } from "../../src/pi_harness/config.js";
import { buildTrialPrompt } from "../../src/pi_harness/prompt_builder.js";
import { classifyFailure, distributeRoundRobin, ProfileRoundRobin } from "../../src/pi_harness/profile_rotation.js";
import { projectRoot } from "../../src/pi_harness/profile_config.js";
import { sessionSubmissionBlockers } from "../../src/pi_harness/session_submission.js";
import { tryReadLocalSkillFile } from "../../src/pi_extensions/bitgn_trial_tools/local_skill_access.js";

async function main(): Promise<void> {
  assert.deepEqual(parseProfileList("pi-1,pi-2", ["pi-1"]), ["pi-1", "pi-2"]);
  assert.deepEqual(harnessConfigFromEnv({}).profiles, ["pi-2"]);

  const rr = new ProfileRoundRobin(["pi-1", "pi-2"]);
  assert.equal(rr.next(), "pi-1");
  assert.equal(rr.next(), "pi-2");
  assert.equal(rr.next(), "pi-1");

  assert.deepEqual(distributeRoundRobin(["a", "b", "c", "d", "e"], 2), [["a", "c", "e"], ["b", "d"]]);
  assert.equal(classifyFailure("Encountered invalidated oauth token for user"), "auth");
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
  assert.match(prompt, /native BitGN tools/);
  assert.match(prompt, /context, tree, list, read, search, find, write, delete, mkdir, move, answer/);
  assert.match(prompt, /lacks a concrete object or antecedent/);
  assert.doesNotMatch(prompt, /bitgn\s+(cat|grep|write|answer)/);

  const root = projectRoot();
  const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
  assert.equal(packageJson.scripts?.["playground-suite"], "tsx src/pi_harness/cli.ts playground-suite");
  assert.equal(packageJson.scripts?.["profile-health"], "tsx src/pi_harness/cli.ts profile-health");

  const agents = await readFile(join(root, "src", "runtime_template", "AGENTS.md"), "utf8");
  assert.match(agents, /native Pi tools/);
  assert.match(agents, /Deictic instructions are not solvable/);
  assert.doesNotMatch(agents, /bitgn\s+(cat|grep|write|answer)/);

  const config = harnessConfigFromEnv({});
  const concurrentAudit = new AuditLogger(config.runtimeLogsDir, "smoke_concurrent");
  await concurrentAudit.init();
  await Promise.all(
    Array.from({ length: 20 }, (_, index) => concurrentAudit.event({ type: "concurrent_write", index, payload: "x".repeat(1000) })),
  );
  const concurrentLines = (await readFile(concurrentAudit.jsonlPath, "utf8")).trim().split("\n");
  assert.equal(concurrentLines.length, 21);
  concurrentLines.forEach((line) => JSON.parse(line));

  const runtimeWorkspace = join(root, "src", "runtime_template");
  const runtimeSkillRoot = join(runtimeWorkspace, ".pi", "skills");
  const runtimeVerificationSkill = join(runtimeSkillRoot, "verification", "SKILL.md");
  const localSkill = await tryReadLocalSkillFile(runtimeVerificationSkill, {
    workspaceRoot: runtimeWorkspace,
    skillRoots: [runtimeSkillRoot],
  });
  assert.match(localSkill?.content ?? "", /Outcome decision checklist/);
  const deniedLocal = await tryReadLocalSkillFile(join(runtimeWorkspace, "AGENTS.md"), {
    workspaceRoot: runtimeWorkspace,
    skillRoots: [runtimeSkillRoot],
  });
  assert.equal(deniedLocal, undefined);

  const smokeWorkspace = join(config.workspacesRoot, "smoke");
  const smokeSkillPath = join(smokeWorkspace, ".pi", "skills", "verification", "SKILL.md");
  const audit = new AuditLogger(config.runtimeLogsDir, "smoke");
  await audit.init();
  await audit.event({ type: "trial_start", workspace: smokeWorkspace });
  await audit.event({ type: "prompt_assembled", prompt: "x" });
  await audit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [{ name: "verification", file_path: smokeSkillPath }],
  });
  await audit.event({ type: "active_tools", tools: ["context", "read", "answer", "todo"] });
  await audit.event({ type: "tool_call", tool: "read", params: { path: ".pi/skills/verification/SKILL.md" } });
  await audit.event({ type: "tool_result", tool: "read", details: { path: smokeSkillPath, local_skill: true }, is_error: false });
  await audit.event({ type: "tool_call", tool: "answer", params: {} });
  await audit.event({ type: "tool_result", tool: "answer", is_error: false });
  await audit.event({ type: "agent_end" });
  await writeJson(join(audit.rootDir, "dummy.json"), { ok: true });
  const result = await validateAuditLog(audit.jsonlPath);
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
    skills: [{ name: "verification", file_path: "/tmp/bitgn-trial/.pi/skills/verification/SKILL.md" }],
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
    skills: [{ name: "verification", file_path: smokeSkillPath }],
  });
  await earlyMutationAudit.event({ type: "active_tools", tools: ["read", "write", "answer"] });
  await earlyMutationAudit.event({ type: "tool_call", tool: "write", params: { path: "/data/out.txt", content: "x" } });
  await earlyMutationAudit.event({ type: "tool_result", tool: "write", is_error: false });
  await earlyMutationAudit.event({ type: "tool_call", tool: "read", params: { path: ".pi/skills/verification/SKILL.md" } });
  await earlyMutationAudit.event({ type: "tool_result", tool: "read", details: { path: smokeSkillPath, local_skill: true }, is_error: false });
  await earlyMutationAudit.event({ type: "tool_call", tool: "answer", params: {} });
  await earlyMutationAudit.event({ type: "tool_result", tool: "answer", is_error: false });
  const earlyMutation = await validateAuditLog(earlyMutationAudit.jsonlPath);
  assert.equal(earlyMutation.ok, false);
  assert.equal(await auditLogHasSuccessfulSideEffect(earlyMutationAudit.jsonlPath), true);
  assert.ok(earlyMutation.findings.some((finding) => finding.code === "mutation_before_verification"));

  const verifiedMutationAudit = new AuditLogger(config.runtimeLogsDir, "smoke_verified_mutation");
  await verifiedMutationAudit.init();
  await verifiedMutationAudit.event({ type: "trial_start", workspace: smokeWorkspace });
  await verifiedMutationAudit.event({ type: "prompt_assembled", prompt: "x" });
  await verifiedMutationAudit.event({
    type: "session_resources",
    agents_files: [{ path: "AGENTS.md", bytes: 1 }],
    skills: [{ name: "verification", file_path: smokeSkillPath }],
  });
  await verifiedMutationAudit.event({ type: "active_tools", tools: ["read", "write", "answer"] });
  await verifiedMutationAudit.event({ type: "tool_call", tool: "read", params: { path: ".pi/skills/verification/SKILL.md" } });
  await verifiedMutationAudit.event({ type: "tool_result", tool: "read", details: { path: smokeSkillPath, local_skill: true }, is_error: false });
  await verifiedMutationAudit.event({ type: "tool_call", tool: "write", params: { path: "/data/out.txt", content: "x" } });
  await verifiedMutationAudit.event({ type: "tool_result", tool: "write", is_error: false });
  await verifiedMutationAudit.event({ type: "tool_call", tool: "answer", params: {} });
  await verifiedMutationAudit.event({ type: "tool_result", tool: "answer", is_error: false });
  const verifiedMutation = await validateAuditLog(verifiedMutationAudit.jsonlPath);
  assert.equal(verifiedMutation.ok, true);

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
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
