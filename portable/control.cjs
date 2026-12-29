// A Windows process cannot receive POSIX SIGTERM via child.kill().
// The private IPC pipe also closes if the launcher disappears.
if (require('node:worker_threads').isMainThread && process.channel) {
  process.once('disconnect', () => {
    if (!process.emit('SIGTERM')) process.exit(1);
  });
  process.channel.unref();
}
