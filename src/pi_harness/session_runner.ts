import { getModels } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRegistry,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
} from "@earendil-works/pi-coding-agent";

import { ECOM_CODEACT_TOOL_NAMES, createBitgnTrialTools } from "../pi_extensions/bitgn_trial_tools/tools.js";
import { createChecklistTool } from "../pi_extensions/checklist/tools.js";
import { createCodeActTools } from "../pi_extensions/codeact/tools.js";
import { createLoadSkillTool } from "../pi_extensions/harness_skills/tools.js";
import { createTodoTool } from "../pi_extensions/todo/tools.js";
import { snapshotTextFiles } from "../shared/fs.js";
import { summarizeError } from "../shared/logging.js";
import { type AuditLogger } from "./audit_log.js";
import {
  auditLogHasSuccessfulAnswer,
  auditLogHasSuccessfulSideEffect,
  validateAuditLog,
  type AuditValidationResult,
} from "./audit_validator.js";
import { type BitgnProxyClient, type TrialInfo } from "./bitgn_proxy_client.js";
import { ChecklistGate } from "./checklist_gate.js";
import { CodeActGate } from "./codeact_gate.js";
import { type HarnessConfig } from "./config.js";
import { type HarnessMode, policyForHarnessMode } from "./harness_mode.js";
import { MutationPlanGate } from "./mutation_plan_gate.js";
import { OutcomeReasoningGuard } from "./outcome_reasoning_guard.js";
import { OutcomeGate } from "./outcome_gate.js";
import { buildFinalAnswerRecoveryPrompt, buildNativeSystemPrompt, buildTrialPrompt } from "./prompt_builder.js";
import {
  type AgentProfileId,
  OPENCODE_AGENT_ID,
  opencodeAgentRoot,
  opencodeSessionsDir,
  profileRoot,
  profileSessionsDir,
} from "./profile_config.js";
import { createHarnessAuthStorage } from "./provider_auth.js";
import { prepareWorkspace } from "./runtime_workspace.js";
import { SkillGate } from "./skill_gate.js";
import { loadSkillRegistryForMode } from "./skill_registry.js";

export const FINAL_ANSWER_RECOVERY_TIMEOUT_MS = 5 * 60 * 1000;
export const FINAL_ANSWER_RECOVERY_STALL_TIMEOUT_MS = 5 * 60 * 1000;
export const FINAL_ANSWER_RECOVERY_MUTATION_BLOCK_REASON = "mutation disabled during final-answer recovery";
export const WATCHDOG_ABORT_GRACE_MS = 15_000;

export type WatchdogTimeoutReason = "trial_timeout" | "stall_timeout";

export class PromptWatchdogError extends Error {
  readonly reason: WatchdogTimeoutReason;
  readonly timeoutMs: number;
  readonly abortSettled: boolean;
  readonly abortError?: string;

  constructor(input: {
    reason: WatchdogTimeoutReason;
    timeoutMs: number;
    abortSettled: boolean;
    abortError?: string | undefined;
  }) {
    const abortStatus = input.abortSettled ? "abort settled" : "abort did not settle";
    super(`${input.reason} after ${input.timeoutMs}ms (${abortStatus})`);
    this.name = "PromptWatchdogError";
    this.reason = input.reason;
    this.timeoutMs = input.timeoutMs;
    this.abortSettled = input.abortSettled;
    if (input.abortError !== undefined) {
      this.abortError = input.abortError;
    }
  }
}

export function isPromptWatchdogError(error: unknown): error is PromptWatchdogError {
  return error instanceof PromptWatchdogError;
}

export type PromptWithWatchdogFn = (
  session: AgentSession,
  prompt: string,
  timeoutMs: number,
  stallTimeoutMs: number,
  audit: AuditLogger,
) => Promise<void>;

export type FinalAnswerRecoveryMutationBlock = {
  finalAnswerRecovery: boolean;
};

export type TrialRunOutcome = {
  trialId: string;
  taskId: string;
  profileId: AgentProfileId;
  harnessMode: HarnessMode;
  elapsedMs: number;
  auditPath: string;
  workspacePath: string;
  sessionId?: string;
  sessionFile?: string;
  answered: boolean;
  validation: AuditValidationResult;
  error?: string;
};

function agentDirFor(profileId: AgentProfileId): string {
  return profileId === OPENCODE_AGENT_ID ? opencodeAgentRoot() : profileRoot(profileId);
}

