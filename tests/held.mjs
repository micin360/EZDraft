// Loaded by tests/run.mjs before every suite (node --import): when the runner asks (a suite printed its closing
// line but did not exit, or it timed out), it answers what keeps this process running – the kinds of Node's
// active resources ("Timeout ×2", "MessagePort", …). The IPC channel itself never keeps the process alive, and
// a process whose event loop is blocked never answers (the runner says so).
if (process.channel) {
  process.on('message', (m) => {
    if (m !== 'ezdraft:held') return;
    const counts = new Map();
    for (const r of process.getActiveResourcesInfo()) counts.set(r, (counts.get(r) ?? 0) + 1);
    // stdout and stderr (pipes to the runner, or a terminal) are listed once written to, yet never keep a process alive.
    for (const k of ['PipeWrap', 'TTYWrap']) if (counts.has(k)) counts.set(k, Math.max(0, counts.get(k) - 2));
    process.send({ held: [...counts].filter(([, n]) => n > 0).map(([r, n]) => (n > 1 ? `${r} ×${n}` : r)) });
  });
  process.channel.unref();
}
