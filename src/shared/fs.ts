import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

export async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await ensureDir(dirname(path));
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function readUtf8(path: string): Promise<string> {
  return readFile(path, "utf8");
}

export async function copyDirectory(source: string, target: string): Promise<void> {
  await ensureDir(target);
  await cp(source, target, {
    recursive: true,
    force: true,
    filter: (path) => !path.endsWith(".DS_Store"),
  });
}

export async function snapshotTextFiles(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  await walk(root, async (path) => {
    const rel = relative(root, path);
    if (rel.includes(".git/") || rel.endsWith("auth.json") || rel.endsWith("auth.json.lock")) {
      files[rel] = "<redacted>";
      return;
    }
    try {
      files[rel] = await readUtf8(path);
    } catch {
      const info = await stat(path);
      files[rel] = `<binary ${info.size} bytes>`;
    }
  });
  return files;
}

async function walk(root: string, onFile: (path: string) => Promise<void>): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") {
      continue;
    }
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      await walk(path, onFile);
    } else if (entry.isFile()) {
      await onFile(path);
    }
  }
}