function sessionsDirFor(profileId: AgentProfileId): string {
  return profileId === OPENCODE_AGENT_ID ? opencodeSessionsDir() : profileSessionsDir(profileId);
}

export async function runTrialSession(options: {
  config: HarnessConfig;
  proxy: BitgnProxyClient;
  trial: TrialInfo;
  profileId: AgentProfileId;
  audit: AuditLogger;
  mode?: HarnessMode | undefined;
  sideEffectRecovery?: boolean | undefined;
}): Promise<TrialRunOutcome> {
  const { config, proxy, trial, profileId, audit } = options;
  const harnessMode = options.mode ?? config.mode;
  const modePolicy = policyForHarnessMode(harnessMode);
  const startedAt = Date.now();
  const workspace = await prepareWorkspace(config.runtimeTemplateDir, config.workspacesRoot, `${trial.task_id}_${profileId}`);
  let session: AgentSession | undefined;
  let sessionId: string | undefined;
  let sessionFile: string | undefined;
  let answered = false;
  let providerError: string | undefined;
  const mutationBlock: FinalAnswerRecoveryMutationBlock = { finalAnswerRecovery: false };
  const pendingAuditEvents: Promise<void>[] = [];

  try {
    const prompt = buildTrialPrompt({
      instruction: trial.instruction,
      benchmarkId: trial.benchmark_id || config.benchmarkId,
      taskId: trial.task_id,
      trialId: trial.trial_id,
      mode: harnessMode,
    });
    const skillRegistry = await loadSkillRegistryForMode(harnessMode);
    const systemPrompt = buildNativeSystemPrompt(skillRegistry.manifest(), harnessMode);

    await audit.event({
      type: "trial_start",
      trial_id: trial.trial_id,
      task_id: trial.task_id,
      profile_id: profileId,
      harness_mode: harnessMode,
      workspace: workspace.path,
    });
    await audit.event({
      type: "harness_mode_attached",
      mode: harnessMode,
      policy: modePolicy,
    });
    if (options.sideEffectRecovery === true) {
      await audit.event({
        type: "side_effect_recovery_start",
        reason: "previous_attempt_changed_workspace_without_answer",
      });
    }
    await audit.saveArtifact(`workspace_snapshot_${trial.task_id}.json`, workspace.snapshot);
    await audit.event({ type: "prompt_assembled", prompt, instruction: trial.instruction, harness_mode: harnessMode });

    const authStorage = createHarnessAuthStorage(profileId, config.provider);
    const modelRegistry = ModelRegistry.create(authStorage);
    const model = getModels(config.provider).find((candidate) => candidate.id === config.model);
    if (!model) {
      throw new Error(`model not found for provider=${config.provider} model=${config.model}`);
    }

    const agentDir = agentDirFor(profileId);
    const sessionsDir = sessionsDirFor(profileId);
    const settingsManager = SettingsManager.create(workspace.path, agentDir);
    const resourceLoader = new DefaultResourceLoader({
      cwd: workspace.path,
      agentDir,
      settingsManager,
      noContextFiles: true,
      noSkills: true,
      agentsFilesOverride: () => ({ agentsFiles: [] }),
      skillsOverride: (base) => ({ skills: [], diagnostics: base.diagnostics }),
      appendSystemPromptOverride: () => [],
      noExtensions: true,
      noPromptTemplates: true,
      noThemes: true,
    });
    await resourceLoader.reload();

    const outcomeGate = new OutcomeGate();
    const mutationPlanGate = new MutationPlanGate();
    const reasoningGuard = new OutcomeReasoningGuard();
    const skillGate = new SkillGate();
    const checklistGate = modePolicy.enableChecklist ? new ChecklistGate() : undefined;
    const codeActGate = modePolicy.enableCodeAct ? new CodeActGate() : undefined;
    if (checklistGate) {
      await audit.event({ type: "checklist_created", checklist: checklistGate.snapshot() });
    }
    const nativeTools = createBitgnTrialTools({
      proxy,
      audit,
      harnessUrl: trial.harness_url,
      outcomeGate,
      mutationPlanGate,
      reasoningGuard,
      skillGate,
      checklistGate,
      codeActGate,
      includeTools: modePolicy.nativeToolPlane === "inspect-command" ? ECOM_CODEACT_TOOL_NAMES : undefined,
      mutationBlockReason: () =>
        mutationBlock.finalAnswerRecovery ? FINAL_ANSWER_RECOVERY_MUTATION_BLOCK_REASON : undefined,
    });
    const checklistTools = checklistGate ? [createChecklistTool(audit, checklistGate)] : [];
    const codeActTools = codeActGate
      ? createCodeActTools({
          proxy,
          audit,
          harnessUrl: trial.harness_url,
          outcomeGate,
          mutationPlanGate,
          reasoningGuard,
          codeActGate,
        })
      : [];
    const customTools = [
      createLoadSkillTool(skillRegistry, audit, skillGate),
      ...nativeTools,
      ...checklistTools,
      ...codeActTools,
      createTodoTool(audit),
    ];
    const toolNames = customTools.map((tool) => tool.name);

    session = (
      await createAgentSession({
        cwd: workspace.path,
        agentDir,
        model,
        thinkingLevel: config.thinkingLevel as never,
        authStorage,
        modelRegistry,
        resourceLoader,
        settingsManager,
        sessionManager: SessionManager.create(workspace.path, sessionsDir),
        customTools,
        tools: toolNames,
        sessionStartEvent: { type: "session_start", reason: "startup" },
      })
    ).session;
    session.state.systemPrompt = systemPrompt;
    sessionId = session.sessionId;
    sessionFile = session.sessionFile;

    await audit.event({
      type: "session_resources",
      agents_files: resourceLoader.getAgentsFiles().agentsFiles.map((file) => ({ path: file.path, bytes: file.content.length })),
      skills: resourceLoader.getSkills().skills.map((skill) => ({ name: skill.name, file_path: skill.filePath })),
    });
    await audit.event({ type: "pi_session_state", session_id: sessionId, session_file: sessionFile });
    await audit.event({ type: "skill_manifest", skills: skillRegistry.manifest(), harness_mode: harnessMode });
    await audit.event({ type: "active_tools", tools: session.getActiveToolNames() });
    await audit.event({ type: "system_prompt_assembled", prompt: session.systemPrompt, harness_mode: harnessMode });
    await audit.saveArtifact(`system_prompt_${trial.task_id}.json`, {
      harness_mode: harnessMode,
      skill_manifest: skillRegistry.manifest(),
      active_tools: session.getActiveToolNames(),
      system_prompt: session.systemPrompt,
    });

    const unsubscribe = session.subscribe((event) => {
      const blocker = reasoningGuard.observeSessionEvent(event);
      if (blocker) {
        pendingAuditEvents.push(audit.event({ type: "outcome_reasoning_blocker", ...blocker }));
      }
      if (event.type === "message_end") {
        providerError = providerErrorFromMessage(event.message) ?? providerError;
      }
      if (event.type === "tool_execution_end" && event.toolName === "answer" && !event.isError) {
        answered = true;
        providerError = undefined;
      }
      pendingAuditEvents.push(auditSessionEvent(audit, event));
    });
    try {
      await runPromptWithFinalAnswerRecovery({
        session,
        initialPrompt: prompt,
        initialTimeoutMs: config.trialTimeoutMs,
        initialStallTimeoutMs: config.stallTimeoutMs,
        audit,
        mutationBlock,
        pendingAuditEvents,
        recoveryPrompt: buildFinalAnswerRecoveryPrompt(harnessMode),
        getAnswered: () => answered,
        setAnswered: (nextAnswered) => {
          answered = nextAnswered;
        },
        getProviderError: () => providerError,
      });
    } finally {
      unsubscribe();
      await settleAuditEvents(pendingAuditEvents);
    }

    const validation = await validateAuditLog(audit.jsonlPath, { harnessMode });
    await audit.event({ type: "audit_validation", validation });
    return {
      trialId: trial.trial_id,
      taskId: trial.task_id,
      profileId,
      harnessMode,
      elapsedMs: Date.now() - startedAt,
      auditPath: audit.jsonlPath,
      workspacePath: workspace.path,
      ...(sessionId ? { sessionId } : {}),
      ...(sessionFile ? { sessionFile } : {}),
      answered,
      validation,
    };
  } catch (error) {
    await audit.event({ type: "trial_error", error: summarizeError(error) });
    answered = answered || (await auditLogHasSuccessfulAnswer(audit.jsonlPath).catch(() => false));
    const validation = await validateAuditLog(audit.jsonlPath, { harnessMode }).catch(() => ({ ok: false, findings: [] }));
    return {
      trialId: trial.trial_id,
      taskId: trial.task_id,
      profileId,
      harnessMode,
      elapsedMs: Date.now() - startedAt,
      auditPath: audit.jsonlPath,
      workspacePath: workspace.path,
      ...(sessionId ? { sessionId } : {}),
      ...(sessionFile ? { sessionFile } : {}),
      answered,
      validation,
      error: summarizeError(error),
    };
  } finally {
    if (session) {
      await audit
        .saveArtifact(`pi_session_state_${trial.task_id}.json`, {
          session_id: session.sessionId,
          session_file: session.sessionFile,
          leaf_id: session.sessionManager.getLeafId(),
          entries: session.sessionManager.getEntries(),
          messages: session.messages,
        })
        .catch((error) => audit.event({ type: "pi_session_state_save_error", error: summarizeError(error) }).catch(() => undefined));
    }
    if (session) {
      session.dispose();
    }
    await audit.saveArtifact(`workspace_after_${trial.task_id}.json`, await snapshotTextFiles(workspace.path).catch(() => ({})));
    await workspace.cleanup();
  }
}

