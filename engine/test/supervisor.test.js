// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createOpenPrLimit } from "../src/worker/openPrLimit.js";
import { createSupervisor } from "../src/worker/supervisor.js";

/** A supervisor over fake worker processes and a clock the test moves. */
function setup() {
  const state = { now: 0, jobs: /** @type {Array<{ id: string, repo: string }>} */ ([]) };
  /** @type {Array<{ jobId: string, workerId: string, exit: (code: number|null) => Promise<void>, stopped: boolean }>} */
  const started = [];
  const supervisor = createSupervisor({
    workerId: "vps",
    listJobs: async () => state.jobs,
    startWorker: ({ jobId, workerId }) => {
      /** @type {(code: number|null) => void} */
      let resolve = () => {};
      const exited = new Promise((done) => (resolve = done));
      const worker = {
        jobId, workerId, stopped: false,
        exit: async (/** @type {number|null} */ code) => {
          resolve(code);
          await exited;
        }
      };
      started.push(worker);
      return {
        exited,
        stop: () => {
          worker.stopped = true;
          resolve(0);
        }
      };
    },
    now: () => state.now,
    log: () => {}
  });
  return { state, started, supervisor };
}

describe("worker/supervisor", () => {
  it("runs one worker per repository, named after it", async () => {
    const { state, started, supervisor } = setup();
    state.jobs = [{ id: "1", repo: "Me/App" }, { id: "2", repo: "me/shop" }, { id: "3", repo: "me/app" }];
    await supervisor.tick();
    await supervisor.tick();
    assert.deepEqual(started.map((w) => [w.jobId, w.workerId]), [["1", "vps-me__app"], ["2", "vps-me__shop"]]);
  });

  it("starts the next job of a repository as soon as the last one left", async () => {
    const { state, started, supervisor } = setup();
    state.jobs = [{ id: "1", repo: "me/app" }];
    await supervisor.tick();
    await started[0].exit(1);
    state.jobs = [{ id: "3", repo: "me/app" }];
    await supervisor.tick();
    assert.deepEqual(started.map((w) => w.jobId), ["1", "3"]);
  });

  it("restarts a worker that keeps crashing more and more slowly, at most every five minutes", async () => {
    const { state, started, supervisor } = setup();
    state.jobs = [{ id: "1", repo: "me/app" }];
    /** @type {number[]} */
    const waits = [];
    for (let crash = 0; crash < 8; crash += 1) {
      const before = started.length;
      const from = state.now;
      while (started.length === before) {
        await supervisor.tick();
        if (started.length === before) state.now += 1000;
      }
      waits.push(state.now - from);
      await started.at(-1)?.exit(null);
    }
    assert.deepEqual(waits, [0, 5000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000]);
  });

  it("asks every worker to finish and waits for them", async () => {
    const { state, started, supervisor } = setup();
    state.jobs = [{ id: "1", repo: "me/app" }, { id: "2", repo: "me/shop" }];
    await supervisor.tick();
    await supervisor.stop();
    assert.ok(started.every((worker) => worker.stopped));
  });
});

describe("worker/openPrLimit", () => {
  it("asks GitHub at most once a minute and tells once each time the queue fills up", async () => {
    let time = 0;
    let open = 9;
    let asked = 0;
    /** @type {number[]} */
    const full = [];
    const limit = createOpenPrLimit({
      max: 10,
      countOpen: async () => {
        asked += 1;
        return open;
      },
      onFull: async (count) => {
        full.push(count);
      },
      now: () => time
    });
    assert.equal(await limit.isFull(), false);
    open = 10;
    assert.equal(await limit.isFull(), false, "the last answer is still fresh");
    assert.equal(asked, 1);
    for (const [at, count, expected] of /** @type {const} */ ([[60_000, 10, true], [120_000, 11, true], [180_000, 8, false], [240_000, 10, true]])) {
      time = at;
      open = count;
      assert.equal(await limit.isFull(), expected, String(at));
    }
    assert.deepEqual(full, [10, 10]);
    open = 3;
    assert.equal(await limit.isFull(), true);
    limit.refresh();
    assert.equal(await limit.isFull(), false, "asks again after this worker finished a fix");
  });
});
