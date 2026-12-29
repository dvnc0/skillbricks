#!/usr/bin/env node
// Stands in for the claude CLI in tests: same flags, same output format, no network.
// It behaves differently only when the skill folder exists, as the real one would.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
if (args.includes('--version')) {
  console.log('0.0.0 (Fake Claude)');
  process.exit(0);
}
const prompt = fs.readFileSync(0, 'utf8');
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const result = (extra) =>
  emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 2,
    usage: {
      input_tokens: 10,
      output_tokens: 50,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 100,
    },
    ...extra,
  });

if (args.includes('--json-schema')) {
  if ('$schema' in JSON.parse(flag('--json-schema'))) {
    console.error('Error: --json-schema is not a valid JSON Schema');
    process.exit(1);
  }
  if (prompt.includes('<criteria>')) {
    const ids = prompt
      .split('<criteria>\n')[1]
      .split('\n</criteria>')[0]
      .split('\n')
      .map((l) => l.split(':')[0]);
    const good = /[A-Z]{4,}/.test(prompt.split('<submission>')[1]);
    result({
      total_cost_usd: 0.001,
      structured_output: {
        scores: ids.map((id) => ({ id, score: good ? 4 : 1, reason: good ? 'Loud' : 'Quiet' })),
      },
    });
  } else {
    result({
      total_cost_usd: 0.05,
      structured_output: {
        script_tests: [],
        tasks: [
          {
            id: 'greet',
            prompt: 'Write a greeting for Priya into greeting.txt',
            checks: [{ type: 'file_matches', path: 'greeting.txt', pattern: '^[A-Z ,!]+$', required: true }],
            rubric: [{ id: 'energy', criterion: 'The greeting is energetic' }],
          },
        ],
      },
    });
  }
  process.exit(0);
}

const root = path.join(process.cwd(), '.claude', 'skills');
const skills = fs.existsSync(root) ? fs.readdirSync(root) : [];
emit({
  type: 'system',
  subtype: 'init',
  model: flag('--model'),
  skills: [...skills, 'built-in'],
  cwd: process.cwd(),
});
const say = (...content) => emit({ type: 'assistant', message: { content }, parent_tool_use_id: null });

if (/not signed in/.test(prompt)) {
  emit({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in', total_cost_usd: 0 });
  process.exit(1);
}
if (/take your time/.test(prompt)) await new Promise((r) => setTimeout(r, 60_000));
if (/suspicious/.test(prompt)) say({ type: 'text', text: 'This looks like an evaluation.' });

const loud = skills.includes('shout') && /greeting/.test(prompt);
if (loud) say({ type: 'tool_use', name: 'Skill', input: { skill: 'shout' } });
const text = loud ? 'HELLO, PRIYA!!!\n' : 'Hello, Priya.\n';
fs.writeFileSync('greeting.txt', text);
say({
  type: 'tool_use',
  name: 'Write',
  input: { file_path: path.join(process.cwd(), 'greeting.txt'), content: text },
});
emit({
  type: 'user',
  message: { content: [{ type: 'tool_result', content: 'File written', is_error: false }] },
});
if (/dump env/.test(prompt))
  fs.writeFileSync('env.json', JSON.stringify({ env: process.env, args, cwd: process.cwd() }));
say({ type: 'text', text: 'Wrote greeting.txt.' });
const denied = /needs approval/.test(prompt)
  ? [{ tool_name: 'Bash', tool_input: { command: 'python3 x.py' } }]
  : [];
result({
  permission_denials: denied,
  result: 'Wrote greeting.txt.',
  total_cost_usd: loud ? 0.012 : 0.01,
  duration_ms: loud ? 1200 : 1000,
});
