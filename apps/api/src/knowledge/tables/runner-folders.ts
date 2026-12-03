import { readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Every runner folder's name starts with this, then the owning API process's pid and `-`. */
const RUNNER_FOLDER_PREFIX = 'acx-sqlrun-';

/** Reads the owning pid back out of a runner folder name. */
const OWNER_PID = /^acx-sqlrun-(\d+)-/;

/**
 * The `mkdtemp` prefix for a runner folder owned by this process. The pid in the name is what
 * lets a later API process tell a stranded folder from a live one.
 *
 * @returns An absolute path prefix in the OS temp folder.
 */
export function runnerFolderPrefix(): string {
  return join(tmpdir(), `${RUNNER_FOLDER_PREFIX}${process.pid}-`);
}

/** True unless the kernel says no process has this pid. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the pid exists but belongs to someone else: alive, so keep its folder.
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * Removes runner folders whose owning API process is gone: an API that crashed or was killed
 * could not clean up, and a folder may still hold a job's CSV. Called once when the pool
 * starts. A folder whose pid has since been reused by another process is kept until that
 * process ends, which errs toward not deleting a live folder.
 *
 * @returns The folders removed (absolute paths).
 */
export async function sweepStaleRunnerFolders(): Promise<string[]> {
  const removed: string[] = [];
  for (const name of await readdir(tmpdir())) {
    const owner = OWNER_PID.exec(name);
    if (!owner || isAlive(Number(owner[1]))) continue;
    const path = join(tmpdir(), name);
    await rm(path, { recursive: true, force: true });
    removed.push(path);
  }
  return removed;
}
