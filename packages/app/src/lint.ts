import type { Diagram } from '@opsdraw/core';
import { lucideRefNames } from './icons';
import { iconChecker, lintProblems, type Problem } from './problems';

export type LintMessage =
  | { type: 'init'; lucideNames: string[] }
  | { type: 'lint'; id: number; diagram: Diagram; source: string };

export type LintResponse = { id: number; problems: Problem[] } | { id: number; error: string };

interface Job {
  id: number;
  diagram: Diagram;
  source: string;
  resolve(problems: Problem[] | null): void;
}

/** `null` once the worker is known not to work here; linting then runs on the main thread. */
let worker: Worker | null | undefined;
let nextId = 0;
/** The job the worker is on, and the newest one waiting; anything older was superseded. */
let running: Job | null = null;
let waiting: Job | null = null;

const onMainThread = (job: Job) =>
  job.resolve(lintProblems(job.diagram, job.source, iconChecker(lucideRefNames())));

function send(job: Job) {
  running = job;
  try {
    worker!.postMessage({
      type: 'lint',
      id: job.id,
      diagram: job.diagram,
      source: job.source,
    } satisfies LintMessage);
  } catch {
    running = null;
    onMainThread(job);
  }
}

function finished() {
  running = null;
  const next = waiting;
  waiting = null;
  if (next) send(next);
}

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    const w = new Worker(new URL('./lint.worker.ts', import.meta.url), { type: 'module' });
    w.addEventListener('message', (e: MessageEvent<LintResponse>) => {
      const job = running;
      if (!job || job.id !== e.data.id) return;
      if ('error' in e.data) onMainThread(job);
      else job.resolve(e.data.problems);
      finished();
    });
    // The worker failed to load or crashed: lint here from now on.
    w.addEventListener('error', () => {
      w.terminate();
      worker = null;
      const jobs = [running, waiting].filter((j): j is Job => j !== null);
      running = waiting = null;
      jobs.forEach(onMainThread);
    });
    w.postMessage({ type: 'init', lucideNames: lucideRefNames() } satisfies LintMessage);
    worker = w;
  } catch {
    worker = null;
  }
  return worker;
}

/**
 * Lints a diagram as `opsdraw validate` does, in a Web Worker: suggesting icons for unknown ones
 * searches every Lucide name, which on a big diagram would stall typing. Requests made while one
 * runs replace each other, so only the newest text is linted next; a replaced request resolves
 * to null.
 */
export function lintInBackground(diagram: Diagram, source: string): Promise<Problem[] | null> {
  return new Promise((resolve) => {
    const job: Job = { id: ++nextId, diagram, source, resolve };
    const w = getWorker();
    if (!w) return onMainThread(job);
    if (!running) return send(job);
    waiting?.resolve(null);
    waiting = job;
  });
}
