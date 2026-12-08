/** 種から決まる乱数。研究の結果を再現できるように、Math.random は使わない。 */
export class Rng {
  private state: number;
  private spare: number | null = null;

  constructor(seed: number) {
    // 0 や近い種でも系列が離れるように、種をかき混ぜる(splitmix32)。
    let z = (seed | 0) + 0x9e_37_79_b9;
    z = Math.imul(z ^ (z >>> 16), 0x21_f0_aa_ad);
    z = Math.imul(z ^ (z >>> 15), 0x73_5a_2d_97);
    this.state = (z ^ (z >>> 15)) >>> 0;
  }

  /** [0, 1) の一様乱数(mulberry32)。 */
  next(): number {
    this.state = (this.state + 0x6d_2b_79_f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  }

  /** [0, n) の整数。 */
  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  /** 標準正規乱数(Box–Muller)。 */
  normal(): number {
    if (this.spare !== null) {
      const value = this.spare;
      this.spare = null;
      return value;
    }
    let u = 0;
    while (u === 0) {
      u = this.next();
    }
    const v = this.next();
    const radius = Math.sqrt(-2 * Math.log(u));
    this.spare = radius * Math.sin(2 * Math.PI * v);
    return radius * Math.cos(2 * Math.PI * v);
  }

  /** 0..n-1 から k 個を重複なしで選ぶ。 */
  choose(n: number, k: number): Array<number> {
    const pool = Array.from({ length: n }, (_, i) => i);
    for (let i = 0; i < k; i++) {
      const j = i + this.int(n - i);
      [pool[i], pool[j]] = [pool[j]!, pool[i]!];
    }
    return pool.slice(0, k);
  }
}