export async function shouldRunFinalAnswerRecovery(input: {
  answered: boolean;
  providerError?: string | undefined;
  hasSideEffect?: boolean | undefined;
  auditPath: string;
}): Promise<boolean> {
  if (input.answered) {
    return false;
  }
  const hasSideEffect = input.hasSideEffect ?? (await auditLogHasSuccessfulSideEffect(input.auditPath));
  if (input.providerError && !hasSideEffect) {
    return false;
  }
  return true;
}

export async function runPromptWithFinalAnswerRecovery(options: {
  session: AgentSession;
  initialPrompt: string;
  initialTimeoutMs: number;
  initialStallTimeoutMs: number;
  audit: AuditLogger;
  mutationBlock?: FinalAnswerRecoveryMutationBlock | undefined;
  pendingAuditEvents: Promise<void>[];
  recoveryPrompt?: string | undefined;
  getAnswered: () => boolean;
  setAnswered: (answered: boolean) => void;
  getProviderError: () => string | undefined;
  promptWithWatchdogFn?: PromptWithWatchdogFn | undefined;
}): Promise<void> {
  const promptRunner = options.promptWithWatchdogFn ?? promptWithWatchdog;
  let initialPromptError: unknown;
  let recoveryPromptError: unknown;

  try {
    await promptRunner(
      options.session,
      options.initialPrompt,
      options.initialTimeoutMs,
      options.initialStallTimeoutMs,
      options.audit,
    );
  } catch (error) {
    initialPromptError = error;
  }

  await refreshAnsweredFromAudit(options);
  const providerError = options.getProviderError();
  const hasSideEffect = await auditLogHasSuccessfulSideEffect(options.audit.jsonlPath);
  if (providerError && !options.getAnswered() && !hasSideEffect) {
    throw new Error(providerError);
  }

  const canRecoverAfterInitialError =
    initialPromptError === undefined ||
    (isPromptWatchdogError(initialPromptError) && initialPromptError.abortSettled);
  const shouldRecover =
    canRecoverAfterInitialError &&
    (await shouldRunFinalAnswerRecovery({
      answered: options.getAnswered(),
      providerError,
      hasSideEffect,
      auditPath: options.audit.jsonlPath,
    }));

  if (shouldRecover) {
    await options.audit.event({
      type: "final_answer_recovery_start",
      reason: initialPromptError ? "missing_answer_after_watchdog" : "missing_answer",
      timeout_ms: FINAL_ANSWER_RECOVERY_TIMEOUT_MS,
      stall_timeout_ms: FINAL_ANSWER_RECOVERY_STALL_TIMEOUT_MS,
    });
    if (options.mutationBlock) {
      options.mutationBlock.finalAnswerRecovery = true;
    }
    try {
      await promptRunner(
        options.session,
        options.recoveryPrompt ?? buildFinalAnswerRecoveryPrompt(),
        FINAL_ANSWER_RECOVERY_TIMEOUT_MS,
        FINAL_ANSWER_RECOVERY_STALL_TIMEOUT_MS,
        options.audit,
      );
    } catch (error) {
      recoveryPromptError = error;
    } finally {
      try {
        await refreshAnsweredFromAudit(options);
      } finally {
        await settleAuditEvents(options.pendingAuditEvents);
        await options.audit.event({
          type: "final_answer_recovery_end",
          answered: options.getAnswered(),
        });
        if (options.mutationBlock) {
          options.mutationBlock.finalAnswerRecovery = false;
        }
      }
    }
  }

  const finalProviderError = options.getProviderError();
  if (finalProviderError && !options.getAnswered()) {
    throw new Error(finalProviderError);
  }
  if (!options.getAnswered()) {
    const error = recoveryPromptError ?? initialPromptError;
    if (error) {
      throw error instanceof Error ? error : new Error(String(error));
    }
  }
}

