// @ts-check

/**
 * Keeps the review queue short: once as many Vigilante pull requests are open as the user allows,
 * the worker finishes fixes that already have one and starts no new ones until some are reviewed.
 */

/** An idle worker asks GitHub at most this often; a review that frees a place is noticed within a minute. */
const CHECK_INTERVAL_MS = 60_000;

/**
 * @param {{ max: number, countOpen: () => Promise<number>, onFull: (open: number) => Promise<void>, now?: () => number }} options
 *   onFull is called once each time the queue fills up.
 * @returns {{ isFull: () => Promise<boolean>, refresh: () => void }} refresh: this worker may have opened a pull request, so the last count no longer holds.
 */
export function createOpenPrLimit({ max, countOpen, onFull, now = Date.now }) {
  let checkedAt = -Infinity;
  let full = false;
  return {
    async isFull() {
      if (now() - checkedAt < CHECK_INTERVAL_MS) return full;
      const open = await countOpen();
      checkedAt = now();
      const wasFull = full;
      full = open >= max;
      if (full && !wasFull) await onFull(open);
      return full;
    },
    refresh() {
      checkedAt = -Infinity;
    }
  };
}
