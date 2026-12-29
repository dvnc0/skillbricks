import type { OpInput, OpName, OpResult } from '../core/ops';

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

export interface SkillbricksApi {
  invoke<N extends OpName>(name: N, input: OpInput<N>): Promise<Reply<OpResult<N>>>;
  /** Follow an operation's progress messages. Returns a function that stops listening. */
  onProgress(listener: (name: OpName, message: string) => void): () => void;
  /** Native pickers. The CLI equivalent is typing a path. */
  pickFolder(): Promise<string | null>;
  pickSaveFile(suggested: string): Promise<string | null>;
}
