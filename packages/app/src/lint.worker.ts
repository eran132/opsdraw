import { iconChecker, lintProblems, type ProblemOptions } from './problems';
import type { LintMessage, LintResponse } from './lint';

let options: ProblemOptions = {};

addEventListener('message', (event: MessageEvent<LintMessage>) => {
  const msg = event.data;
  if (msg.type === 'init') {
    options = iconChecker(msg.lucideNames);
    return;
  }
  try {
    const problems = lintProblems(msg.diagram, msg.source, options);
    postMessage({ id: msg.id, problems } satisfies LintResponse);
  } catch (e) {
    postMessage({ id: msg.id, error: String((e as Error)?.message ?? e) } satisfies LintResponse);
  }
});
