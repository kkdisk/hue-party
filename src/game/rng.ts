/** 亂數工具：所有隨機決定都由一個 [0, 1) 來源推導，換成固定種子即可完整重播一場比賽。 */
export class Rng {
  private readonly source: () => number;

  constructor(source: () => number = Math.random) {
    this.source = source;
  }

  static seeded(seed: number): Rng {
    let a = seed >>> 0;
    return new Rng(() => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    });
  }

  random(): number {
    return this.source();
  }

  /** 0 ~ n-1 的整數。 */
  below(n: number): number {
    return Math.floor(this.random() * n);
  }

  /** lo ~ hi（含）的整數。 */
  int(lo: number, hi: number): number {
    return lo + this.below(hi - lo + 1);
  }

  uniform(lo: number, hi: number): number {
    return lo + (hi - lo) * this.random();
  }

  choice<T>(items: readonly T[]): T {
    return items[this.below(items.length)];
  }

  shuffle<T>(items: T[]): void {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.below(i + 1);
      [items[i], items[j]] = [items[j], items[i]];
    }
  }
}
