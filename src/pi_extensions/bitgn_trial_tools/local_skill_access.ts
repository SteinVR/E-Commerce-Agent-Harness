import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

export type LocalSkillAccess = {
  workspaceRoot: string;
  skillRoots: string[];
};

export type LocalSkillFile = {
  path: string;
  content: string;
};

export async function tryReadLocalSkillFile(rawPath: string, access: LocalSkillAccess): Promise<LocalSkillFile | undefined> {
  const path = resolveLocalCandidate(rawPath, access.workspaceRoot);
  if (!access.skillRoots.some((root) => isPathWithin(path, root))) {
    return undefined;
  }
  return {
    path,
    content: await readFile(path, "utf8"),
  };
}

function resolveLocalCandidate(rawPath: string, workspaceRoot: string): string {
  return isAbsolute(rawPath) ? resolve(rawPath) : resolve(workspaceRoot, rawPath);
}

export function isPathWithin(path: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(path));
  return rel === "" || (rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel));
}
