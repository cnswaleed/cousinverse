const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: number) => String(n).padStart(2, '0');

export const toKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export function fromKey(key: string) {
  const [_y, _m, _d] = key.split('-').map(Number);
  return new Date(_y, _m - 1, _d);
}
export const dayMonth = (date: Date) => `${date.getDate()} ${MONTHS[date.getMonth()]}`;
export const monthShort = (date: Date) => MONTHS[date.getMonth()].slice(0, 3);

export function clock(value: number | string | null) {
  if (value === null) return '';
  const [_h, _m] = typeof value === 'string'
    ? value.split(':').map(Number)
    : [new Date(value).getHours(), new Date(value).getMinutes()];
  return `${_h % 12 || 12}:${pad(_m)} ${_h < 12 ? 'AM' : 'PM'}`;
}
export const minutesClock = (minutes: number) => clock(`${Math.floor(minutes / 60)}:${minutes % 60}`);

export function daysUntil(date: Date) {
  const _today = fromKey(toKey(new Date()));
  return Math.round((date.getTime() - _today.getTime()) / 86_400_000);
}
export function whenText(date: Date) {
  const _days = daysUntil(date);
  if (_days === 0) return 'Today';
  if (_days === 1) return 'Tomorrow';
  if (_days > 1 && _days < 7) return DAYS[date.getDay()];
  return `In ${_days} days`;
}
export function agoDay(at: number) {
  const _days = -daysUntil(fromKey(toKey(new Date(at))));
  return _days <= 0 ? 'Today' : _days === 1 ? 'Yesterday' : dayMonth(new Date(at));
}

/** The next birthday from today on. 29 February falls on 28 February in other years. */
export function nextBirthday(birthday: string) {
  const [, _m, _d] = birthday.split('-').map(Number);
  const _year = new Date().getFullYear();
  for (const _y of [_year, _year + 1]) {
    const _leap = new Date(_y, 1, 29).getMonth() === 1;
    const _date = new Date(_y, _m - 1, _m === 2 && _d === 29 && !_leap ? 28 : _d);
    if (daysUntil(_date) >= 0) return _date;
  }
  return new Date(_year + 1, _m - 1, _d);
}
export function talkLength(ms: number) {
  const _seconds = Math.max(1, Math.round(ms / 1000));
  return `${Math.floor(_seconds / 60)}:${pad(_seconds % 60)}`;
}
