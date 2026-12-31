import React, { useEffect, useRef, useState } from 'react';
import {
  Animated, Easing, FlatList, PermissionsAndroid, Platform, Pressable, StyleSheet, Text, useWindowDimensions, Vibration, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import WalkieEngine from '../../modules/walkie-engine';
import type { Member, Talk } from '../api';
import { agoDay, clock, talkLength } from '../dates';
import { useLive, useSession } from '../session';
import { color, font } from '../theme';
import { Avatar, Button, confirm, Empty, Icon, IconButton, Sheet } from '../ui';
import { openGroup, shareTalk } from '../whatsapp';

async function askMicrophone() {
  if (Platform.OS !== 'android') return WalkieEngine.askMicrophone();
  const _permission = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;
  if (await PermissionsAndroid.check(_permission)) return true;
  return (await PermissionsAndroid.request(_permission)) === PermissionsAndroid.RESULTS.GRANTED;
}

/** Cousins circle the talk button. Whoever talks moves in and lights up. */
function Orbit({ members, speakerId, size }: { members: Member[]; speakerId: number | null; size: number }) {
  // Ten fit. Cousins in the app come first, and a speaker always has a place.
  const _rank = (member: Member) => (member.id === speakerId ? 0 : member.online ? 1 : member.walkieOn ? 2 : 3);
  const _shown = [...members].sort((a, b) => _rank(a) - _rank(b)).slice(0, 10).sort((a, b) => a.id - b.id);
  const _dot = _shown.length > 7 ? 42 : 48;
  const _radius = size / 2 - _dot / 2 - 2;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[styles.path, { left: _dot / 2 + 2, top: _dot / 2 + 2, width: _radius * 2, height: _radius * 2, borderRadius: _radius }]} />
      {_shown.map((member, i) => {
        const _angle = (i / _shown.length) * 2 * Math.PI - Math.PI / 2;
        const _speaking = member.id === speakerId;
        return (
          <View
            key={member.id}
            accessible
            accessibilityLabel={`${member.name}, ${!member.walkieOn ? 'walkie off' : member.online ? 'in the app' : 'reachable'}`}
            style={{
              position: 'absolute',
              left: size / 2 + _radius * Math.cos(_angle) - _dot / 2,
              top: size / 2 + _radius * Math.sin(_angle) - _dot / 2,
              opacity: member.walkieOn ? 1 : 0.45,
              transform: [{ scale: _speaking ? 1.2 : 1 }],
            }}
          >
            <Avatar member={member} size={_dot} ring={_speaking ? color.marigold : color.peacock} />
            {member.online && !_speaking && <View style={styles.onlineDot} />}
          </View>
        );
      })}
    </View>
  );
}

