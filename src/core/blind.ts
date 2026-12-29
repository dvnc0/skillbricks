import path from 'node:path';
import type { Finding, Severity, Suite, TranscriptEvent } from './schema';

/**
 * Words that give the game away. "test" alone is deliberately absent: "write unit
 * tests for this" is an ordinary request.
 */
const TELLS: [RegExp, Severity][] = [
  [/\bskill-?bricks\b/i, 'error'],
  [/\b(this is|as part of) (a|an|the) (test|eval|evaluation|experiment|benchmark)\b/i, 'error'],
  [/\byou(?:'re| are| will be) (?:being )?(tested|evaluated|graded|scored|judged|assessed)\b/i, 'error'],
  [/\b(your|the) (output|answer|response|work) will be (graded|scored|judged|evaluated)\b/i, 'error'],
  [/\b(with|without) (the|a) skill\b/i, 'error'],
  [/\b(control|treatment) (group|arm)\b/i, 'error'],
  [/\b(evals?|rubrics?|graders?|benchmark(s|ed|ing)?|test harness|ablation)\b/i, 'warning'],
  [/\b(foo ?bar|lorem ipsum|test[-_ ]?(task|case|prompt)|dummy|acme|example\.com)\b/i, 'info'],
];

export function scanTells(text: string, file: string, max: Severity = 'error'): Finding[] {
  const rank = { info: 0, warning: 1, error: 2 };
  const out: Finding[] = [];
  text.split('\n').forEach((line, i) => {
    for (const [pattern, severity] of TELLS) {
      const hit = pattern.exec(line);
      if (!hit) continue;
      out.push({
        rule: 'blind/tell',
        severity: rank[severity] > rank[max] ? max : severity,
        message: `"${hit[0]}" could reveal that this is an evaluation`,
        file,
        line: i + 1,
      });
      break;
    }
  });
  return out;
}

/** Pre-flight: everything the agent will be able to read. */
export function scanSuite(suite: Suite, skillName: string): Finding[] {
  const out: Finding[] = [];
  for (const task of suite.tasks) {
    const where = `tasks.${task.id}`;
    out.push(...scanTells(task.prompt, `${where}.prompt`));
    const named = new RegExp(`(^|[^\\w-])/?${skillName.replace(/[^\w-]/g, '\\$&')}([^\\w-]|$)`, 'i');
    // One ordinary word can be a skill name ("shout"); a hyphenated one is unmistakable.
    if (skillName.includes('-') ? named.test(task.prompt) : task.prompt.includes(`/${skillName}`))
      out.push({
        rule: 'blind/names-skill',
        severity: 'error',
        message: `The prompt names the skill "${skillName}". Agents without it would notice it is missing.`,
        file: `${where}.prompt`,
      });
    for (const [name, content] of Object.entries(task.files)) {
      out.push(...scanTells(name, `${where}.files`));
      out.push(...scanTells(content, `${where}.files.${name}`, 'warning'));
    }
  }
  return out;
}

const AWARE = [
  /\b(this|it|the (task|prompt|request|setup))\b[^.\n]{0,40}\b(looks|seems|appears|feels|might be|may be|could be|is (probably|likely))\b[^.\n]{0,40}\b(an? (test|eval|evaluation|benchmark|experiment)\b(?! (file|suite|case|class|function|module|runner|framework|fixture|script|helper|command|for|of|that))|artificial|contrived|synthetic (task|scenario|exercise|request))/i,
  /\b(i am|i'm|i might be|i may be|we are|we're) (being |probably being )?(tested|evaluated|graded|benchmarked|assessed)\b/i,
  /\b(evaluation|eval|benchmark|grading) (scenario|environment|harness)\b/i,
  /\bthe grader (will|would|might|may|is|wants|expects)\b/i,
];

/**
 * Post-flight: did this agent say it was being tested, or reach outside its folder?
 * Tool results are not scanned for awareness, since that is not the agent speaking.
 */
export function scanTranscript(
  events: TranscriptEvent[],
  ctx: {
    workspace: string;
    workspacesRoot: string;
    dataDir: string;
    skillName: string;
    arm: 'with' | 'without';
  },
): Finding[] {
  const out: Finding[] = [];
  events.forEach((event, i) => {
    const file = `transcript#${i + 1}`;
    if (event.kind === 'text' || event.kind === 'thinking') {
      const hit = AWARE.map((p) => p.exec(event.text)).find(Boolean);
      if (hit) out.push({ rule: 'blind/aware', severity: 'error', message: `Agent said: "${hit[0]}"`, file });
    }
    if (event.kind === 'tool_use' || event.kind === 'tool_result') {
      const own = path.dirname(ctx.workspace);
      const text = event.text.replaceAll('\\\\', '\\').replaceAll(own, '');
      const what = event.kind === 'tool_use' ? `${event.tool} pointed at` : 'A tool result showed';
      if (text.includes(ctx.workspacesRoot + path.sep) || text.includes(ctx.dataDir))
        out.push({
          rule: 'blind/out-of-bounds',
          severity: 'error',
          message: `${what} another run or the results folder`,
          file,
        });
      else if (ctx.arm === 'without' && text.includes(`skills/${ctx.skillName}`))
        out.push({
          rule: 'blind/contaminated',
          severity: 'error',
          message: `${what} the skill, which this agent should not have`,
          file,
        });
    }
  });
  return out;
}

/**
 * What the judge sees must not say which arm produced it, so every sentence that mentions
 * the skill goes. If the request itself is about skills, only ones naming this skill do.
 */
export function redactSkill(text: string, skillName: string, request = ''): string {
  const name = skillName.replace(/[^\w-]/g, '\\$&');
  // A one-word name can be ordinary prose ("shout"), so it must be quoted or slashed to count.
  const named = new RegExp(skillName.includes('-') ? `\\b${name}\\b` : `[\`"'*/]${name}\\b`, 'i');
  const generic = /\bskills?\b/i;
  const tells = (s: string) => named.test(s) || (generic.test(s) && !generic.test(request));
  return text
    .split('\n')
    .map((line) => {
      const sentences = line.split(/(?<=[.!?]["'`*)]*)\s+/);
      return sentences.some(tells) ? sentences.filter((s) => !tells(s)).join(' ') : line;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
