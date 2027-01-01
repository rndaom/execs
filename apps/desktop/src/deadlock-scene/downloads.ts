import { createContext, useContext, useSyncExternalStore } from "react";
import {
  type GameBananaInstallProgress,
  type GameBananaMod,
  invokeErrorMessage,
  parseInvokeError,
} from "../lib/bridge";
import type { InstallProgress } from "../lib/gamebanana-browser-ui";
import type { ModInstallResult } from "../lib/mods-ui";

type Listing = Pick<GameBananaMod, "id" | "section">;
export type Download = InstallProgress & { name: string; index: number; count: number };
type Stop = () => Promise<void>;
type Job = {
  row: Download;
  resolve: (result: ModInstallResult) => void;
  stop?: Stop;
  stopping?: Promise<void>;
  registered?: boolean;
  onRegistration?: () => void;
  cancelled: boolean;
};

function matches(a: Listing, b: Listing) {
  return a.id === b.id && a.section === b.section;
}

/** Each turn includes file choices and Undo. The write queue stays free between steps. */
export class DeadlockDownloads {
  private jobs: Job[] = [];
  private active: Job | null = null;
  private tail = Promise.resolve();
  private rows: readonly Download[] = [];
  private listeners = new Set<() => void>();
  private closing = false;

  constructor(private onError: (message: string) => void) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.rows;
  busy = () => this.jobs.length > 0;
  find = (mod: Listing) => this.rows.find((row) => matches(row, mod));

  private publish() {
    this.rows = this.jobs.map(({ row }) => row);
    for (const listener of this.listeners) listener();
  }

  private finish(job: Job, result: ModInstallResult) {
    job.onRegistration?.();
    this.jobs = this.jobs.filter((entry) => entry !== job);
    this.publish();
    job.resolve(result);
  }

  enqueue(mod: Listing & { name?: string }, files: number[], run: () => Promise<ModInstallResult>) {
    if (this.closing || !files.length || this.find(mod)) {
      return Promise.resolve<ModInstallResult>("superseded");
    }
    return new Promise<ModInstallResult>((resolve) => {
      const job: Job = {
        row: {
          id: mod.id,
          section: mod.section,
          name: mod.name ?? "GameBanana mod",
          fileId: files[0],
          index: 0,
          count: files.length,
          downloadedBytes: 0,
          totalBytes: null,
          stage: "queued",
        },
        cancelled: false,
        resolve,
      };
      this.jobs.push(job);
      this.publish();
      this.tail = this.tail.then(async () => {
        if (job.cancelled) return;
        this.active = job;
        let result: ModInstallResult;
        try {
          result = await run();
        } catch (err) {
          result = { failed: invokeErrorMessage(err) };
        }
        this.active = null;
        this.finish(job, result);
      });
    });
  }

  /** A local archive can open the same file picker as a download. */
  importFile(run: () => Promise<void>) {
    if (this.closing || this.busy()) return Promise.resolve();
    const done = this.tail.then(run);
    this.tail = done.catch(() => {});
    return done;
  }

  get cancelled() {
    return this.active?.cancelled ?? false;
  }

  file(fileId: number, index: number) {
    const job = this.active;
    if (!job || job.cancelled) return;
    job.stop = undefined;
    job.registered = false;
    job.row = { ...job.row, fileId, index, stage: "queued", downloadedBytes: 0, totalBytes: null };
    this.publish();
  }

  phase(stage: "downloading" | "installing" | "choosing", stop?: Stop) {
    const job = this.active;
    if (!job || job.cancelled) return;
    job.stop = stop;
    job.row = { ...job.row, stage };
    this.publish();
  }

  progress = (progress: GameBananaInstallProgress) => {
    const job = this.active;
    if (
      !job?.stop ||
      job.row.stage === "choosing" ||
      !matches(job.row, progress) ||
      job.row.fileId !== progress.fileId
    )
      return;
    job.registered = true;
    job.onRegistration?.();
    job.onRegistration = undefined;
    if (job.cancelled && progress.stage !== "installing") return;
    job.row = { ...job.row, ...progress };
    if (progress.stage === "installing") job.stop = undefined;
    this.publish();
  };

  private stop(job: Job) {
    job.stopping ??= this.cancelJob(job);
    return job.stopping;
  }

  private async cancelJob(job: Job) {
    job.cancelled = true;
    if (this.active !== job) {
      this.finish(job, "superseded");
      return;
    }
    const before = job.row;
    if (before.stage !== "installing") {
      job.row = { ...before, stage: "stopping" };
      this.publish();
    }
    const early = before.stage === "downloading" && !job.registered;
    try {
      try {
        await job.stop?.();
      } catch (err) {
        // Cancel can reach the native command before it has taken its slot.
        // Retry once when this file starts, unless it has already finished.
        if (!early || parseInvokeError(err).code !== "DownloadFinished") throw err;
        if (this.active !== job) return;
        if (!job.registered) {
          await new Promise<void>((resolve) => {
            job.onRegistration = resolve;
          });
        }
        if (this.active === job) await job.stop?.();
      }
    } catch (err) {
      if (this.active !== job) return;
      if (parseInvokeError(err).code === "DownloadFinished") {
        job.row = { ...before, stage: "installing" };
        this.publish();
        return;
      }
      job.cancelled = false;
      job.stopping = undefined;
      job.row = before;
      this.publish();
      throw err;
    }
  }

  cancel = (mod: Listing) => {
    const job = this.jobs.find(({ row }) => matches(row, mod));
    if (job) void this.stop(job).catch((err) => this.onError(invokeErrorMessage(err)));
  };

  stopAll = async () => {
    this.closing = true;
    try {
      const active = this.active;
      for (const job of this.jobs) {
        if (job !== active) void this.stop(job);
      }
      if (active) {
        await this.stop(active);
        // The cancel command acknowledges a request. Only the install's return
        // means its temporary files are gone and any final write has finished.
        await this.tail;
      }
    } finally {
      this.closing = false;
    }
  };
}

export const DownloadsContext = createContext<DeadlockDownloads | null>(null);

const noSubscription = () => () => {};
export function useDownloadsBusy() {
  const queue = useContext(DownloadsContext);
  return useSyncExternalStore(queue?.subscribe ?? noSubscription, () => queue?.busy() ?? false);
}

export function useDownload(mod?: Listing) {
  const queue = useContext(DownloadsContext);
  return useSyncExternalStore(queue?.subscribe ?? noSubscription, () => mod && queue?.find(mod));
}
