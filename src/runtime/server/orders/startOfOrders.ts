const DAY = /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d))?$/;

/** The moment from which orders go to brickfox, as the settings name it; a day alone begins at midnight UTC. */
export function startOfOrders(setting: string): Date {
  const start = new Date(setting.trim());
  if (!DAY.test(setting.trim()) || Number.isNaN(start.getTime())) {
    throw new Error('The setting Orders from is no date. Write it as 2027-01-15, or 2027-01-15T08:00+01:00 for an hour of that day.');
  }
  return start;
}
