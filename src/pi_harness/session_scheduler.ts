import { summarizeError } from "../shared/logging.js";
import { type FailureClass, isProfileFailoverFailure } from "./profile_rotation.js";
import { type AgentProfileId } from "./profile_config.js";

export const DEFAULT_SESSION_PARALLEL = 5;

export type SchedulerJobContext = {
  jobId: string;
  profileId: AgentProfileId;
  attempt: number;
  workerId: number;
};

export type SchedulerJobResult<T> = {
  value: T;
  retryReason?: string | undefined;
  retryProfileId?: AgentProfileId | undefined;
  failureClass?: FailureClass | undefined;
  auditPath?: string | undefined;
  trialId?: string | undefined;
  taskId?: string | undefined;
};

export type ScheduledJob<T> = {
  id: string;
  label: string;
  run: (context: SchedulerJobContext) => Promise<SchedulerJobResult<T>>;
};

export type SchedulerAttemptAttribution = {
  attempt: number;
  profileId: AgentProfileId;
  retry: boolean;
  retryReason?: string | undefined;
  failureClass?: FailureClass | undefined;
  auditPath?: string | undefined;
  trialId?: string | undefined;
  taskId?: string | undefined;
};

export type SchedulerEvent =
  | {
      type: "scheduler_queue_created";
      timestamp: string;
      job_count: number;
      concurrency: number;
      primary_profile: AgentProfileId;
      standby_profiles: AgentProfileId[];
      max_attempts: number;
    }
  | {
      type: "scheduler_job_assigned";
      timestamp: string;
      job_id: string;
      label: string;
      worker_id: number;
      attempt: number;
      profile_id: AgentProfileId;
    }
  | {
      type: "scheduler_job_retry";
      timestamp: string;
      job_id: string;
      label: string;
      attempt: number;
      profile_id: AgentProfileId;
      reason: string;
      failure_class: FailureClass;
      next_profile_id: AgentProfileId;
    }
  | {
      type: "scheduler_profile_failover";
      timestamp: string;
      job_id: string;
      label: string;
      attempt: number;
      failed_profile_id: AgentProfileId;
      replacement_profile_id: AgentProfileId;
      failure_class: FailureClass;
      reason: string;
    }
  | {
      type: "scheduler_job_completed";
      timestamp: string;
      job_id: string;
      label: string;
      attempts: number;
      profile_id: AgentProfileId;
    }
  | {
      type: "scheduler_job_failed";
      timestamp: string;
      job_id: string;
      label: string;
      attempts: number;
      profile_id: AgentProfileId;
      reason: string;
      failure_class: FailureClass;
    };

export type ScheduledJobFinal<T> = {
  jobId: string;
  label: string;
  completed: boolean;
  attempts: number;
  retryReasons: string[];
  profileAttempts: SchedulerAttemptAttribution[];
  value?: T | undefined;
  error?: string | undefined;
};

export type SchedulerOptions<T> = {
  jobs: Array<ScheduledJob<T>>;
  profiles: AgentProfileId[];
  parallel: number;
  maxAttempts: number;
  onEvent?: ((event: SchedulerEvent) => void | Promise<void>) | undefined;
  onJobFinal?: ((final: ScheduledJobFinal<T>) => void | Promise<void>) | undefined;
};

