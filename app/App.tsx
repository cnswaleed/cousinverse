import { Baloo2_600SemiBold, Baloo2_700Bold, useFonts } from '@expo-google-fonts/baloo-2';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import WalkieEngine from './modules/walkie-engine';
import { ChatScreen } from './src/screens/Chat';
import { EventsScreen } from './src/screens/Events';
import { FamilyScreen, PhoneChecks } from './src/screens/Family';
import { PhotosScreen } from './src/screens/Photos';
import { WalkieScreen } from './src/screens/Walkie';
import { Welcome } from './src/screens/Welcome';
import { type SavedLogin, SessionProvider } from './src/session';
import { load, save } from './src/storage';
import { color, font } from './src/theme';
import { Button, Icon, type IconName, Sheet } from './src/ui';

SplashScreen.preventAutoHideAsync().catch(() => {});

const TABS = [
  { id: 'walkie', label: 'Walkie', icon: 'radio' },
  { id: 'chat', label: 'Chat', icon: 'chatbubbles' },
  { id: 'events', label: 'Events', icon: 'calendar' },
  { id: 'photos', label: 'Photos', icon: 'images' },
  { id: 'family', label: 'Family', icon: 'people' },
] as const;
type TabId = (typeof TABS)[number]['id'];

async function askNotifications() {
  if (Platform.OS !== 'android') return WalkieEngine.askNotifications();
  if (Number(Platform.Version) < 33) return true;
  return (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) === PermissionsAndroid.RESULTS.GRANTED;
}

function Main() {
  const _insets = useSafeAreaInsets();
  const [tab, setTab] = useState<TabId>('walkie');
  const [intro, setIntro] = useState(false);

  useEffect(() => {
    load('introDone').then((done) => setIntro(done !== '1'));
    // A tapped notification asks for its own screen.
    const openAsked = () => {
      const _asked = WalkieEngine.takeTab();
      if (TABS.some((one) => one.id === _asked)) setTab(_asked as TabId);
    };
    openAsked();
    const _watch = AppState.addEventListener('change', (state) => state === 'active' && setTimeout(openAsked, 150));
    return () => _watch.remove();
  }, []);

  const finishIntro = async () => {
    await askNotifications().catch(() => false);
    await save('introDone', '1');
    setIntro(false);
  };

  return (
    <View style={{ flex: 1, backgroundColor: color.page }}>
      <StatusBar style={tab === 'walkie' ? 'light' : 'dark'} />
      <View style={{ flex: 1 }}>
        {tab === 'walkie' && <WalkieScreen goToFamily={() => setTab('family')} />}
        {tab === 'chat' && <ChatScreen />}
        {tab === 'events' && <EventsScreen />}
        {tab === 'photos' && <PhotosScreen />}
        {tab === 'family' && <FamilyScreen />}
      </View>
      <View accessibilityRole="tablist" style={[styles.bar, { paddingBottom: _insets.bottom }]}>
        {TABS.map(({ id, label, icon }) => {
          const _on = tab === id;
          return (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: _on }} onPress={() => setTab(id)} style={styles.tab}>
              <Icon name={(_on ? icon : `${icon}-outline`) as IconName} size={23} color={_on ? color.peacock : color.quiet} />
              <Text style={[styles.tabText, _on && { color: color.peacock, fontWeight: '700' }]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
      <Sheet open={intro} onClose={finishIntro} title="Hear cousins any time">
        <Text style={styles.intro}>
          {Platform.OS === 'web'
            ? 'While The Cousinverse is open, you hear cousins the moment they talk. When it is closed, you get a notification to tap.'
            : 'When a cousin talks, your phone plays their voice out loud, even with the app closed. Turn it off any time with the On button at the top of Walkie.'}
        </Text>
        <PhoneChecks />
        <Button label="Allow and continue" onPress={finishIntro} style={{ marginTop: 16 }} />
      </Sheet>
    </View>
  );
}

function Root() {
  const _insets = useSafeAreaInsets();
  const [login, setLogin] = useState<SavedLogin | null | undefined>(undefined);
  const [note, setNote] = useState('');
  const _timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [fontsReady, fontError] = useFonts({ Baloo2_600SemiBold, Baloo2_700Bold });
  const _ready = login !== undefined && (fontsReady || !!fontError);

  const toast = useCallback((text: string) => {
    setNote(text);
    clearTimeout(_timer.current);
    _timer.current = setTimeout(() => setNote(''), 3600);
  }, []);
  const signedOut = useCallback(() => setLogin(null), []);

  useEffect(() => {
    load('login').then((saved) => setLogin(saved ? JSON.parse(saved) : null)).catch(() => setLogin(null));
  }, []);
  useEffect(() => {
    if (_ready) SplashScreen.hideAsync().catch(() => {});
  }, [_ready]);

  if (!_ready) return null;
  return (
    <View style={{ flex: 1 }}>
      {login ? (
        <SessionProvider
          key={login.token}
          login={login}
          toast={toast}
          onSignedOut={signedOut}
          waiting={(error, retry) => (
            <View style={styles.waiting}>
              <Text style={styles.waitingText}>{error ?? 'Finding your cousins…'}</Text>
              {error && <Button label="Try again" onPress={retry} />}
            </View>
          )}
        >
          <Main />
        </SessionProvider>
      ) : (
        <>
          <StatusBar style="light" />
          <Welcome onLogin={(next) => { save('login', JSON.stringify(next)); setLogin(next); }} />
        </>
      )}
      {!!note && (
        <View pointerEvents="none" accessibilityLiveRegion="polite" style={[styles.toast, { bottom: _insets.bottom + 78 }]}>
          <Text style={styles.toastText}>{note}</Text>
        </View>
      )}
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Root />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', backgroundColor: color.card, borderTopWidth: 1, borderColor: color.line },
  tab: { flex: 1, minHeight: 58, alignItems: 'center', justifyContent: 'center', gap: 2 },
  tabText: { fontSize: 12, color: color.quiet, fontWeight: '500' },
  intro: { fontSize: 16, lineHeight: 23, color: color.ink, marginBottom: 14 },
  waiting: { flex: 1, backgroundColor: color.peacock, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 20 },
  waitingText: { fontFamily: font.strong, fontSize: 20, lineHeight: 29, color: '#fff', textAlign: 'center' },
  toast: { position: 'absolute', left: 20, right: 20, backgroundColor: color.ink, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 13 },
  toastText: { color: '#fff', fontSize: 15, lineHeight: 21 },
});