async function refreshAnsweredFromAudit(options: {
  audit: AuditLogger;
  pendingAuditEvents: Promise<void>[];
  getAnswered: () => boolean;
  setAnswered: (answered: boolean) => void;
}): Promise<void> {
  await settleAuditEvents(options.pendingAuditEvents);
  if (options.getAnswered()) {
    return;
  }
  if (await auditLogHasSuccessfulAnswer(options.audit.jsonlPath)) {
    options.setAnswered(true);
  }
}

async function settleAuditEvents(events: Promise<void>[]): Promise<void> {
  const results = await Promise.allSettled(events);
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (rejected) {
    throw rejected.reason instanceof Error ? rejected.reason : new Error(String(rejected.reason));
  }
}

export async function promptWithWatchdog(
  session: AgentSession,
  prompt: string,
  timeoutMs: number,
  stallTimeoutMs: number,
  audit: AuditLogger,
  abortGraceMs = WATCHDOG_ABORT_GRACE_MS,
): Promise<void> {
  let lastEventAt = Date.now();
  const unsubscribe = session.subscribe(() => {
    lastEventAt = Date.now();
  });
  let interval: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      session.prompt(prompt, { expandPromptTemplates: false, source: "extension" }).then(() => ({ kind: "prompt_done" as const })),
      new Promise<{ kind: "watchdog_fired"; reason: WatchdogTimeoutReason; timeoutMs: number }>((resolve) => {
        const startedAt = Date.now();
        const triggerWatchdog = (reason: WatchdogTimeoutReason, elapsedMs: number) => {
          if (interval === undefined) {
            return;
          }
          clearInterval(interval);
          interval = undefined;
          resolve({ kind: "watchdog_fired", reason, timeoutMs: elapsedMs });
        };
        interval = setInterval(() => {
          const now = Date.now();
          if (now - startedAt > timeoutMs) {
            triggerWatchdog("trial_timeout", timeoutMs);
            return;
          }
          if (now - lastEventAt > stallTimeoutMs) {
            triggerWatchdog("stall_timeout", stallTimeoutMs);
          }
        }, 1000);
      }),
    ]);
    if (result.kind === "watchdog_fired") {
      throw await abortWithGrace(session, audit, result.reason, result.timeoutMs, abortGraceMs);
    }
  } finally {
    unsubscribe();
    if (interval) {
      clearInterval(interval);
    }
  }
}

