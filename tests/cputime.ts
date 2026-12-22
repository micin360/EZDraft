// Time the suite's own thread has spent computing, in milliseconds (#363). Not a suite (no -test suffix).
//
// Unlike the clock it does not grow while other processes (suites running alongside, other programs)
// compete for the processor, so a limit on how much work a computation takes stays the same limit on
// a busy machine. Use it for "pure computation is fast / nothing quadratic" checks; a check of waiting
// or latency (timers, deadlines) still needs the clock.
// Limits: only this thread's work counts (not other threads: parallel GC, the thread pool – use it for
// synchronous computation only), and Windows counts it in scheduler ticks of ~16 ms – for a limit
// under ~200 ms measure several runs and divide.
export function cpuMs(): number {
  const p = process as unknown as { threadCpuUsage?: () => { user: number; system: number } };
  // The main thread only (Node 23.9+); older Node: the whole process, which can only count more.
  const u = typeof p.threadCpuUsage === 'function' ? p.threadCpuUsage() : process.cpuUsage();
  return (u.user + u.system) / 1000;
}
