import * as Clipboard from 'expo-clipboard';
import React, { useEffect, useState } from 'react';
import { AppState, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import WalkieEngine from '../../modules/walkie-engine';
import type { Family, Me, Member } from '../api';
import { DateField } from '../DateField';
import { dayMonth, fromKey, minutesClock, toKey } from '../dates';
import { useSession } from '../session';
import { color, font } from '../theme';
import { Avatar, Button, confirm, Field, Header, Icon, IconButton, type IconName, Sheet } from '../ui';
import { inviteText, sendText } from '../whatsapp';

const QUIET = { quietFrom: 23 * 60, quietTo: 7 * 60 };
const atMinutes = (minutes: number) => new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60);

function Row({ icon, title, body, right, onPress }: {
  icon: IconName; title: string; body?: string; right?: React.ReactNode; onPress?: () => void;
}) {
  return (
    <Pressable disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}>
      <Icon name={icon} size={22} color={color.peacock} />
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle}>{title}</Text>
        {!!body && <Text style={styles.rowBody}>{body}</Text>}
      </View>
      {right ?? (onPress && <Icon name="chevron-forward" size={18} color={color.quiet} />)}
    </Pressable>
  );
}

/** An iPhone allows notifications only for a web app that sits on its Home Screen. */
function WebChecks() {
  const { walkie, toast } = useSession();
  const _iphone = /iPhone|iPad/.test(navigator.userAgent);
  const _installed = window.matchMedia('(display-mode: standalone)').matches;
  const allow = async () => {
    if (_iphone && !_installed) return toast('Add The Cousinverse to your Home Screen first.');
    const _ok = await WalkieEngine.askNotifications().catch(() => false);
    toast(_ok ? 'Notifications are on.' : 'Notifications are blocked. Allow them in your phone settings.');
  };
  return (
    <View style={styles.block}>
      {_iphone && (
        <Row icon={_installed ? 'checkmark-circle' : 'share-outline'} title="Home Screen"
          body={_installed ? 'The Cousinverse is on your Home Screen.'
            : 'In Safari tap Share, then Add to Home Screen. Open it from there and sign in.'} />
      )}
      <Row icon={walkie.pushReady ? 'checkmark-circle' : 'notifications-outline'} title="Notifications"
        body={walkie.pushReady ? 'You get a notification when a cousin talks and this is closed.' : 'Tap to be told when a cousin talks and this is closed.'}
        onPress={walkie.pushReady ? undefined : () => void allow()} />
    </View>
  );
}

/** Many phones stop closed apps unless the owner allows them. This says what is still missing. */
export function PhoneChecks() {
  const { walkie, toast } = useSession();
  const [setup, setSetup] = useState(() => WalkieEngine.phoneSetup());
  useEffect(() => {
    const _watch = AppState.addEventListener('change', (state) => state === 'active' && setSetup(WalkieEngine.phoneSetup()));
    return () => _watch.remove();
  }, []);
  const _android = Platform.OS === 'android';
  if (Platform.OS === 'web') return <WebChecks />;
  return (
    <View style={styles.block}>
      <Row icon={walkie.pushReady ? 'checkmark-circle' : 'alert-circle'} title="Wake-up signal"
        body={walkie.pushReady ? 'Cousins can reach this phone when the app is closed.'
          : 'Not ready. This phone hears talks only while the app is open.'} />
      {_android && (
        <Row icon={setup.batteryFree ? 'checkmark-circle' : 'battery-half'} title="Battery"
          body={setup.batteryFree ? 'Battery saving does not stop the walkie.' : 'Tap and choose Allow, so battery saving does not stop the walkie.'}
          onPress={setup.batteryFree ? undefined : () => { if (!WalkieEngine.openBatterySettings()) toast('Open Settings, Apps, The Cousinverse, Battery.'); }} />
      )}
      {_android && setup.needsAutostart && (
        <Row icon="rocket-outline" title="Autostart" body={`${setup.maker} phones need this. Tap and switch on The Cousinverse.`}
          onPress={() => { if (!WalkieEngine.openAutostartSettings()) toast('Search for Autostart in your phone settings.'); }} />
      )}
    </View>
  );
}

