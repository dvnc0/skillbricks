import { Command, InvalidArgumentError, Option } from 'commander';
import fs from 'node:fs';
import { z } from 'zod';
import { loadConfig } from '../core/config';
import { invoke, ops, type OpName } from '../core/ops';
import { render } from './render';

export const kebab = (s: string) => s.replace(/_/g, '-').replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

interface JsonProp {
  type?: string;
  description?: string;
  default?: string | number | boolean | string[];
}

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
  exit: (code: number) => void;
}

const toNumber = (value: string) => {
  const n = Number(value);
  if (value.trim() === '' || Number.isNaN(n)) throw new InvalidArgumentError('Expected a number.');
  return n;
};

/** Commands, arguments and flags all come from the operations table. */
export function buildProgram(io: Io, version: string): Command {
  const program = new Command('skillbricks')
    .description('Blind, controlled testing for Claude skills')
    .version(version)
    .option('--json', 'print the raw result as JSON')
    .configureOutput({ writeOut: (s) => io.out(s.trimEnd()), writeErr: (s) => io.err(s.trimEnd()) })
    .showHelpAfterError();

  for (const [name, op] of Object.entries(ops)) {
    const words = op.cli.command.split(' ');
    let parent = program;
    for (const group of words.slice(0, -1))
      parent =
        parent.commands.find((c) => c.name() === group) ??
        parent.command(group).description(`Work with ${group}s`);
    const command = parent.command(words.at(-1)!).description(op.summary);
    const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, JsonProp> };
    const props = schema.properties ?? {};
    const positional = op.cli.args as string[];
    for (const arg of positional) command.argument(`<${kebab(arg)}>`, props[arg]?.description ?? '');
    for (const [key, prop] of Object.entries(props)) {
      if (positional.includes(key)) continue;
      const flag = `--${kebab(key)}`;
      const about = prop.description ?? '';
      if (prop.type === 'boolean') command.option(flag, about);
      else if (prop.type === 'array')
        command.addOption(
          new Option(`${flag} <value>`, about).argParser((v: string, all: string[] = []) => [...all, v]),
        );
      else {
        const option = new Option(
          `${flag} <value>`,
          prop.default === undefined ? about : `${about} (default: ${prop.default.toString()})`,
        );
        if (prop.type === 'integer' || prop.type === 'number') option.argParser(toNumber);
        command.addOption(option);
      }
    }
    command.action(async (...params: unknown[]) => {
      const flags = params[positional.length] as Record<string, unknown>;
      const input: Record<string, unknown> = { ...flags };
      positional.forEach((arg, i) => (input[arg] = params[i]));
      if (input.text === '-') input.text = fs.readFileSync(0, 'utf8');
      const stop = new AbortController();
      const onInterrupt = () => {
        io.err('Stopping agents');
        stop.abort();
      };
      process.once('SIGINT', onInterrupt);
      process.once('SIGTERM', onInterrupt);
      try {
        const result = await invoke(name as OpName, input, {
          config: loadConfig(),
          signal: stop.signal,
          onProgress: io.err,
        });
        io.out(program.opts().json ? JSON.stringify(result, null, 2) : render(name as OpName, result));
        const failed = op.failed as ((r: unknown) => boolean) | undefined;
        if (failed?.(result)) io.exit(1);
      } catch (e) {
        io.err(`Error: ${(e as Error).message}`);
        io.exit(2);
      } finally {
        process.off('SIGINT', onInterrupt);
        process.off('SIGTERM', onInterrupt);
      }
    });
  }
  return program;
}
