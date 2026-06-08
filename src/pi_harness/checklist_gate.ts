export type ChecklistItem = {
  id: string;
  label: string;
  description: string;
  required: boolean;
  completed: boolean;
  note?: string | undefined;
  evidence_refs?: string[] | undefined;
};

export type ChecklistCompletion = {
  accepted: boolean;
  id: string;
  reason: string;
  next_required_id?: string | undefined;
  item?: ChecklistItem | undefined;
};

export type ChecklistFinalValidation = {
  allowed: boolean;
  reason: string;
  incomplete_required: string[];
  checklist: ChecklistSnapshot;
};

export type ChecklistSnapshot = {
  total: number;
  completed: number;
  next_required_id?: string | undefined;
  items: ChecklistItem[];
};

const DEFAULT_CHECKLIST: Omit<ChecklistItem, "completed">[] = [
  {
    id: "strict-checklist-skill",
    label: "Strict Checklist Skill",
    description: "strict-checklist loaded before advancing strict checkpoints.",
    required: true,
  },
  {
    id: "startup-context",
    label: "Startup Context",
    description: "Canonical task context requested or context failure recorded.",
    required: true,
  },
  {
    id: "startup-tree",
    label: "Startup Tree",
    description: "Root task structure inspected.",
    required: true,
  },
  {
    id: "workspace-rules",
    label: "Workspace Rules",
    description: "AGENTS/workspace rules and linked docs read.",
    required: true,
  },
  {
    id: "soft-plan",
    label: "Soft Plan",
    description: "Concrete todo plan exists.",
    required: true,
  },
  {
    id: "outcome-checklist-skill",
    label: "Outcome Skill",
    description: "outcome-decision-checklist loaded before outcome.",
    required: true,
  },
  {
    id: "outcome-decision",
    label: "Outcome Decision",
    description: "Intended answer outcome recorded.",
    required: true,
  },
  {
    id: "mutation-gates-or-readonly",
    label: "Mutation Gates Or Readonly",
    description: "Mutations are mutation_plan-gated, or task is read-only/non-OK.",
    required: true,
  },
  {
    id: "self-review",
    label: "Self Review",
    description: "self-review-gate loaded and six review checks completed.",
    required: true,
  },
  {
    id: "pre-answer-validation",
    label: "Pre Answer Validation",
    description: "Refs, outcome, side effects, and exact message checked before answer.",
    required: true,
  },
];

export class ChecklistGate {
  private readonly items: ChecklistItem[];

  constructor(items: Omit<ChecklistItem, "completed">[] = DEFAULT_CHECKLIST) {
    this.items = items.map((item) => ({ ...item, completed: false }));
  }

  complete(input: { id: string; note: string; evidence_refs?: string[] | undefined }): ChecklistCompletion {
    const item = this.items.find((candidate) => candidate.id === input.id);
    const next = this.nextRequired();
    if (!item) {
      return { accepted: false, id: input.id, reason: `unknown checklist item: ${input.id}`, next_required_id: next?.id };
    }
    if (item.completed) {
      return { accepted: false, id: input.id, reason: `checklist item already completed: ${input.id}`, next_required_id: next?.id };
    }
    if (next && next.id !== input.id) {
      return {
        accepted: false,
        id: input.id,
        reason: `checklist item ${input.id} is out of order; next required item is ${next.id}`,
        next_required_id: next.id,
      };
    }
    const note = input.note.trim();
    if (note.length === 0) {
      return { accepted: false, id: input.id, reason: "checklist completion requires a non-empty note", next_required_id: next?.id };
    }
    const evidenceRefs = normalizeRefs(input.evidence_refs);
    item.completed = true;
    item.note = note;
    if (evidenceRefs.length > 0) {
      item.evidence_refs = evidenceRefs;
    }
    return {
      accepted: true,
      id: item.id,
      reason: "checklist item completed",
      next_required_id: this.nextRequired()?.id,
      item: { ...item, evidence_refs: item.evidence_refs ? [...item.evidence_refs] : undefined },
    };
  }

  finalAnswerValidation(): ChecklistFinalValidation {
    const incomplete = this.items.filter((item) => item.required && !item.completed).map((item) => item.id);
    if (incomplete.length > 0) {
      return {
        allowed: false,
        reason: `strict checklist incomplete: ${incomplete.join(", ")}`,
        incomplete_required: incomplete,
        checklist: this.snapshot(),
      };
    }
    return {
      allowed: true,
      reason: "strict checklist complete",
      incomplete_required: [],
      checklist: this.snapshot(),
    };
  }

  snapshot(): ChecklistSnapshot {
    const next = this.nextRequired();
    return {
      total: this.items.length,
      completed: this.items.filter((item) => item.completed).length,
      next_required_id: next?.id,
      items: this.items.map((item) => ({
        ...item,
        evidence_refs: item.evidence_refs ? [...item.evidence_refs] : undefined,
      })),
    };
  }

  private nextRequired(): ChecklistItem | undefined {
    return this.items.find((item) => item.required && !item.completed);
  }
}

function normalizeRefs(value: string[] | undefined): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((ref) => ref.trim()).filter(Boolean);
}
