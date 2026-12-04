/**
 * Lets one thing happen at most once per UTC hour in this process, such as an alert that would
 * otherwise repeat on every failed call. In memory only: each process (every API instance and
 * the worker) keeps its own hour, which is fine for a Sentry message that Sentry groups anyway.
 */
export class OncePerUtcHour {
  private lastHour: string | null = null;

  /**
   * @param now - The current time.
   * @returns True the first time it is called in `now`'s UTC hour, false after that until the
   *   hour changes. A time earlier than the last claim's hour also returns true.
   */
  claim(now: Date): boolean {
    const hour = now.toISOString().slice(0, 13);
    if (hour === this.lastHour) return false;
    this.lastHour = hour;
    return true;
  }
}
