// Time estimates (spec/09 §9.3). The model gives hours per level; code adds them up, turns them
// into a calendar estimate from the learner's own minutes, and checks the deadline.

export interface CourseEstimate {
  /** Hours for the levels from the starting level onward. */
  hours: number;
  weeklyMinutes: number;
  /** Whole weeks needed at that pace. */
  weeks: number;
  /** YYYY-MM-DD, counted from today. */
  finishDate: string;
  deadline: string | null;
  /** null when there is no deadline. */
  fitsDeadline: boolean | null;
  /** How many of the hours fit before the deadline, when it doesn't fit. */
  hoursBeforeDeadline: number | null;
}

const DAY_MS = 86_400_000;
const parseDay = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const formatDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function isCalendarDate(text: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(parseDay(text)) && formatDay(parseDay(text)) === text;
}

export function estimateCourse(
  levels: { levelKey: string; order: number; estHours: number }[],
  startLevelKey: string,
  opts: { weeklyMinutes: number; deadline: string | null; today: string },
): CourseEstimate {
  const ordered = [...levels].sort((a, b) => a.order - b.order);
  const startOrder = ordered.find((l) => l.levelKey === startLevelKey)?.order ?? ordered[0]?.order ?? 0;
  const hours = ordered.filter((l) => l.order >= startOrder).reduce((sum, l) => sum + l.estHours, 0);
  const weeklyMinutes = Math.max(1, opts.weeklyMinutes);
  const days = Math.ceil(((hours * 60) / weeklyMinutes) * 7);
  const today = parseDay(opts.today);
  const base = { hours: Math.round(hours * 10) / 10, weeklyMinutes, weeks: Math.ceil(days / 7), finishDate: formatDay(today + days * DAY_MS) };

  if (!opts.deadline || !isCalendarDate(opts.deadline)) return { ...base, deadline: null, fitsDeadline: null, hoursBeforeDeadline: null };
  const daysLeft = Math.max(0, Math.round((parseDay(opts.deadline) - today) / DAY_MS));
  const fits = days <= daysLeft;
  return {
    ...base,
    deadline: opts.deadline,
    fitsDeadline: fits,
    hoursBeforeDeadline: fits ? null : Math.round(((daysLeft / 7) * weeklyMinutes) / 6) / 10,
  };
}
