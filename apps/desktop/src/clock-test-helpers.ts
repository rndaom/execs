import { act } from "react";
import { vi } from "vitest";

/**
 * Lets the clock of `vi.useFakeTimers()` run on, so that a test waits for
 * nothing. React draws only when an `act` ends, and a write waits until the one
 * before it is drawn, so it goes in steps.
 */
export async function pass(ms: number) {
  const step = Math.max(5, ms / 20);
  for (let left = ms; left > 0; left -= step)
    await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(step, left))));
}