async function abortWithGrace(
  session: AgentSession,
  audit: AuditLogger,
  reason: WatchdogTimeoutReason,
  timeoutMs: number,
  abortGraceMs: number,
): Promise<PromptWatchdogError> {
  await audit.event({ type: "watchdog_timeout", reason, timeout_ms: timeoutMs });
  let abortError: string | undefined;
  const abortPromise = session.abort().catch((error) => {
    abortError = summarizeError(error);
  });
  const abortSettled = await waitForAbortWithGrace(abortPromise, abortGraceMs);
  if (!abortSettled) {
    abortPromise.catch(() => undefined);
  }
  await audit.event({
    type: "watchdog_abort",
    reason,
    settled: abortSettled,
    grace_ms: abortGraceMs,
    ...(abortError !== undefined ? { error: abortError } : {}),
  });
  return new PromptWatchdogError({
    reason,
    timeoutMs,
    abortSettled,
    abortError,
  });
}

async function waitForAbortWithGrace(abortPromise: Promise<void>, abortGraceMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), abortGraceMs);
    abortPromise.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function auditSessionEvent(audit: AuditLogger, event: AgentSessionEvent): Promise<void> {
  switch (event.type) {
    case "agent_start":
    case "agent_end":
    case "turn_start":
    case "turn_end":
    case "message_start":
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end":
    case "auto_retry_start":
    case "auto_retry_end":
      await audit.event({ type: event.type, ...eventSummary(event) });
      break;
    case "message_update":
      await audit.event({
        type: "message_update",
        message: messageProgressSummary(event.message),
        assistantMessageEvent: compactAssistantMessageEvent(event.assistantMessageEvent),
      });
      break;
    case "message_end":
      await audit.event({ type: "message_end", ...messageSummary(event.message), event: toJsonValue(event) });
      break;
    default:
      await audit.event({ type: event.type, event: toJsonValue(event) });
      break;
  }
}

