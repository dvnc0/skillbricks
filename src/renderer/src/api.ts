import { useCallback, useEffect, useState } from 'react';
import type { OpInput, OpName, OpResult } from '../../core/ops';
import type { SkillbricksApi } from '../../preload/api';

declare global {
  interface Window {
    skillbricks: SkillbricksApi;
  }
}

export async function call<N extends OpName>(name: N, input: OpInput<N>): Promise<OpResult<N>> {
  const reply = await window.skillbricks.invoke(name, input);
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Load an operation's result, reloading every pollMs if given. Polling is what lets the
 * app show experiments started from the command line.
 */
export function useOp<N extends OpName>(name: N, input: OpInput<N>, pollMs?: number) {
  const key = JSON.stringify(input);
  const [state, setState] = useState<{ key: string; data?: OpResult<N>; error?: string }>({ key });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    call(name, JSON.parse(key) as OpInput<N>).then(
      (data) => live && setState({ key, data }),
      (e: unknown) =>
        live && setState((s) => ({ key, data: s.key === key ? s.data : undefined, error: messageOf(e) })),
    );
    return () => {
      live = false;
    };
  }, [name, key, tick]);
  useEffect(() => {
    if (!pollMs) return;
    const timer = setInterval(reload, pollMs);
    return () => clearInterval(timer);
  }, [pollMs, reload]);
  // Never show one item's data under another item's heading.
  const current = state.key === key ? state : { data: undefined, error: undefined };
  return { data: current.data, error: current.error, reload };
}
