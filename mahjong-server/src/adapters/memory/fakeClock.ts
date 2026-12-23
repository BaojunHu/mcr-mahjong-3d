import type { Clock, TimerHandle } from '../../ports/clock.js';

interface FakeTimer {
  due: number;
  order: number;
  callback: () => void;
}

/** 可控时钟：测试中推进时间验证断线宽限、超时逻辑。 */
export class FakeClock implements Clock {
  private current: number;
  private order = 0;
  private readonly timers = new Map<number, FakeTimer>();

  constructor(start = 1_700_000_000_000) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  setTimeout(callback: () => void, ms: number): TimerHandle {
    const id = this.order + 1;
    this.order = id;
    this.timers.set(id, {
      due: this.current + Math.max(0, ms),
      order: id,
      callback,
    });
    return { id };
  }

  clearTimeout(handle: TimerHandle): void {
    this.timers.delete(handle.id);
  }

  advance(ms: number): void {
    const target = this.current + Math.max(0, ms);
    while (true) {
      let nextId: number | null = null;
      let next: FakeTimer | null = null;
      for (const [id, timer] of this.timers) {
        if (timer.due > target) continue;
        if (!next || timer.due < next.due || (timer.due === next.due && timer.order < next.order)) {
          next = timer;
          nextId = id;
        }
      }
      if (next === null || nextId === null) break;
      this.timers.delete(nextId);
      this.current = next.due;
      next.callback();
    }
    this.current = target;
  }

  pendingTimers(): number {
    return this.timers.size;
  }
}
