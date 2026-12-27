/**
 * Random numbers of the tests, the same in every run (#715): `rnd(n)` = 0 … n - 1.
 *
 * Written by hand, `(seed * 1103515245 + 12345) % 2147483648` loses its low bits (the product is over 2^53) and
 * `seed % n` is made of just those: `rnd(8)` was 0 nearly always and a „random“ test tried a single thing. Here the
 * product is exact and the numbers come from the high bits.
 */
export function rndFrom(seed: number): (n: number) => number {
  let s = seed;
  return (n) => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 16) % n;
}

/** Counts what a random test really tried: `even()` = every one of `n` kinds came, none far less often than another. */
export function tally(n: number) {
  const counts = Array<number>(n).fill(0);
  return {
    add: (i: number) => (counts[i]++, i),
    even: () => Math.min(...counts) * 2 > Math.max(...counts) || counts,
  };
}