function eventSummary(event: AgentSessionEvent): Record<string, unknown> {
  if (event.type === "tool_execution_start") {
    return { toolName: event.toolName, toolCallId: event.toolCallId, args: toJsonValue(event.args), event: toJsonValue(event) };
  }
  if (event.type === "tool_execution_update") {
    return {
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      args: toJsonValue(event.args),
      partialResult: toJsonValue(event.partialResult),
      event: toJsonValue(event),
    };
  }
  if (event.type === "tool_execution_end") {
    return {
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      result: toJsonValue(event.result),
      isError: event.isError,
      event: toJsonValue(event),
    };
  }
  if (event.type === "turn_start") {
    return { turnIndex: "turnIndex" in event ? event.turnIndex : undefined, event: toJsonValue(event) };
  }
  if (event.type === "turn_end") {
    return {
      turnIndex: "turnIndex" in event ? event.turnIndex : undefined,
      message: messageSummary(event.message),
      toolResultsCount: event.toolResults.length,
      toolResults: toJsonValue(event.toolResults),
      event: toJsonValue(event),
    };
  }
  if (event.type === "message_start") {
    return {
      message: messageSummary(event.message),
      event: toJsonValue(event),
    };
  }
  if (event.type === "agent_end") {
    return { messages: toJsonValue(event.messages), event: toJsonValue(event) };
  }
  return { event: toJsonValue(event) };
}

function messageSummary(message: unknown): Record<string, unknown> {
  const record = asRecord(message);
  return {
    role: typeof record.role === "string" ? record.role : undefined,
    stopReason: typeof record.stopReason === "string" ? record.stopReason : undefined,
    errorMessage: typeof record.errorMessage === "string" ? record.errorMessage : undefined,
    content_text: extractText(record.content),
    raw_message: toJsonValue(message),
    diagnostics: summarizeDiagnostics(record.diagnostics),
  };
}

function messageProgressSummary(message: unknown): Record<string, unknown> {
  const record = asRecord(message);
  return {
    role: typeof record.role === "string" ? record.role : undefined,
    stopReason: typeof record.stopReason === "string" ? record.stopReason : undefined,
    errorMessage: typeof record.errorMessage === "string" ? record.errorMessage : undefined,
    content_text_length: extractText(record.content).length,
    diagnostics: summarizeDiagnostics(record.diagnostics),
  };
}

function compactAssistantMessageEvent(value: unknown): Record<string, unknown> {
  const record = asRecord(value);
  const partial = asRecord(record.partial);
  return {
    type: record.type,
    contentIndex: record.contentIndex,
    delta: typeof record.delta === "string" ? record.delta : undefined,
    toolCallId: record.toolCallId,
    toolName: record.toolName,
    args: toJsonValue(record.args),
    partial: Object.keys(partial).length > 0 ? messageProgressSummary(partial) : undefined,
  };
}

export function providerErrorFromMessage(message: unknown): string | undefined {
  const record = asRecord(message);
  if (record.role !== "assistant") {
    return undefined;
  }
  const stopReason = typeof record.stopReason === "string" ? record.stopReason : undefined;
  if (stopReason === "aborted") {
    return undefined;
  }
  const errorMessage = typeof record.errorMessage === "string" ? record.errorMessage : undefined;
  if (stopReason !== "error" && !errorMessage) {
    return undefined;
  }
  const diagnosticMessage = summarizeDiagnostics(record.diagnostics)
    .map((diagnostic) => diagnostic.error_message)
    .find((message): message is string => typeof message === "string" && message.length > 0);
  return errorMessage || diagnosticMessage || `assistant provider stopReason=${stopReason ?? "error"}`;
}

function summarizeDiagnostics(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => {
    const diagnostic = asRecord(item);
    const error = asRecord(diagnostic.error);
    const details = asRecord(diagnostic.details);
    return {
      type: diagnostic.type,
      error_message: typeof error.message === "string" ? error.message : undefined,
      phase: typeof details.phase === "string" ? details.phase : undefined,
      fallbackTransport: typeof details.fallbackTransport === "string" ? details.fallbackTransport : undefined,
    };
  });
}

function extractText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (!Array.isArray(value)) {
    return "";
  }
  return value
    .map((item) => {
      const record = asRecord(item);
      return typeof record.text === "string" ? record.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function toJsonValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (!value || typeof value !== "object") {
    return value;
  }
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item, seen));
  }
  const record: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "function") {
      record[key] = toJsonValue(item, seen);
    }
  }
  return record;
}
