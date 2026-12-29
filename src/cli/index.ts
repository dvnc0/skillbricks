#!/usr/bin/env node
import pkg from '../../package.json';
import { buildProgram } from './program';

await buildProgram(
  {
    out: (s) => process.stdout.write(`${s}\n`),
    err: (s) => process.stderr.write(`${s}\n`),
    exit: (code) => {
      process.exitCode = code;
    },
  },
  pkg.version,
).parseAsync();
