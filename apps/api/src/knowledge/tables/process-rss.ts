import { readFileSync } from 'node:fs';

/**
 * Reads another process's resident memory from `/proc/<pid>/status` (`VmRSS`). Synchronous on
 * purpose: `/proc` reads never block on disk, and keeping them off libuv's thread pool means
 * a busy pool cannot delay the memory watchdog.
 *
 * @param pid - The process to measure.
 * @returns Its resident set size in bytes, or null when it cannot be read (the process has
 *   exited, or the platform has no `/proc`).
 */
export function readProcessRss(pid: number): number | null {
  try {
    const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return match ? Number(match[1]) * 1024 : null;
  } catch {
    // The process exited between the check and the read, or this is not Linux. The caller
    // treats "unknown" as "no reading this tick"; exit is reported by the child's own event.
    return null;
  }
}
