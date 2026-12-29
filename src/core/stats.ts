export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Small deterministic generator, so a seed reproduces an experiment's order. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 95% Wilson interval: behaves sensibly for 5 out of 5, unlike the textbook formula. */
export function wilson(successes: number, n: number): [number, number] {
  if (!n) return [0, 1];
  const z = 1.959964;
  const p = successes / n;
  const d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

export interface Stratum {
  with: number[];
  without: number[];
}

const EPS = 1e-9;
const usable = (strata: Stratum[]) => strata.filter((s) => s.with.length && s.without.length);

/** Difference in means, averaged over tasks so that each task counts equally. */
export const effect = (strata: Stratum[]) => mean(usable(strata).map((s) => mean(s.with) - mean(s.without)));

function combinations(n: number, k: number): number {
  let out = 1;
  for (let i = 1; i <= k; i++) out = (out * (n - k + i)) / i;
  return Math.round(out);
}

/**
 * Two-sided permutation test: if the skill made no difference, how often would shuffling
 * the arm labels within each task give a gap at least this large? Exact when there is one
 * task and few enough relabellings, otherwise sampled with a fixed seed.
 */
export function permutationTest(all: Stratum[], samples = 20_000): number {
  const strata = usable(all);
  if (!strata.length) return 1;
  const observed = Math.abs(effect(strata));

  const only = strata[0];
  const pool = [...only.with, ...only.without];
  const k = only.with.length;
  if (strata.length === 1 && combinations(pool.length, k) <= 200_000) {
    const total = pool.reduce((a, b) => a + b, 0);
    let extreme = 0;
    let count = 0;
    const visit = (start: number, left: number, sum: number) => {
      if (!left) {
        count++;
        if (Math.abs(sum / k - (total - sum) / (pool.length - k)) >= observed - EPS) extreme++;
        return;
      }
      for (let i = start; i <= pool.length - left; i++) visit(i + 1, left - 1, sum + pool[i]);
    };
    visit(0, k, 0);
    return extreme / count;
  }

  const random = rng(1);
  let extreme = 1;
  for (let i = 0; i < samples; i++) {
    const relabelled = strata.map((s) => {
      const mixed = shuffle([...s.with, ...s.without], random);
      return { with: mixed.slice(0, s.with.length), without: mixed.slice(s.with.length) };
    });
    if (Math.abs(effect(relabelled)) >= observed - EPS) extreme++;
  }
  return extreme / (samples + 1);
}
