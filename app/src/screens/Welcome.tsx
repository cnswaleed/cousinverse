import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { cleanServer, DEFAULT_SERVER, makeApi } from '../api';
import type { SavedLogin } from '../session';
import { color, font } from '../theme';
import { Button, Field, Icon } from '../ui';

export function Welcome({ onLogin }: { onLogin: (login: SavedLogin) => void }) {
  const _insets = useSafeAreaInsets();
  const [isNew, setIsNew] = useState(true);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState(
    () => (Platform.OS === 'web' && new URLSearchParams(window.location.search).get('code')) || '',
  );
  const [server, setServer] = useState(DEFAULT_SERVER);
  const [showServer, setShowServer] = useState(!DEFAULT_SERVER || DEFAULT_SERVER.includes('example.com'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const _server = cleanServer(server);
      const _api = makeApi(_server, null, () => {});
      const _path = isNew ? '/api/register' : '/api/login';
      const { token } = await _api.post<{ token: string }>(_path, { name, phone, password, inviteCode });
      onLogin({ server: _server, token });
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: color.peacock }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }}>
        <View style={[styles.top, { paddingTop: _insets.top + 36 }]}>
          <Text accessibilityRole="header" style={styles.name}>The{'\n'}Cousinverse</Text>
          <Text style={styles.line}>Press, talk, and every cousin hears you.</Text>
        </View>
        <View style={[styles.card, { paddingBottom: _insets.bottom + 24 }]}>
          <View style={styles.tabs} accessibilityRole="tablist">
            {[true, false].map((value) => (
              <Pressable key={String(value)} accessibilityRole="tab" accessibilityState={{ selected: isNew === value }}
                onPress={() => { setIsNew(value); setError(''); }} style={[styles.tab, isNew === value && styles.tabOn]}>
                <Text style={[styles.tabText, isNew === value && { color: '#fff' }]}>{value ? "I'm new here" : 'Sign in'}</Text>
              </Pressable>
            ))}
          </View>
          {isNew && (
            <>
              <Field label="Invite code" value={inviteCode} onChangeText={setInviteCode} autoCapitalize="characters" autoCorrect={false}
                hint="A cousin can share it with you on WhatsApp." />
              <Field label="Your name" value={name} onChangeText={setName} autoComplete="name" maxLength={40} />
            </>
          )}
          <Field label="Phone number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" placeholder="0300 1234567" />
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry
            autoComplete={isNew ? 'new-password' : 'current-password'} hint={isNew ? 'At least 6 characters.' : undefined} />
          {Platform.OS === 'web' ? null : showServer ? (
            <Field label="Server address" value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
          ) : (
            <Pressable accessibilityRole="button" onPress={() => setShowServer(true)} style={{ paddingVertical: 12 }}>
              <Text style={{ color: color.peacock, fontWeight: '600' }}>Use a different server</Text>
            </Pressable>
          )}
          {!!error && (
            <View accessibilityLiveRegion="polite" style={styles.error}>
              <Icon name="alert-circle" size={20} color={color.chili} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}
          <Button label={isNew ? 'Join the family' : 'Sign in'} onPress={submit} busy={busy} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  top: { paddingHorizontal: 24, paddingBottom: 32 },
  name: { fontFamily: font.display, fontSize: 50, lineHeight: 54, color: '#fff', paddingTop: 8 },
  line: { fontSize: 18, lineHeight: 26, color: color.peacockMist },
  card: { flex: 1, backgroundColor: color.page, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20 },
  tabs: { flexDirection: 'row', backgroundColor: color.line, borderRadius: 14, padding: 4, marginBottom: 20 },
  tab: { flex: 1, minHeight: 44, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  tabOn: { backgroundColor: color.peacock },
  tabText: { fontFamily: font.strong, fontSize: 16, lineHeight: 24, color: color.ink },
  error: { flexDirection: 'row', gap: 8, marginBottom: 16, alignItems: 'flex-start' },
  errorText: { flex: 1, color: '#A3241B', fontSize: 15, lineHeight: 21 },
});
