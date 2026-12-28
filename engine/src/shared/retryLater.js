// @ts-check

/** Something outside is not ready: nothing is wrong with the fix, and the same step should be tried again later. */
export class RetryLater extends Error {
  /**
   * @param {string} reason Short code for the event log, for example "analysis_timeout".
   * @param {string} message
   */
  constructor(reason, message) {
    super(message);
    this.name = "RetryLater";
    this.reason = reason;
  }
}
