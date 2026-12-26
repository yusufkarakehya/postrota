const LOCALE = 'tr-TR';
/** Times are stored and sent in UTC. Only what is shown uses the zone of the reader. */
export const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const dateTime = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });
const precise = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'medium' });
const shortDay = new Intl.DateTimeFormat(LOCALE, {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const longDay = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'full', timeZone: 'UTC' });
const month = new Intl.DateTimeFormat(LOCALE, { month: 'short', year: '2-digit', timeZone: 'UTC' });
const number = new Intl.NumberFormat(LOCALE);
const compact = new Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 1 });
const relative = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' });

const NONE = '—';
type Time = string | Date | null | undefined;

export const formatDate = (value: Time) => (value ? dateTime.format(new Date(value)) : NONE);
export const formatPrecise = (value: Time) => (value ? precise.format(new Date(value)) : NONE);
/** For plain dates such as 2026-12-26, which belong to no zone. */
export const formatDay = (day: string) => shortDay.format(new Date(day));
export const formatLongDay = (day: string) => longDay.format(new Date(day));
export const formatMonth = (day: string) => month.format(new Date(`${day.slice(0, 7)}-01`));
export const formatNumber = (value: number | null | undefined) =>
  value == null ? NONE : number.format(value);
export const formatCompact = (value: number) => compact.format(value);
export const formatPercent = (value: number | null | undefined) =>
  value == null ? NONE : percent.format(value);

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
];
export function formatRelative(value: Time): string {
  if (!value) return NONE;
  const seconds = (new Date(value).getTime() - Date.now()) / 1000;
  const [unit, size] = UNITS.find(([, length]) => Math.abs(seconds) >= length) ?? ['second', 1];
  return relative.format(Math.round(seconds / size), unit);
}

export const formatBytes = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${number.format(Math.ceil(bytes / 1024))} KB`
    : `${number.format(Math.round(bytes / 104_857.6) / 10)} MB`;
