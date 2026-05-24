import { access } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";

import { type ProfileId, profileAuthPath } from "./profile_config.js";

export type FailureClass = "auth" | "quota" | "stall" | "runtime" | "task" | "unknown";

const FAILURE_PATTERNS: Array<[FailureClass, RegExp]> = [
  ["quota", /rate.?limit|429|too many requests|quota|usage.?limit/i],
  ["auth", /unauthorized|authentication|invalid.*token|invalid.*credential|401|expired|revoked/i],
  ["stall", /timeout|timed out|watchdog|stall/i],
  ["runtime", /proxy|connect|network|server|service unavailable|bad gateway|gateway timeout|internal error|5\d\d|ECONN|ENOTFOUND|ETIMEDOUT/i],
];

export class ProfileRoundRobin {
  private index = 0;
  private exhausted = new Set<ProfileId>();

  constructor(private readonly profiles: ProfileId[]) {
    if (profiles.length === 0) {
      throw new Error("at least one profile is required");
    }
  }

  get all(): ProfileId[] {
    return [...this.profiles];
  }

  get isExhausted(): boolean {
    return this.exhausted.size >= this.profiles.length;
  }

  next(): ProfileId {
    for (let offset = 0; offset < this.profiles.length; offset += 1) {
      const candidate = this.profiles[(this.index + offset) % this.profiles.length];
      if (candidate && !this.exhausted.has(candidate)) {
        this.index = (this.index + offset + 1) % this.profiles.length;
        return candidate;
      }
    }
    throw new Error("all profiles exhausted");
  }

  markExhausted(profile: ProfileId): void {
    this.exhausted.add(profile);
  }
}

export function classifyFailure(error: unknown): FailureClass {
  const text = error instanceof Error ? error.message : String(error);
  for (const [kind, pattern] of FAILURE_PATTERNS) {
    if (pattern.test(text)) {
      return kind;
    }
  }
  return "unknown";
}

export function isRedispatchableFailure(kind: FailureClass): boolean {
  return kind === "auth" || kind === "quota" || kind === "stall" || kind === "runtime";
}

export function isProfileFailoverFailure(kind: FailureClass): boolean {
  return kind === "auth" || kind === "quota" || kind === "stall" || kind === "runtime";
}

export async function profileHasAuth(profileId: ProfileId): Promise<boolean> {
  try {
    await access(profileAuthPath(profileId), fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export function distributeRoundRobin<T>(items: T[], groupCount: number): T[][] {
  if (groupCount <= 0) {
    throw new Error("groupCount must be positive");
  }
  const groups: T[][] = Array.from({ length: groupCount }, () => []);
  items.forEach((item, index) => {
    groups[index % groupCount]?.push(item);
  });
  return groups;
}
