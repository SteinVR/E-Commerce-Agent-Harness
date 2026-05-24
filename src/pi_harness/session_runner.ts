import { getModels } from "@earendil-works/pi-ai";
import {
  AuthStorage,
  createAgentSession,
  DefaultResourceLoader,
  ModelRegistry,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
} from "@earendil-works/pi-coding-agent";

import { createBitgnTrialTools } from "../pi_extensions/bitgn_trial_tools/tools.js";
import { createChecklistTool } from "../pi_extensions/checklist/tools.js";
import { createLoadSkillTool } from "../pi_extensions/harness_skills/tools.js";
import { createTodoTool } from "../pi_extensions/todo/tools.js";
import { snapshotTextFiles } from "../shared/fs.js";
import { summarizeError } from "../shared/logging.js";
import { type AuditLogger } from "./audit_log.js";
import { ChecklistGate } from "./checklist_gate.js";
import { auditLogHasSuccessfulAnswer, validateAuditLog, type AuditValidationResult } from "./audit_validator.js";
import { type BitgnProxyClient, type TrialInfo } from "./bitgn_proxy_client.js";
import { type HarnessConfig } from "./config.js";
import { OutcomeGate } from "./outcome_gate.js";
import { buildNativeSystemPrompt, buildTrialPrompt } from "./prompt_builder.js";
import { type ProfileId, profileAuthPath, profileRoot, profileSessionsDir } from "./profile_config.js";
import { prepareWorkspace } from "./runtime_workspace.js";
import { loadDefaultSkillRegistry } from "./skill_registry.js";

export type TrialRunOutcome = {
  trialId: string;
  taskId: string;
  profileId: ProfileId;
  elapsedMs: number;
  auditPath: string;
  workspacePath: string;
  sessionId?: string;
  sessionFile?: string;
  answered: boolean;
  validation: AuditValidationResult;
  error?: string;
};

