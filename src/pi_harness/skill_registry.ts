import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { DEFAULT_HARNESS_MODE, policyForHarnessMode, type HarnessMode } from "./harness_mode.js";
import { projectRoot } from "./profile_config.js";

export type HarnessSkillManifestEntry = {
  name: string;
  description: string;
  use_conditions: string;
  version: string;
  source: string;
};

export type HarnessSkill = HarnessSkillManifestEntry & {
  filePath: string;
  baseDir: string;
  body: string;
};

type SkillFrontmatter = {
  name?: string;
  description?: string;
  "use-conditions"?: string;
  version?: string;
  source?: string;
};

export class SkillRegistry {
  private readonly skillsByName: Map<string, HarnessSkill>;

  constructor(skills: HarnessSkill[]) {
    this.skillsByName = new Map(skills.map((skill) => [skill.name, skill]));
    if (this.skillsByName.size !== skills.length) {
      throw new Error("duplicate harness skill name");
    }
  }

  manifest(): HarnessSkillManifestEntry[] {
    return [...this.skillsByName.values()].map((skill) => ({
      name: skill.name,
      description: skill.description,
      use_conditions: skill.use_conditions,
      version: skill.version,
      source: skill.source,
    }));
  }

  items(): HarnessSkill[] {
    return [...this.skillsByName.values()];
  }

  get(name: string): HarnessSkill | undefined {
    return this.skillsByName.get(name);
  }

  load(name: string): HarnessSkill {
    const skill = this.get(name);
    if (!skill) {
      throw new Error(`unknown skill: ${name}`);
    }
    return skill;
  }
}

export async function loadDefaultSkillRegistry(mode: HarnessMode = DEFAULT_HARNESS_MODE): Promise<SkillRegistry> {
  return loadSkillRegistryForMode(mode);
}

export async function loadSkillRegistryForMode(mode: HarnessMode): Promise<SkillRegistry> {
  const policy = policyForHarnessMode(mode);
  const base = join(projectRoot(), "src", "pi_harness", "skills", policy.sourceBundle);
  const registry = await loadSkillRegistry(base, policy.skillNames);
  if (mode !== "codeact-preview") {
    return registry;
  }

  const sharedCodeActRegistry = await loadSkillRegistry(join(projectRoot(), "src", "pi_harness", "skills"), ["codeact-task-solver"]);
  return new SkillRegistry([...sharedCodeActRegistry.items(), ...registry.items()]);
}

export async function loadSkillRegistry(root: string, allowedNames?: readonly string[] | undefined): Promise<SkillRegistry> {
  const entries = await readdir(root, { withFileTypes: true });
  const skills: HarnessSkill[] = [];
  const allowed = allowedNames ? new Set(allowedNames) : undefined;
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (allowed && !allowed.has(entry.name)) {
      continue;
    }
    const skill = await loadSkillFile(join(root, entry.name, "SKILL.md"));
    if (!allowed || allowed.has(skill.name)) {
      skills.push(skill);
    }
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  if (allowed) {
    const loaded = new Set(skills.map((skill) => skill.name));
    const missing = [...allowed].filter((name) => !loaded.has(name));
    if (missing.length > 0) {
      throw new Error(`missing harness skill(s) for mode: ${missing.join(", ")}`);
    }
  }
  return new SkillRegistry(skills);
}

async function loadSkillFile(filePath: string): Promise<HarnessSkill> {
  const content = await readFile(filePath, "utf8");
  const { frontmatter, body } = parseSkillFile(content);
  const fallbackName = basename(dirname(filePath));
  const name = frontmatter.name ?? fallbackName;
  const description = frontmatter.description;
  if (!description) {
    throw new Error(`skill ${filePath} is missing description`);
  }
  return {
    name,
    description,
    use_conditions: frontmatter["use-conditions"] ?? description,
    version: frontmatter.version ?? "1",
    source: frontmatter.source ?? "harness",
    filePath,
    baseDir: dirname(filePath),
    body,
  };
}

function parseSkillFile(content: string): { frontmatter: SkillFrontmatter; body: string } {
  if (!content.startsWith("---\n")) {
    throw new Error("skill file is missing frontmatter");
  }
  const end = content.indexOf("\n---\n", 4);
  if (end < 0) {
    throw new Error("skill file frontmatter is not closed");
  }
  const frontmatterText = content.slice(4, end);
  const body = content.slice(end + "\n---\n".length).trim();
  const frontmatter: SkillFrontmatter = {};
  for (const line of frontmatterText.split("\n")) {
    const separator = line.indexOf(":");
    if (separator < 0) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    const value = unquoteYamlScalar(line.slice(separator + 1).trim());
    if (key) {
      frontmatter[key as keyof SkillFrontmatter] = value;
    }
  }
  return { frontmatter, body };
}

function unquoteYamlScalar(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}
