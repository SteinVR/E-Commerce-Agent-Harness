# todo/

## Script Graph
```text
tools.ts
```

## Scripts
- `tools.ts` -- in-memory soft-plan custom tool scoped to one Pi trial session.

## Contract

`todo` accepts a full plan update shaped like Codex `update_plan`:

```text
todo(
  explanation="Optional brief reason for the plan update.",
  plan=[
    { step: "Inspect workspace", status: "completed" },
    { step: "Record mutation permission decision", status: "in_progress" },
    { step: "Verify and answer", status: "pending" }
  ]
)
```

- The canonical API only accepts `explanation` and `plan`.
- Old `action` / `id` / `items` / `updates` / `done` / `complete` forms are rejected.
- `plan` items must use only `pending`, `in_progress`, or `completed`.
- At most one item may be `in_progress`.
- Successful updates emit `todo_snapshot` audit events with normalized plan state.
- This is soft planning only. It does not mutate task files, unlock task mutations, or serve as checklist completion.