export function FamilyScreen() {
  const { api, me, family, members, loud, setLoud, setMe, setFamily, signOut, toast } = useSession();
  const [sheet, setSheet] = useState<'profile' | 'password' | 'link' | null>(null);
  const [person, setPerson] = useState<Member | null>(null);
  const [name, setName] = useState(me.name);
  const [birthday, setBirthday] = useState<Date | null>(null);
  const [link, setLink] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);

  const attempt = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await work();
      if (done) toast(done);
      return true;
    } catch (error) {
      toast((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const patchMe = (changes: Partial<Me>) => api.patch<{ me: Me }>('/api/me', changes).then((result) => setMe(result.me));
  const patchFamily = (changes: object) => api.patch<{ family: Family }>('/api/family', changes).then((result) => setFamily(result.family));
  const _quiet = me.quietFrom !== null && me.quietTo !== null;

  return (
    <View style={{ flex: 1 }}>
      <Header title="Family" />
      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 4, paddingBottom: 40 }}>
        <View style={styles.invite}>
          <Text style={styles.inviteLabel}>Invite code</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={`Copy invite code ${family.inviteCode}`}
            onPress={() => Clipboard.setStringAsync(family.inviteCode).then(() => toast('Code copied.'))}>
            <Text style={styles.code}>{family.inviteCode}</Text>
          </Pressable>
          <Button kind="whatsapp" icon="logo-whatsapp" label="Invite on WhatsApp"
            onPress={() => sendText(inviteText(family)).catch(() => toast('WhatsApp did not open.'))} />
        </View>

        <Text style={styles.section}>Cousins ({members.length})</Text>
        <View style={styles.block}>
          {members.map((one) => (
            <View key={one.id} style={styles.row}>
              <Avatar member={one} size={40} />
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{one.name}{one.id === me.id ? ' (you)' : ''}</Text>
                <Text style={styles.rowBody}>
                  {[one.isAdmin && 'Admin', one.online ? 'In the app now' : one.walkieOn ? 'Walkie on' : 'Walkie off'].filter(Boolean).join(' · ')}
                </Text>
              </View>
              {me.isAdmin && one.id !== me.id && (
                <IconButton icon="ellipsis-vertical" label={`Manage ${one.name}`} tint={color.quiet} size={20} onPress={() => { setNext(''); setPerson(one); }} />
              )}
            </View>
          ))}
        </View>

        <Text style={styles.section}>Hearing the walkie</Text>
        <PhoneChecks />
        <View style={[styles.block, { marginTop: 12 }]}>
          {Platform.OS === 'android' && (
            <Row icon="volume-high-outline" title="Play loud" body="Uses the alarm volume, so a low media volume does not hide a talk."
              right={<Switch accessibilityLabel="Play loud" value={loud} onValueChange={setLoud} trackColor={{ true: color.peacock }} />} />
          )}
          <Row icon="moon-outline" title="Quiet hours"
            body={_quiet ? `Silent from ${minutesClock(me.quietFrom!)} to ${minutesClock(me.quietTo!)}. Talks wait in the list.` : 'Off. Talks play at any hour.'}
            right={
              <Switch accessibilityLabel="Quiet hours" value={_quiet} trackColor={{ true: color.peacock }}
                onValueChange={(value) => void attempt(() => patchMe(value ? QUIET : { quietFrom: null, quietTo: null }))} />
            } />
          {_quiet && (
            <View style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 14, paddingTop: 8 }}>
              {(['quietFrom', 'quietTo'] as const).map((key) => (
                <View key={key} style={{ flex: 1 }}>
                  <DateField label={key === 'quietFrom' ? 'From' : 'To'} mode="time" value={atMinutes(me[key]!)} shown={minutesClock(me[key]!)}
                    onChange={(date) => void attempt(() => patchMe({
                      quietFrom: me.quietFrom, quietTo: me.quietTo, [key]: date.getHours() * 60 + date.getMinutes(),
                    }))} />
                </View>
              ))}
            </View>
          )}
        </View>

        {me.isAdmin && (
          <>
            <Text style={styles.section}>Admin</Text>
            <View style={styles.block}>
              <Row icon="logo-whatsapp" title="WhatsApp group link" body={family.whatsappLink || 'Not added yet'}
                onPress={() => { setLink(family.whatsappLink); setSheet('link'); }} />
              <Row icon="refresh" title="New invite code" body="The old code stops working."
                onPress={() => confirm('Make a new invite code?', 'The old code and link stop working.', 'New code',
                  () => void attempt(() => patchFamily({ newInviteCode: true }), 'New code ready.'))} />
            </View>
          </>
        )}

        <Text style={styles.section}>You</Text>
        <View style={styles.block}>
          <Row icon="person-outline" title="Name and birthday" body={me.birthday ? `Birthday ${dayMonth(fromKey(me.birthday))}` : 'Add your birthday'}
            onPress={() => { setName(me.name); setBirthday(me.birthday ? fromKey(me.birthday) : null); setSheet('profile'); }} />
          <Row icon="key-outline" title="Change password" onPress={() => { setCurrent(''); setNext(''); setSheet('password'); }} />
          <Row icon="log-out-outline" title="Sign out" onPress={() => confirm('Sign out?', 'This phone stops hearing talks.', 'Sign out', () => void signOut())} />
          <Row icon="trash-outline" title="Delete my account" body="Removes your talks, messages, events and photos."
            onPress={() => confirm('Delete your account?', 'Your talks, messages, events and photos are removed for good.', 'Delete account',
              () => void attempt(() => api.remove('/api/me')).then((ok) => { if (ok) void signOut({ tellServer: false }); }))} />
        </View>
      </ScrollView>

      <Sheet open={sheet === 'profile'} onClose={() => setSheet(null)} title="Name and birthday">
        <Field label="Your name" value={name} onChangeText={setName} maxLength={40} />
        <DateField label="Birthday" mode="date" value={birthday} shown={birthday ? `${dayMonth(birthday)} ${birthday.getFullYear()}` : 'Pick a date'}
          onChange={setBirthday} maximumDate={new Date()} />
        <Button label="Save" busy={busy} disabled={!name.trim()}
          onPress={() => void attempt(() => patchMe({ name, birthday: birthday && toKey(birthday) }), 'Saved.').then((ok) => ok && setSheet(null))} />
      </Sheet>

      <Sheet open={sheet === 'password'} onClose={() => setSheet(null)} title="Change password">
        <Field label="Current password" value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" />
        <Field label="New password" value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password" hint="At least 6 characters." />
        <Button label="Change password" busy={busy} disabled={!current || next.length < 6}
          onPress={() => void attempt(() => api.post('/api/me/password', { current, next }), 'Password changed.').then((ok) => ok && setSheet(null))} />
      </Sheet>

      <Sheet open={sheet === 'link'} onClose={() => setSheet(null)} title="WhatsApp group link">
        <Field label="Group invite link" value={link} onChangeText={setLink} autoCapitalize="none" autoCorrect={false} keyboardType="url"
          placeholder="https://chat.whatsapp.com/…" hint="In WhatsApp: open the group, tap its name, then Invite via link, then Copy link." />
        <Button label="Save link" busy={busy}
          onPress={() => void attempt(() => patchFamily({ whatsappLink: link }), 'Link saved.').then((ok) => ok && setSheet(null))} />
      </Sheet>

      <Sheet open={!!person} onClose={() => setPerson(null)} title={person?.name ?? ''}>
        {person && (
          <>
            <Button kind="plain" label={person.isAdmin ? 'Remove as admin' : 'Make admin'} busy={busy}
              onPress={() => void attempt(() => api.patch(`/api/members/${person.id}`, { isAdmin: !person.isAdmin }), 'Done.').then((ok) => ok && setPerson(null))} />
            <View style={{ height: 20 }} />
            <Field label="New password for this cousin" value={next} onChangeText={setNext} autoCapitalize="none" hint="For someone who forgot it. They are signed out everywhere." />
            <Button label="Set password" busy={busy} disabled={next.length < 6}
              onPress={() => void attempt(() => api.patch(`/api/members/${person.id}`, { password: next }), 'Password set.').then((ok) => ok && setPerson(null))} />
            <Button kind="danger" label="Remove from the family" style={{ marginTop: 20 }}
              onPress={() => confirm(`Remove ${person.name}?`, 'Their talks, messages, events and photos are deleted too.', 'Remove',
                () => void attempt(() => api.remove(`/api/members/${person.id}`), 'Removed.').then((ok) => ok && setPerson(null)))} />
          </>
        )}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  invite: { backgroundColor: color.card, borderRadius: 18, padding: 18 },
  inviteLabel: { fontSize: 14, color: color.quiet },
  code: { fontFamily: font.display, fontSize: 34, lineHeight: 50, letterSpacing: 3, color: color.ink, marginBottom: 6 },
  section: { fontFamily: font.strong, fontSize: 18, lineHeight: 26, color: color.ink, marginTop: 24, marginBottom: 8 },
  block: { backgroundColor: color.card, borderRadius: 18, paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 14, paddingVertical: 10, minHeight: 58 },
  rowTitle: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: color.ink },
  rowBody: { fontSize: 14, lineHeight: 19, color: color.quiet },
});
