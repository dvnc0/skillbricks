import { describe, expect, it } from 'vitest';
import { effect, permutationTest, rng, shuffle, wilson } from '../../src/core/stats';

describe('permutationTest', () => {
  it('is exact for one task', () => {
    // Fully separated 5 v 5: 2 of the 252 relabellings are this extreme.
    expect(permutationTest([{ with: [1, 1, 1, 1, 1], without: [0, 0, 0, 0, 0] }])).toBeCloseTo(2 / 252, 10);
    // 3 v 3 can never reach 0.05.
    expect(permutationTest([{ with: [1, 1, 1], without: [0, 0, 0] }])).toBeCloseTo(0.1, 10);
  });
  it('finds nothing when the arms are the same', () => {
    expect(permutationTest([{ with: [0.5, 0.5], without: [0.5, 0.5] }])).toBe(1);
    expect(permutationTest([])).toBe(1);
  });
  it('pools tasks, ignores empty ones, and repeats exactly', () => {
    const strata = [
      { with: [1, 1, 1], without: [0, 0, 0] },
      { with: [1, 1, 1], without: [0, 0, 0] },
      { with: [1], without: [] },
    ];
    expect(effect(strata)).toBe(1);
    const p = permutationTest(strata);
    expect(p).toBeLessThan(0.02);
    expect(permutationTest(strata)).toBe(p);
  });
});

it('wilson stays inside 0..1 and is honest about small samples', () => {
  const [low, high] = wilson(5, 5);
  expect(low).toBeCloseTo(0.566, 2);
  expect(high).toBeCloseTo(1, 10);
  expect(wilson(0, 0)).toEqual([0, 1]);
});

it('shuffles reproducibly without losing items', () => {
  const items = [1, 2, 3, 4, 5, 6, 7, 8];
  expect(shuffle(items, rng(7))).toEqual(shuffle(items, rng(7)));
  expect(shuffle(items, rng(7)).sort()).toEqual(items);
  expect(shuffle(items, rng(7))).not.toEqual(shuffle(items, rng(8)));
});
