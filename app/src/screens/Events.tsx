import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { FamilyEvent, Member } from '../api';
import { DateField } from '../DateField';
import { clock, dayMonth, daysUntil, fromKey, monthShort, nextBirthday, toKey, whenText } from '../dates';
import { useLive, useSession } from '../session';
import { color, font } from '../theme';
import { Button, confirm, Empty, Field, Header, Icon, IconButton, Sheet } from '../ui';
import { sendText } from '../whatsapp';

type Entry = { key: string; date: Date; event?: FamilyEvent; birthday?: Member };

export function EventsScreen() {
  const { api, me, members, member, toast } = useSession();
  const [events, setEvents] = useState<FamilyEvent[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [place, setPlace] = useState('');
  const [date, setDate] = useState<Date | null>(null);
  const [time, setTime] = useState<Date | null>(null);
  const [busy, setBusy] = useState(false);

  useLive(['events'], () => {
    api.get<{ events: FamilyEvent[] }>('/api/events').then((result) => setEvents(result.events)).catch((error) => toast(error.message));
  });

  const _entries = useMemo<Entry[]>(() => {
    const _list: Entry[] = (events ?? []).map((event) => ({ key: `e${event.id}`, date: fromKey(event.date), event }));
    for (const _one of members) {
      if (_one.birthday) _list.push({ key: `b${_one.id}`, date: nextBirthday(_one.birthday), birthday: _one });
    }
    return _list.filter((entry) => daysUntil(entry.date) >= 0).sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [events, members]);

  const save = async () => {
    if (!date) return toast('Pick a date.');
    setBusy(true);
    try {
      const _time = time && `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`;
      await api.post('/api/events', { title, place, date: toKey(date), time: _time });
      setAdding(false);
      setTitle('');
      setPlace('');
      setDate(null);
      setTime(null);
    } catch (error) {
      toast((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const shareEvent = (event: FamilyEvent) => {
    const _when = `${dayMonth(fromKey(event.date))}${event.time ? `, ${clock(event.time)}` : ''}`;
    sendText([event.title, _when, event.place].filter(Boolean).join('\n')).catch(() => toast('WhatsApp did not open.'));
  };

  return (
    <View style={{ flex: 1 }}>
      <Header title="Events" right={<Button icon="add" label="Add" onPress={() => setAdding(true)} style={{ minHeight: 44 }} />} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 8 }}>
        {events && !_entries.length && (
          <Empty icon="calendar-outline" title="Nothing planned yet"
            body="Add a dawat, trip or wedding. Birthdays show up once cousins add theirs under Family." />
        )}
        {_entries.map(({ key, date: day, event, birthday }) => (
          <View key={key} style={styles.row}>
            <View style={[styles.day, birthday && { backgroundColor: color.marigold }]}>
              <Text style={[styles.dayNumber, birthday && { color: color.ink }]}>{day.getDate()}</Text>
              <Text style={[styles.dayMonth, birthday && { color: color.ink }]}>{monthShort(day)}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{birthday ? `${birthday.id === me.id ? 'Your' : `${birthday.name}'s`} birthday` : event!.title}</Text>
              <Text style={styles.info}>
                {[whenText(day), event?.time && clock(event.time), event?.place].filter(Boolean).join(' · ')}
              </Text>
              {event && <Text style={styles.info}>Added by {event.userId === me.id ? 'you' : member(event.userId)?.name}</Text>}
            </View>
            {birthday && <Icon name="gift" size={22} color={color.ink} style={{ marginRight: 11 }} />}
            {event && <IconButton icon="logo-whatsapp" label={`Share ${event.title} to WhatsApp`} tint={color.whatsapp} onPress={() => shareEvent(event)} />}
            {event && (event.userId === me.id || me.isAdmin) && (
              <IconButton icon="trash-outline" label={`Delete ${event.title}`} tint={color.quiet} size={20}
                onPress={() => confirm(`Delete ${event.title}?`, 'It goes away for everyone.', 'Delete', () => {
                  api.remove(`/api/events/${event.id}`).catch((error) => toast(error.message));
                })} />
            )}
          </View>
        ))}
      </ScrollView>
      <Sheet open={adding} onClose={() => setAdding(false)} title="New event">
        <ScrollView keyboardShouldPersistTaps="handled">
          <Field label="What is it?" value={title} onChangeText={setTitle} placeholder="Dawat at Nano's house" maxLength={80} />
          <DateField label="Date" mode="date" value={date} shown={date ? dayMonth(date) : 'Pick a date'} onChange={setDate} minimumDate={new Date()} />
          <DateField label="Time (optional)" mode="time" value={time} shown={time ? clock(time.getTime()) : 'All day'} onChange={setTime} />
          <Field label="Place (optional)" value={place} onChangeText={setPlace} maxLength={120} />
          <Button label="Add event" onPress={save} busy={busy} disabled={!title.trim() || !date} />
        </ScrollView>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderColor: color.line },
  day: { width: 54, height: 58, borderRadius: 14, backgroundColor: color.peacock, alignItems: 'center', justifyContent: 'center' },
  dayNumber: { fontFamily: font.display, fontSize: 23, lineHeight: 28, color: '#fff' },
  dayMonth: { fontSize: 13, lineHeight: 16, color: '#fff' },
  name: { fontFamily: font.strong, fontSize: 18, lineHeight: 25, color: color.ink },
  info: { fontSize: 14, lineHeight: 20, color: color.quiet },
});
