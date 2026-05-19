import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { copyDirectory, ensureDir, snapshotTextFiles } from "../shared/fs.js";

export type PreparedWorkspace = {
  path: string;
  snapshot: Record<string, string>;
  cleanup(): Promise<void>;
};

export async function prepareWorkspace(templateDir: string, workspacesRoot: string, label: string): Promise<PreparedWorkspace> {
  await ensureDir(workspacesRoot);
  const path = await mkdtemp(join(workspacesRoot, `${label.replace(/[^a-zA-Z0-9_.-]/g, "_")}_`));
  await copyDirectory(templateDir, path);
  const snapshot = await snapshotTextFiles(path);
  return {
    path,
    snapshot,
    async cleanup() {
      await rm(path, { recursive: true, force: true });
    },
  };
}
