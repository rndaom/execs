let reduced: MediaQueryList | undefined;

export function wantsStill(): boolean {
  reduced ??= matchMedia("(prefers-reduced-motion: reduce)");
  return reduced.matches;
}

/** One frame at a time, including when changing views wakes the scene during a draw. */
export class SceneMotion {
  private frame: number | null = null;
  private seen = 0;
  private last = 0;
  private pace = 1;

  constructor(
    private readonly busy: () => boolean,
    private readonly draw: (dt: number, live: number, still: boolean) => void,
  ) {}

  get idleMs(): number {
    return performance.now() - this.seen;
  }

  wake() {
    this.seen = performance.now();
    if (this.frame !== null) return;
    this.last = this.seen;
    this.frame = requestAnimationFrame(this.tick);
  }

  pause() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private readonly tick = (time: number) => {
    const dt = Math.min(0.1, Math.max(0, time - this.last) / 1000);
    this.last = time;
    const busy = this.busy();
    const still = wantsStill();
    const idle = time - this.seen;
    // Slow the motion itself, keeping every frame in sync with the display until it stops.
    if (still && !busy) this.pace = 0;
    else if (busy || idle <= 3000) this.pace = 1;
    else this.pace = Math.max(0, this.pace - dt / 1.6);
    const more = this.pace > 0 || idle <= 400;
    this.frame = more ? requestAnimationFrame(this.tick) : null;
    this.draw(dt, dt * this.pace, still);
  };
}
