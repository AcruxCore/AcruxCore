/**
 * The first instant of `now`'s calendar month in UTC: the free plan's answer count restarts here
 * for every team at once, whatever the team's or the server's time zone.
 *
 * @param now - The moment to take the month of.
 * @returns Midnight UTC on the 1st of that month.
 */
export function utcMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
