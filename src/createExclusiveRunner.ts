/**
 * Runs one task at a time. A task that is started while another one is still
 * running is refused, not queued: the result is false, and it never runs.
 *
 * React state alone cannot do this for a button, because a second press can come
 * before the render that disables it.
 */
export default function createExclusiveRunner(): (
  task: () => Promise<void>,
) => Promise<boolean> {
  let isRunning = false;

  return async (task) => {
    if (isRunning) {
      return false;
    }
    isRunning = true;
    try {
      await task();
    } finally {
      isRunning = false;
    }
    return true;
  };
}