export async function runTrialSession(options: {
  config: HarnessConfig;
  proxy: BitgnProxyClient;
  trial: TrialInfo;
  profileId: ProfileId;
  audit: AuditLogger;
}): Promise<TrialRunOutcome> {
  const { config, proxy, trial, profileId, audit } = options;
  const startedAt = Date.now();
  const workspace = await prepareWorkspace(config.runtimeTemplateDir, config.workspacesRoot, `${trial.task_id}_${profileId}`);
  let session: AgentSession | undefined;
  let sessionId: string | undefined;
  let sessionFile: string | undefined;
  let answered = false;
  let providerError: string | undefined;
  const pendingAuditEvents: Promise<void>[] = [];

  try {
    const prompt = buildTrialPrompt({
      instruction: trial.instruction,
      benchmarkId: trial.benchmark_id || config.benchmarkId,
      taskId: trial.task_id,
      trialId: trial.trial_id,
    });
    const skillRegistry = await loadDefaultSkillRegistry();
    const systemPrompt = buildNativeSystemPrompt(skillRegistry.manifest());

    await audit.event({
      type: "trial_start",
      trial_id: trial.trial_id,
      task_id: trial.task_id,
      profile_id: profileId,
      workspace: workspace.path,
    });
    await audit.saveArtifact(`workspace_snapshot_${trial.task_id}.json`, workspace.snapshot);
    await audit.event({ type: "prompt_assembled", prompt, instruction: trial.instruction });

    const authStorage = AuthStorage.create(profileAuthPath(profileId));
    const modelRegistry = ModelRegistry.create(authStorage);
    const model = getModels(config.provider).find((candidate) => candidate.id === config.model);
    if (!model) {
      throw new Error(`model not found for provider=${config.provider} model=${config.model}`);
    }

    const settingsManager = SettingsManager.create(workspace.path, profileRoot(profileId));
    const resourceLoader = new DefaultResourceLoader({
      cwd: workspace.path,
      agentDir: profileRoot(profileId),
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
    const checklistGate = new ChecklistGate(audit);
    await checklistGate.seed();
    const customTools = [
      createLoadSkillTool(skillRegistry, audit),
      ...createBitgnTrialTools({
        proxy,
        audit,
        harnessUrl: trial.harness_url,
        outcomeGate,
        checklistGate,
      }),
      createChecklistTool(audit, checklistGate),
      createTodoTool(audit),
    ];
    const toolNames = customTools.map((tool) => tool.name);

    session = (
      await createAgentSession({
        cwd: workspace.path,
        agentDir: profileRoot(profileId),
        model,
        thinkingLevel: config.thinkingLevel as never,
        authStorage,
        modelRegistry,
        resourceLoader,
        settingsManager,
        sessionManager: SessionManager.create(workspace.path, profileSessionsDir(profileId)),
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
    await audit.event({ type: "skill_manifest", skills: skillRegistry.manifest() });
    await audit.event({ type: "active_tools", tools: session.getActiveToolNames() });
    await audit.event({ type: "system_prompt_assembled", prompt: session.systemPrompt });
    await audit.saveArtifact(`system_prompt_${trial.task_id}.json`, { system_prompt: session.systemPrompt });

    const unsubscribe = session.subscribe((event) => {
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
      await promptWithWatchdog(session, prompt, config.trialTimeoutMs, config.stallTimeoutMs, audit);
      await settleAuditEvents(pendingAuditEvents);
      answered = answered || (await auditLogHasSuccessfulAnswer(audit.jsonlPath));
      if (providerError && !answered) {
        throw new Error(providerError);
      }
    } finally {
      unsubscribe();
      await settleAuditEvents(pendingAuditEvents);
    }

    const validation = await validateAuditLog(audit.jsonlPath, { includeSkillAudit: true });
    await audit.event({ type: "audit_validation", validation });
    return {
      trialId: trial.trial_id,
      taskId: trial.task_id,
      profileId,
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
    const validation = await validateAuditLog(audit.jsonlPath, { includeSkillAudit: true }).catch(() => ({ ok: false, findings: [] }));
    return {
      trialId: trial.trial_id,
      taskId: trial.task_id,
      profileId,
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

async function settleAuditEvents(events: Promise<void>[]): Promise<void> {
  const results = await Promise.allSettled(events);
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (rejected) {
    throw rejected.reason instanceof Error ? rejected.reason : new Error(String(rejected.reason));
  }
}

async function promptWithWatchdog(
  session: AgentSession,
  prompt: string,
  timeoutMs: number,
  stallTimeoutMs: number,
  audit: AuditLogger,
): Promise<void> {
  let lastEventAt = Date.now();
  const unsubscribe = session.subscribe(() => {
    lastEventAt = Date.now();
  });
  let interval: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      session.prompt(prompt, { expandPromptTemplates: false, source: "extension" }),
      new Promise<never>((_resolve, reject) => {
        const startedAt = Date.now();
        interval = setInterval(() => {
          const now = Date.now();
          if (now - startedAt > timeoutMs) {
            void audit.event({ type: "watchdog_timeout", reason: "trial_timeout", timeout_ms: timeoutMs });
            void session.abort();
            reject(new Error(`trial timeout after ${timeoutMs}ms`));
          }
          if (now - lastEventAt > stallTimeoutMs) {
            void audit.event({ type: "watchdog_timeout", reason: "stall_timeout", timeout_ms: stallTimeoutMs });
            void session.abort();
            reject(new Error(`stall timeout after ${stallTimeoutMs}ms`));
          }
        }, 1000);
      }),
    ]);
  } finally {
    unsubscribe();
    if (interval) {
      clearInterval(interval);
    }
  }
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

function providerErrorFromMessage(message: unknown): string | undefined {
  const record = asRecord(message);
  if (record.role !== "assistant") {
    return undefined;
  }
  const stopReason = typeof record.stopReason === "string" ? record.stopReason : undefined;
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
