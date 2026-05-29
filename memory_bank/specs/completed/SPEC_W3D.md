# SPEC W3D: Session Parallelism

## Goal

Replace profile-count parallelism with session-count parallelism: one healthy primary profile may run configurable concurrent sessions, default `5`, while standby profiles remain queued for quota/auth failover.

## Scope

- Session job queue for `session` and `playground-suite`.
- CLI concurrency flag with default `5`.
- Primary profile selection.
- Standby profile failover for quota/auth failures.
- Retry semantics and reporting under the new scheduler.
- Tests for concurrency and failover.

## Pipeline

1. Define scheduler contract: jobs, workers, profile lease, retry/failover decisions.
2. Change default parallelism from profile group count to `5` session workers.
3. Add/confirm CLI flag for overriding session concurrency.
4. Run normal jobs on the primary healthy profile.
5. Activate standby profiles only when the active profile hits quota/auth failure.
6. Emit structured scheduler events for queue, assignment, retry, failover, completion, and terminal error decisions.
7. Preserve audit/report association across retries and profile switches.
8. Add tests for queue distribution, default concurrency, flag override, failover, and scheduler event emission.

## Contracts

| Interface | Location | Owner |
|-----------|----------|-------|
| Scheduler contract | `src/pi_harness/session_scheduler.ts` | W3D |
| CLI scheduler wiring | `src/pi_harness/cli.ts` | W3D |
| Profile failover policy | `src/pi_harness/profile_rotation.ts` | W3D |
| Session report shape | `logs/sessions/*.json` writer | W3D |
| Scheduler event audit | `src/pi_harness/audit_log.ts` | W3D |

## Ready Interfaces

CLI behavior:

```text
npm run session -- --run-name <name>
npm run session -- --run-name <name> --parallel <n>
npm run playground-suite -- --run-name <name>
npm run playground-suite -- --run-name <name> --parallel <n>
```

Default `--parallel` value is `5`. The value means concurrent sessions/jobs, not number of profiles.

Required structured scheduler events:

```text
scheduler_queue_created
scheduler_job_assigned
scheduler_job_retry
scheduler_profile_failover
scheduler_job_completed
scheduler_job_failed
```

## Verification

- `npm run typecheck`
- `npm run test:smoke`
- Scheduler unit/smoke proving default concurrency is `5`.
- Scheduler unit/smoke proving `--parallel` overrides concurrency.
- Scheduler unit/smoke proving standby profile activation on quota/auth failure.
- Scheduler unit/smoke proving required structured scheduler events are emitted.

## Definition Of Done

- Profile count no longer caps normal parallelism.
- Primary healthy profile can run multiple concurrent sessions.
- Standby profiles are failover resources, not normal parallel lanes.
- Queue, assignment, retry, failover, completion, and terminal error decisions are visible in structured logs.
- Reports preserve per-trial profile, retry, score, and audit path.
