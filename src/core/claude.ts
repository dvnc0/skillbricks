import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentEnv, type Config } from './config';
import { exec, type ExecResult } from './process';
import type { Suite, TranscriptEvent, Usage } from './schema';

/** Same for both arms. The only difference between them is a folder on disk. */
export function agentArgs(suite: Suite): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    suite.model,
    // Leaves out personal settings, skills, plugins, hooks and CLAUDE.md.
    '--setting-sources',
    'project',
    '--strict-mcp-config',
    '--no-chrome',
    '--no-session-persistence',
    '--permission-mode',
    suite.permission_mode,
    '--max-budget-usd',
    String(suite.max_run_usd),
    '--settings',
    '{"showThinkingSummaries":true}',
    ...(suite.allowed_tools.length ? [`--allowedTools=${suite.allowed_tools.join(',')}`] : []),
  ];
}

export const runAgent = (
  config: Config,
  suite: Suite,
  prompt: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<ExecResult> =>
  exec(config.claudeBin, agentArgs(suite), {
    cwd,
    env: agentEnv(cwd),
    stdin: prompt,
    timeoutMs: suite.timeout_seconds * 1000,
    signal,
  });

interface Block {
  type: string;
  text?: string;
  thinking?: string;
  name?: string;
  input?: Record<string, unknown>;
  content?: unknown;
  is_error?: boolean;
}
interface Line {
  type: string;
  subtype?: string;
  parent_tool_use_id?: string | null;
  message?: { content?: string | Block[] };
  model?: string;
  skills?: string[];
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
  duration_ms?: number;
  num_turns?: number;
  usage?: Record<string, unknown>;
  permission_denials?: { tool_name?: string; tool_input?: Record<string, unknown> }[];
}

export interface Transcript {
  events: TranscriptEvent[];
  model?: string;
  skills: string[];
  triggered: (skill: string) => boolean;
  result?: {
    subtype: string;
    isError: boolean;
    text: string;
    structured?: unknown;
    usage: Usage;
    denied: string[];
  };
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c: Block) => c.text ?? `[${c.type}]`).join('\n');
  return JSON.stringify(content ?? '');
}

export function parseTranscript(jsonl: string): Transcript {
  const events: TranscriptEvent[] = [];
  const invoked = new Set<string>();
  const out: Transcript = { events, skills: [], triggered: (s) => invoked.has(s) };
  for (const raw of jsonl.split('\n')) {
    if (!raw.trim()) continue;
    let line: Line;
    try {
      line = JSON.parse(raw) as Line;
    } catch {
      continue; // A killed process can leave a partial last line.
    }
    if (line.type === 'system' && line.subtype === 'init') {
      out.model = line.model;
      out.skills = line.skills ?? [];
    } else if (line.type === 'result') {
      const n = (key: string) => Number(line.usage?.[key] ?? 0);
      out.result = {
        subtype: line.subtype ?? 'unknown',
        isError: line.is_error ?? false,
        text: line.result ?? '',
        structured: line.structured_output,
        denied: (line.permission_denials ?? []).map((d) =>
          typeof d.tool_input?.command === 'string'
            ? `${d.tool_name}: ${d.tool_input.command.replace(/\s+/g, ' ').slice(0, 200)}`
            : (d.tool_name ?? 'unknown'),
        ),
        usage: {
          costUsd: line.total_cost_usd ?? 0,
          durationMs: line.duration_ms ?? 0,
          turns: line.num_turns ?? 0,
          inputTokens: n('input_tokens'),
          outputTokens: n('output_tokens'),
          cacheReadTokens: n('cache_read_input_tokens'),
          cacheWriteTokens: n('cache_creation_input_tokens'),
        },
      };
    } else if ((line.type === 'assistant' || line.type === 'user') && Array.isArray(line.message?.content)) {
      const nested = Boolean(line.parent_tool_use_id) || undefined;
      for (const block of line.message.content) {
        if (block.type === 'thinking' && block.thinking)
          events.push({ kind: 'thinking', text: block.thinking, nested });
        else if (block.type === 'text' && block.text && line.type === 'assistant')
          events.push({ kind: 'text', text: block.text, nested });
        else if (block.type === 'tool_use') {
          events.push({
            kind: 'tool_use',
            tool: block.name,
            text: JSON.stringify(block.input, null, 2),
            nested,
          });
          if (block.name === 'Skill') invoked.add(String(block.input?.skill));
          const file = /\.claude\/skills\/([^/]+)\/SKILL\.md$/.exec(
            JSON.stringify(block.input?.file_path ?? '').slice(1, -1),
          );
          if (block.name === 'Read' && file) invoked.add(file[1]);
        } else if (block.type === 'tool_result')
          events.push({
            kind: 'tool_result',
            text: resultText(block.content),
            isError: block.is_error,
            nested,
          });
      }
    }
  }
  return out;
}

/** A single tool-less question that must come back as JSON. Used by the judge and the suite author. */
export async function askJson(
  config: Config,
  opts: {
    model: string;
    system: string;
    prompt: string;
    schema: Record<string, unknown>;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<{ value: unknown; costUsd: number }> {
  // The CLI's validator does not know the 2020-12 dialect that zod names here.
  const { $schema: _, ...schema } = opts.schema;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-'));
  try {
    const result = await exec(
      config.claudeBin,
      [
        '-p',
        '--output-format',
        'json',
        '--model',
        opts.model,
        '--tools',
        '',
        '--setting-sources',
        'project',
        '--strict-mcp-config',
        '--no-session-persistence',
        '--system-prompt',
        opts.system,
        '--json-schema',
        JSON.stringify(schema),
      ],
      {
        cwd,
        env: agentEnv(cwd),
        stdin: opts.prompt,
        timeoutMs: opts.timeoutMs ?? 300_000,
        signal: opts.signal,
      },
    );
    if (result.aborted) throw new Error('Cancelled');
    if (result.timedOut) throw new Error('Claude took too long to answer');
    const parsed = parseTranscript(result.stdout.trim()).result;
    if (!parsed || parsed.isError || parsed.structured === undefined)
      throw new Error(
        `Claude did not return a usable answer: ${(parsed?.text || result.stderr || `exit ${result.code}`).slice(0, 300)}`,
      );
    return { value: parsed.structured, costUsd: parsed.usage.costUsd };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