export function WalkieScreen({ goToFamily }: { goToFamily: () => void }) {
  const { api, me, family, members, member, walkie, setMe, toast } = useSession();
  const _insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [talks, setTalks] = useState<Talk[] | null>(null);
  const [menuTalk, setMenuTalk] = useState<Talk | null>(null);
  const [sharing, setSharing] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const _level = useRef(new Animated.Value(0)).current;
  const _held = useRef(false);
  const _phase = walkie.phase;
  const _size = Math.min(width - 48, 330, height * 0.42);
  const _button = _size * 0.5;

  const loadTalks = () => {
    api.get<{ talks: Talk[] }>('/api/talks').then((result) => setTalks(result.talks)).catch((error) => {
      if (!talks) toast(error.message);
    });
  };
  useLive(['talk', 'heard'], loadTalks);

  useEffect(() => {
    const _subscription = WalkieEngine.addListener('onChange', (change) => {
      if (change.level === undefined) return;
      Animated.timing(_level, { toValue: change.level, duration: 110, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    });
    return () => _subscription.remove();
  }, [_level]);

  useEffect(() => {
    if (_phase !== 'talking' && _phase !== 'receiving') _level.setValue(0);
    if (_phase !== 'talking') return;
    if (Platform.OS === 'android') Vibration.vibrate(35);
    const _from = Date.now();
    setSeconds(0);
    const _timer = setInterval(() => setSeconds(Math.floor((Date.now() - _from) / 1000)), 250);
    return () => clearInterval(_timer);
  }, [_phase, _level]);

  const press = async () => {
    _held.current = true;
    const _before = Date.now();
    if (!(await askMicrophone())) return toast('Allow the microphone in your phone settings to talk.');
    // A permission question takes the finger off the button, so do not start by surprise.
    if (!_held.current || Date.now() - _before > 1200) return;
    WalkieEngine.startTalking();
  };
  const release = () => {
    _held.current = false;
    WalkieEngine.stopTalking();
  };

  const _speaker = _phase === 'receiving' ? members.find((one) => one.name === walkie.name) : undefined;
  const _talking = _phase === 'talking' || _phase === 'requesting';
  const _status = walkie.needsTap && _phase !== 'connecting' ? 'Tap anywhere to turn on the sound' : {
    ready: 'The line is free',
    receiving: `${walkie.name || 'A cousin'} is talking`,
    talking: seconds >= 50 ? `${60 - seconds} seconds left` : 'You are on the line',
    requesting: 'Opening the line…',
    connecting: walkie.error ? 'No connection. Trying again…' : 'Connecting…',
    offline: 'Connecting…',
    signedOut: 'Signed out',
  }[_phase];

  const toggle = async () => {
    try {
      const _next = await api.patch<{ me: typeof me }>('/api/me', { walkieOn: !me.walkieOn });
      setMe(_next.me);
      toast(_next.me.walkieOn ? 'Walkie on. Cousins can reach you.' : 'Walkie off. Talks wait in the list.');
    } catch (error) {
      toast((error as Error).message);
    }
  };

  const share = async (talk: Talk) => {
    setSharing(true);
    try {
      await shareTalk(api, talk.id, member(talk.userId)?.name ?? 'cousin');
      setMenuTalk(null);
    } catch {
      toast('Could not share this talk. Check your internet.');
    } finally {
      setSharing(false);
    }
  };

  const removeTalk = (talk: Talk) =>
    confirm('Delete this talk?', 'It goes away for everyone.', 'Delete', () => {
      setMenuTalk(null);
      api.remove(`/api/talks/${talk.id}`).catch((error) => toast(error.message));
    });

  const _heardNames = menuTalk?.heardBy.map((id) => member(id)?.name).filter(Boolean).join(', ');

  return (
    <View style={{ flex: 1, backgroundColor: color.peacock }}>
      <View style={[styles.head, { paddingTop: _insets.top + 8 }]}>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.family}>{family.name}</Text>
        <IconButton icon="logo-whatsapp" label="Open the WhatsApp group" tint="#fff" size={26}
          onPress={() => {
            if (family.whatsappLink) openGroup(family).catch(() => toast('WhatsApp did not open.'));
            else {
              toast(me.isAdmin ? 'Add your group link here first.' : 'The admin has not added the group link yet.');
              if (me.isAdmin) goToFamily();
            }
          }} />
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: me.walkieOn }} accessibilityLabel="Walkie" onPress={toggle}
          style={[styles.power, me.walkieOn && { backgroundColor: '#fff' }]}>
          <Icon name={me.walkieOn ? 'volume-high' : 'volume-mute'} size={18} color={me.walkieOn ? color.peacock : '#fff'} />
          <Text style={[styles.powerText, me.walkieOn && { color: color.peacock }]}>{me.walkieOn ? 'On' : 'Off'}</Text>
        </Pressable>
      </View>

      <Text accessibilityLiveRegion="polite" style={styles.status}>{_status}</Text>

      <View style={{ width: _size, height: _size, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' }}>
        <Orbit members={members.filter((one) => one.id !== me.id)} speakerId={_speaker?.id ?? null} size={_size} />
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute', width: _button, height: _button, borderRadius: _button / 2,
            backgroundColor: _talking ? color.chili : color.marigold, opacity: 0.35,
            transform: [{ scale: _level.interpolate({ inputRange: [0, 1], outputRange: [1, 1.38] }) }],
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Hold to talk"
          accessibilityHint="Keep pressing while you talk, then let go"
          testID="talk"
          pressRetentionOffset={300}
          onPressIn={press}
          onPressOut={release}
          style={[
            styles.talk,
            { width: _button, height: _button, borderRadius: _button / 2 },
            _talking && { backgroundColor: color.chili },
            _phase === 'receiving' && { backgroundColor: '#fff' },
            (_phase === 'connecting' || _phase === 'offline') && { backgroundColor: color.peacockMist },
          ]}
        >
          <Icon name={_phase === 'receiving' ? 'volume-high' : 'mic'} size={_button * 0.3} color={_talking ? '#fff' : color.ink} />
          <Text numberOfLines={1} style={[styles.talkText, _talking && { color: '#fff' }]}>
            {_phase === 'receiving' ? walkie.name?.split(' ')[0] : _phase === 'talking' ? talkLength(seconds * 1000 || 1000) : 'Hold to talk'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.list}>
        <FlatList
          data={talks ?? []}
          keyExtractor={(talk) => String(talk.id)}
          contentContainerStyle={{ paddingVertical: 8 }}
          ListEmptyComponent={
            talks ? <Empty icon="radio-outline" title="No talks yet" body="Hold the yellow button and say salaam to everyone." /> : undefined
          }
          renderItem={({ item }) => {
            const _who = member(item.userId);
            const _mine = item.userId === me.id;
            return (
              <View style={styles.row}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Play ${_mine ? 'your' : `${_who?.name ?? 'a'}'s`} talk`}
                  onPress={() => WalkieEngine.replay(item.id, _mine ? 'You' : _who?.name ?? 'A cousin')}
                  style={({ pressed }) => [styles.rowMain, pressed && { opacity: 0.6 }]}
                >
                  <Avatar member={_who} size={42} />
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={[styles.rowName, !item.heard && { color: color.peacock }]}>{_mine ? 'You' : _who?.name}</Text>
                    <Text style={styles.rowInfo}>
                      {agoDay(item.startedAt)}, {clock(item.startedAt)}
                      {_mine ? ` · Heard by ${item.heardBy.length}` : item.heard ? '' : ' · New'}
                    </Text>
                  </View>
                  <Icon name="play" size={18} color={color.peacock} />
                  <Text style={styles.rowLength}>{talkLength(item.ms)}</Text>
                </Pressable>
                <IconButton icon="ellipsis-vertical" label="More for this talk" tint={color.quiet} size={20} onPress={() => setMenuTalk(item)} />
              </View>
            );
          }}
        />
      </View>

      <Sheet open={!!menuTalk} onClose={() => setMenuTalk(null)}
        title={menuTalk?.userId === me.id ? 'Your talk' : `${member(menuTalk?.userId ?? 0)?.name ?? 'Cousin'}'s talk`}>
        <Text style={styles.heard}>{_heardNames ? `Heard by ${_heardNames}` : 'Nobody has heard it yet.'}</Text>
        <Button kind="whatsapp" icon="logo-whatsapp" label="Share to WhatsApp" busy={sharing} onPress={() => menuTalk && share(menuTalk)} />
        {menuTalk && (menuTalk.userId === me.id || me.isAdmin) && (
          <Button kind="danger" icon="trash" label="Delete talk" style={{ marginTop: 10 }} onPress={() => removeTalk(menuTalk)} />
        )}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 20, paddingRight: 14 },
  family: { flex: 1, fontFamily: font.display, fontSize: 25, lineHeight: 36, color: '#fff' },
  power: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: 22, borderWidth: 1.5, borderColor: '#fff',
  },
  powerText: { fontFamily: font.strong, fontSize: 15, lineHeight: 22, color: '#fff' },
  status: { textAlign: 'center', fontSize: 17, lineHeight: 24, color: '#fff', marginTop: 8, marginBottom: 10 },
  path: { position: 'absolute', borderWidth: 1.5, borderColor: '#2F8088', borderStyle: 'dashed' },
  onlineDot: {
    position: 'absolute', right: 0, bottom: 0, width: 14, height: 14, borderRadius: 7, backgroundColor: '#7BD88F', borderWidth: 2.5, borderColor: color.peacock,
  },
  talk: { backgroundColor: color.marigold, alignItems: 'center', justifyContent: 'center' },
  talkText: { fontFamily: font.strong, fontSize: 18, lineHeight: 26, color: color.ink, maxWidth: '86%' },
  list: { flex: 1, backgroundColor: color.page, borderTopLeftRadius: 24, borderTopRightRadius: 24, marginTop: 18, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 8 },
  rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 62 },
  rowName: { fontFamily: font.strong, fontSize: 17, lineHeight: 24, color: color.ink },
  rowInfo: { fontSize: 13.5, lineHeight: 18, color: color.quiet },
  rowLength: { fontSize: 15, color: color.ink, fontVariant: ['tabular-nums'], minWidth: 34 },
  heard: { fontSize: 15, lineHeight: 22, color: color.quiet, marginBottom: 16 },
});
