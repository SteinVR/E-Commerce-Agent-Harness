import { type AuditValidationResult } from "./audit_validator.js";

export type TrialClosureCandidate = {
  answered: boolean;
  validation: AuditValidationResult;
  error?: string | undefined;
};

export function trialClosureBlocker(outcome: TrialClosureCandidate): string | undefined {
  if (outcome.error) {
    return "attempt_error";
  }
  if (!outcome.answered || outcome.validation.findings.some((finding) => finding.code === "missing_answer")) {
    return "missing_answer";
  }
  if (!outcome.validation.ok) {
    const codes = outcome.validation.findings.map((finding) => finding.code).join("|") || "unknown";
    return `audit_failed:${codes}`;
  }
  return undefined;
}

export function isTrialClosureSafe(outcome: TrialClosureCandidate): boolean {
  return trialClosureBlocker(outcome) === undefined;
}