export function parseSchedulerParallelOption(value: string | boolean | undefined): number {
  if (typeof value !== "string") {
    return DEFAULT_SESSION_PARALLEL;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SESSION_PARALLEL;
}

export async function runScheduledJobs<T>(options: SchedulerOptions<T>): Promise<Array<ScheduledJobFinal<T>>> {
  if (options.jobs.length === 0) {
    return [];
  }
  if (options.profiles.length === 0) {
    throw new Error("at least one scheduler profile is required");
  }
  if (options.maxAttempts <= 0) {
    throw new Error("scheduler maxAttempts must be positive");
  }

  const concurrency = Math.max(1, Math.min(options.parallel, options.jobs.length));
  const primaryProfile = options.profiles[0];
  if (!primaryProfile) {
    throw new Error("primary scheduler profile is required");
  }
  const standbyProfiles = options.profiles.slice(1);
  const profileState = new SchedulerProfileState(primaryProfile, standbyProfiles);
  const finals: Array<ScheduledJobFinal<T> | undefined> = Array.from({ length: options.jobs.length });
  let nextJobIndex = 0;

  await emit(options, {
    type: "scheduler_queue_created",
    timestamp: now(),
    job_count: options.jobs.length,
    concurrency,
    primary_profile: primaryProfile,
    standby_profiles: standbyProfiles,
    max_attempts: options.maxAttempts,
  });

  async function worker(workerId: number): Promise<void> {
    while (true) {
      const jobIndex = nextJobIndex;
      nextJobIndex += 1;
      const job = options.jobs[jobIndex];
      if (!job) {
        return;
      }
      const final = await runOneJob(job, workerId, options, profileState);
      await options.onJobFinal?.(final);
      finals[jobIndex] = final;
    }
  }

  await Promise.all(Array.from({ length: concurrency }, (_unused, index) => worker(index + 1)));
  return finals.filter((final): final is ScheduledJobFinal<T> => !!final);
}

async function runOneJob<T>(
  job: ScheduledJob<T>,
  workerId: number,
  options: SchedulerOptions<T>,
  profileState: SchedulerProfileState,
): Promise<ScheduledJobFinal<T>> {
  let attempt = 1;
  let lastValue: T | undefined;
  let lastError: string | undefined;
  let lastProfile = profileState.current;
  let lastFailureClass: FailureClass = "unknown";
  let nextAttemptProfile: AgentProfileId | undefined;
  const retryReasons: string[] = [];
  const profileAttempts: SchedulerAttemptAttribution[] = [];

  while (attempt <= options.maxAttempts) {
    const profileId = nextAttemptProfile ?? profileState.current;
    nextAttemptProfile = undefined;
    lastProfile = profileId;
    await emit(options, {
      type: "scheduler_job_assigned",
      timestamp: now(),
      job_id: job.id,
      label: job.label,
      worker_id: workerId,
      attempt,
      profile_id: profileId,
    });

    const result = await runAttempt(job, { jobId: job.id, profileId, attempt, workerId });
    if (result.value !== undefined) {
      lastValue = result.value;
    }
    lastError = result.retryReason;
    lastFailureClass = result.failureClass ?? "unknown";
    profileAttempts.push(attributionForAttempt(attempt, profileId, result));

    if (!result.retryReason) {
      await emit(options, {
        type: "scheduler_job_completed",
        timestamp: now(),
        job_id: job.id,
        label: job.label,
        attempts: attempt,
        profile_id: profileId,
      });
      return {
        jobId: job.id,
        label: job.label,
        completed: true,
        attempts: attempt,
        retryReasons,
        profileAttempts,
        value: lastValue,
      };
    }

    retryReasons.push(result.retryReason);
    const nextProfile = await nextProfileForRetry(job, attempt, profileId, result, options, profileState);
    if (!nextProfile || attempt >= options.maxAttempts) {
      await emit(options, {
        type: "scheduler_job_failed",
        timestamp: now(),
        job_id: job.id,
        label: job.label,
        attempts: attempt,
        profile_id: profileId,
        reason: result.retryReason,
        failure_class: lastFailureClass,
      });
      return {
        jobId: job.id,
        label: job.label,
        completed: false,
        attempts: attempt,
        retryReasons,
        profileAttempts,
        value: lastValue,
        error: result.retryReason,
      };
    }

    await emit(options, {
      type: "scheduler_job_retry",
      timestamp: now(),
      job_id: job.id,
      label: job.label,
      attempt,
      profile_id: profileId,
      reason: result.retryReason,
      failure_class: lastFailureClass,
      next_profile_id: nextProfile,
    });
    nextAttemptProfile = nextProfile;
    attempt += 1;
  }

  return {
    jobId: job.id,
    label: job.label,
    completed: false,
    attempts: attempt - 1,
    retryReasons,
    profileAttempts,
    value: lastValue,
    error: lastError ?? `scheduler stopped after profile=${lastProfile}`,
  };
}

async function runAttempt<T>(job: ScheduledJob<T>, context: SchedulerJobContext): Promise<SchedulerJobResult<T>> {
  try {
    return await job.run(context);
  } catch (error) {
    return {
      value: undefined as T,
      retryReason: summarizeError(error),
      failureClass: "unknown",
    };
  }
}

async function nextProfileForRetry<T>(
  job: ScheduledJob<T>,
  attempt: number,
  profileId: AgentProfileId,
  result: SchedulerJobResult<T>,
  options: SchedulerOptions<T>,
  profileState: SchedulerProfileState,
): Promise<AgentProfileId | undefined> {
  if (result.retryProfileId) {
    return result.retryProfileId;
  }

  const failureClass = result.failureClass ?? "unknown";
  if (!isProfileFailoverFailure(failureClass)) {
    return profileState.current;
  }

  const replacement = profileState.failover(profileId);
  if (!replacement || replacement === profileId) {
    return replacement;
  }

  await emit(options, {
    type: "scheduler_profile_failover",
    timestamp: now(),
    job_id: job.id,
    label: job.label,
    attempt,
    failed_profile_id: profileId,
    replacement_profile_id: replacement,
    failure_class: failureClass,
    reason: result.retryReason ?? failureClass,
  });
  return replacement;
}

function attributionForAttempt<T>(
  attempt: number,
  profileId: AgentProfileId,
  result: SchedulerJobResult<T>,
): SchedulerAttemptAttribution {
  return {
    attempt,
    profileId,
    retry: !!result.retryReason,
    ...(result.retryReason ? { retryReason: result.retryReason } : {}),
    ...(result.failureClass ? { failureClass: result.failureClass } : {}),
    ...(result.auditPath ? { auditPath: result.auditPath } : {}),
    ...(result.trialId ? { trialId: result.trialId } : {}),
    ...(result.taskId ? { taskId: result.taskId } : {}),
  };
}

async function emit<T>(options: SchedulerOptions<T>, event: SchedulerEvent): Promise<void> {
  await options.onEvent?.(event);
}

function now(): string {
  return new Date().toISOString();
}

class SchedulerProfileState {
  private activeProfile: AgentProfileId;
  private readonly standbyProfiles: AgentProfileId[];
  private readonly exhaustedProfiles = new Set<AgentProfileId>();

  constructor(primaryProfile: AgentProfileId, standbyProfiles: AgentProfileId[]) {
    this.activeProfile = primaryProfile;
    this.standbyProfiles = standbyProfiles;
  }

  get current(): AgentProfileId {
    return this.activeProfile;
  }

  failover(failedProfile: AgentProfileId): AgentProfileId | undefined {
    this.exhaustedProfiles.add(failedProfile);
    if (failedProfile !== this.activeProfile) {
      return this.activeProfile;
    }

    const replacement = this.standbyProfiles.find((profile) => !this.exhaustedProfiles.has(profile));
    if (!replacement) {
      return undefined;
    }
    this.activeProfile = replacement;
    return replacement;
  }
}
