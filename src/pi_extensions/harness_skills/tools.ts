import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { type AuditLogger } from "../../pi_harness/audit_log.js";
import { type SkillGate } from "../../pi_harness/skill_gate.js";
import { type HarnessSkill, type SkillRegistry } from "../../pi_harness/skill_registry.js";

type SkillToolDetails = Record<string, unknown>;

export function createLoadSkillTool(registry: SkillRegistry, audit: AuditLogger, skillGate?: SkillGate): ToolDefinition {
  return defineTool({
    name: "load_skill",
    label: "Load Skill",
    description: "Load full skill instructions by skill name. Use this when a listed skill matches the current workflow step.",
    promptSnippet: "load_skill: load full skill instructions by name.",
    promptGuidelines: ["Use load_skill for matching available skills before following their full instructions."],
    parameters: Type.Object({
      name: Type.String(),
    }),
    async execute(_toolCallId, params) {
      const startedAt = Date.now();
      await audit.event({ type: "tool_call", tool: "load_skill", params });
      try {
        const skill = registry.load(params.name);
        const gateLoad = skillGate?.recordSkillLoad(skill.name);
        await audit.event({
          type: "skill_load",
          name: skill.name,
          source: skill.source,
          version: skill.version,
          ...(gateLoad ? { skill_gate_seq: gateLoad.seq, skill_gate: skillGate?.snapshot() } : {}),
        });
        const result = skillResult(skill);
        await audit.event({
          type: "tool_result",
          tool: "load_skill",
          duration_ms: Date.now() - startedAt,
          details: result.details,
          is_error: false,
        });
        return result;
      } catch (error) {
        await audit.event({
          type: "tool_result",
          tool: "load_skill",
          duration_ms: Date.now() - startedAt,
          is_error: true,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
  });
}

function skillResult(skill: HarnessSkill): AgentToolResult<SkillToolDetails> {
  return {
    content: [
      {
        type: "text",
        text: `<skill name="${escapeXml(skill.name)}" version="${escapeXml(skill.version)}">\nReferences are relative to this skill body.\n\n${skill.body}\n</skill>`,
      },
    ],
    details: {
      name: skill.name,
      source: skill.source,
      version: skill.version,
      bytes: skill.body.length,
    },
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
