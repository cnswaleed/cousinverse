const REMIND_HOUR = 9;

const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** What to announce on a given day. 29 February birthdays move to 28 February in other years. */
export function remindersFor(db, today) {
  const _key = dayKey(today);
  const _tomorrow = new Date(today);
  _tomorrow.setDate(_tomorrow.getDate() + 1);
  const _days = [_key.slice(5)];
  if (_key.endsWith('-02-28') && !dayKey(_tomorrow).endsWith('-02-29')) _days.push('02-29');

  const _list = [];
  for (const _user of db.all('SELECT * FROM users WHERE birthday IS NOT NULL')) {
    if (_days.includes(_user.birthday.slice(5))) {
      _list.push({ skipUser: _user.id, title: `${_user.name}'s birthday is today`, body: 'Say it on the walkie!', tab: 'walkie' });
    }
  }
  for (const _event of db.all('SELECT * FROM events WHERE date IN (?, ?)', _key, dayKey(_tomorrow))) {
    const _when = _event.date === _key ? 'Today' : 'Tomorrow';
    const _details = [_when + (_event.time ? ` at ${_event.time}` : ''), _event.place].filter(Boolean).join(', ');
    _list.push({ title: _event.title, body: _details, tab: 'events' });
  }
  return _list;
}

export function startReminders(db, push) {
  const _check = async () => {
    const _now = new Date();
    const _key = dayKey(_now);
    if (_now.getHours() < REMIND_HOUR || db.getSetting('reminded_on') === _key) return;
    db.setSetting('reminded_on', _key);
    await db.flush();
    const _sent = [];
    for (const _reminder of remindersFor(db, _now)) {
      for (const _device of db.all('SELECT * FROM devices')) {
        if (_device.user_id !== _reminder.skipUser) _sent.push(push.notify(_device, _reminder.title, _reminder.body, _reminder.tab));
      }
    }
    await Promise.all(_sent);
  };
  const _quietly = () => _check().catch((error) => console.error(`[reminders] ${error.message}`));
  _quietly();
  const _timer = setInterval(_quietly, 60_000);
  _timer.unref();
  return { check: _check, stop: () => clearInterval(_timer) };
}
