import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import { randomUUID } from "node:crypto";

import { summarizeError } from "../shared/logging.js";

export type ProxyError = {
  type: string;
  message: string;
  code?: string;
  retryable?: boolean;
};

type ProxyResponse<T> =
  | { id: string; ok: true; result: T }
  | { id: string; ok: false; error: ProxyError };

type PendingCall = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export type ProxyClientOptions = {
  pythonPath: string;
  scriptPath: string;
  host: string;
  timeoutMs: number;
};

export type BenchmarkInfo = {
  benchmark_id: string;
  description?: string;
  harness_id: string;
  policy: number;
  tasks: Array<{ task_id: string; preview: string; hint: string }>;
};

export type RunInfo = {
  run_id: string;
  benchmark_id: string;
  trial_ids: string[];
};

export type TrialInfo = {
  trial_id: string;
  benchmark_id: string;
  task_id: string;
  run_id?: string;
  instruction: string;
  harness_url: string;
};

export type TrialResult = {
  trial_id: string;
  state: number;
  score_available: boolean;
  score: number;
  score_detail: string[];
};

export type RunStatus = {
  run_id: string;
  benchmark_id: string;
  name: string;
  score_available: boolean;
  score: number;
  state: number;
  trials: Array<{ trial_id: string; task_id: string; score_available: boolean; score: number; state: number; error: string }>;
};

export class BitgnProxyClient {
  private child: ChildProcessWithoutNullStreams | undefined;
  private lines: Interface | undefined;
  private pending = new Map<string, PendingCall>();
  private stderr = "";

  constructor(private readonly options: ProxyClientOptions) {}

  async start(): Promise<void> {
    if (this.child) {
      return;
    }
    this.child = spawn(
      this.options.pythonPath,
      [this.options.scriptPath, "--host", this.options.host, "--timeout-ms", String(this.options.timeoutMs)],
      { stdio: "pipe" },
    );
    this.child.stderr.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString("utf8");
    });
    this.child.once("exit", (code) => {
      const error = new Error(`BitGN proxy exited code=${code ?? "signal"} stderr=${this.stderr.slice(-1000)}`);
      for (const call of this.pending.values()) {
        call.reject(error);
      }
      this.pending.clear();
      this.child = undefined;
    });
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on("line", (line) => this.receiveLine(line));
  }

  async stop(): Promise<void> {
    if (!this.child) {
      return;
    }
    this.lines?.close();
    this.child.stdin.end();
    this.child.kill();
    this.child = undefined;
  }

  async getBenchmark(benchmarkId: string): Promise<BenchmarkInfo> {
    return this.call<BenchmarkInfo>("get_benchmark", { benchmark_id: benchmarkId });
  }

  async startRun(benchmarkId: string, name: string, apiKey: string): Promise<RunInfo> {
    return this.call<RunInfo>("start_run", { benchmark_id: benchmarkId, name, api_key: apiKey });
  }

  async getRun(runId: string): Promise<RunStatus> {
    return this.call<RunStatus>("get_run", { run_id: runId });
  }

  async submitRun(runId: string, force: boolean): Promise<{ run_id: string; state: number }> {
    return this.call("submit_run", { run_id: runId, force });
  }

  async startPlayground(benchmarkId: string, taskId: string): Promise<TrialInfo> {
    return this.call<TrialInfo>("start_playground", { benchmark_id: benchmarkId, task_id: taskId });
  }

  async startTrial(trialId: string): Promise<TrialInfo> {
    return this.call<TrialInfo>("start_trial", { trial_id: trialId });
  }

  async getTrial(trialId: string, cursor = 0): Promise<Record<string, unknown>> {
    return this.call("get_trial", { trial_id: trialId, cursor });
  }

  async endTrial(trialId: string): Promise<TrialResult> {
    return this.call<TrialResult>("end_trial", { trial_id: trialId });
  }

  async pcm<T>(method: string, harnessUrl: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.call<T>(`pcm_${method}`, { ...params, harness_url: harnessUrl });
  }

  private async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    await this.start();
    if (!this.child) {
      throw new Error("BitGN proxy is not running");
    }
    const id = randomUUID();
    const payload = `${JSON.stringify({ id, method, params })}\n`;
    const promise = new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject });
    });
    this.child.stdin.write(payload, "utf8");
    return promise;
  }

  private receiveLine(line: string): void {
    let response: ProxyResponse<unknown>;
    try {
      response = JSON.parse(line) as ProxyResponse<unknown>;
    } catch (error) {
      throw new Error(`Invalid proxy JSON: ${summarizeError(error)}`);
    }
    const pending = this.pending.get(response.id);
    if (!pending) {
      return;
    }
    this.pending.delete(response.id);
    if (response.ok) {
      pending.resolve(response.result);
      return;
    }
    const error = new Error(response.error.message);
    Object.assign(error, { proxyError: response.error });
    pending.reject(error);
  }
}
