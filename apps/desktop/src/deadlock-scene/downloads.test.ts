import { expect, it, vi } from "vitest";
import { DeadlockDownloads } from "./downloads";

const mod = { id: 12, section: "mod", name: "New icons" } as const;
const event = {
  ...mod,
  fileId: 24,
  downloadedBytes: 10,
  totalBytes: 100,
  stage: "downloading",
} as const;

function transfer() {
  const error = vi.fn();
  const queue = new DeadlockDownloads(error);
  const stop = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  let finish = () => {};
  const job = queue.enqueue(mod, [23, 24], async () => {
    queue.file(23, 0);
    queue.phase("downloading", vi.fn());
    queue.file(24, 1);
    queue.phase("downloading", stop);
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return "superseded";
  });
  return { queue, error, stop, job, finish: () => finish() };
}

it("tracks the active file, ignores old events and stops only its own transfer", async () => {
  const { queue, stop, job, finish } = transfer();
  const duplicate = vi.fn();
  await expect(queue.enqueue(mod, [23], duplicate)).resolves.toBe("superseded");
  expect(duplicate).not.toHaveBeenCalled();
  expect(queue.snapshot()).toHaveLength(1);
  queue.progress({ ...event, fileId: 23, stage: "installing" });
  queue.progress({ ...event, section: "sound", stage: "installing" });
  expect(queue.find(mod)).toMatchObject({ fileId: 24, index: 1, count: 2, downloadedBytes: 0 });
  queue.progress({ ...event, stage: "extracting" });
  expect(queue.find(mod)?.stage).toBe("extracting");
  queue.cancel(mod);
  queue.cancel(mod);
  expect(stop).toHaveBeenCalledOnce();
  expect(queue.find(mod)?.stage).toBe("stopping");
  finish();
  await job;
  expect(queue.busy()).toBe(false);
});

it("retries an early cancel when the matching native transfer starts", async () => {
  const { queue, stop, finish, error } = transfer();
  stop.mockRejectedValueOnce({ code: "DownloadFinished", message: "No download." });
  await Promise.resolve();
  const closed = queue.stopAll();
  await Promise.resolve();
  queue.progress({ ...event, fileId: 23 });
  expect(stop).toHaveBeenCalledOnce();
  queue.progress(event);
  await Promise.resolve();
  expect(stop).toHaveBeenCalledTimes(2);
  expect(queue.find(mod)?.stage).toBe("stopping");
  finish();
  await closed;
  expect(error).not.toHaveBeenCalled();
  expect(queue.busy()).toBe(false);
});

it("allows another cancel after a failed stop", async () => {
  const { queue, stop, job, finish } = transfer();
  stop.mockRejectedValueOnce(new Error("Connection lost"));
  await Promise.resolve();
  await expect(queue.stopAll()).rejects.toThrow("Connection lost");
  expect(queue.find(mod)?.stage).toBe("downloading");
  queue.cancel(mod);
  expect(stop).toHaveBeenCalledTimes(2);
  finish();
  await job;
});
