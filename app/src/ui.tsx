import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, type StyleProp, StyleSheet, Text, TextInput,
  type TextInputProps, View, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Member } from './api';
import { color, font, memberColors } from './theme';

export type IconName = React.ComponentProps<typeof Ionicons>['name'];
export const Icon = Ionicons;

const initials = (name: string) => {
  const _words = name.trim().split(/\s+/);
  return ([..._words[0]][0] + (_words.length > 1 ? [..._words[_words.length - 1]][0] : '')).toUpperCase();
};

export function Avatar({ member, size = 40, ring }: { member?: Member; size?: number; ring?: string }) {
  return (
    <View
      style={{
        width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center',
        backgroundColor: member ? memberColors[member.color] : color.quiet, borderWidth: ring ? 3 : 0, borderColor: ring,
      }}
    >
      <Text style={{ color: '#fff', fontFamily: font.strong, fontSize: size * 0.36, lineHeight: size * 0.52 }}>
        {member ? initials(member.name) : '?'}
      </Text>
    </View>
  );
}

type ButtonProps = {
  label: string; onPress: () => void; icon?: IconName; kind?: 'main' | 'plain' | 'danger' | 'whatsapp'; busy?: boolean;
  disabled?: boolean; style?: StyleProp<ViewStyle>;
};
export function Button({ label, onPress, icon, kind = 'main', busy, disabled, style }: ButtonProps) {
  const _ink = kind === 'main' ? color.ink : kind === 'plain' ? color.peacock : '#fff';
  const _fill = { main: color.marigold, plain: 'transparent', danger: color.chili, whatsapp: color.whatsapp }[kind];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!(disabled || busy), busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: _fill, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 },
        kind === 'plain' && { borderWidth: 1.5, borderColor: color.peacock },
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={_ink} /> : icon && <Icon name={icon} size={20} color={_ink} />}
      <Text style={[styles.buttonText, { color: _ink }]}>{label}</Text>
    </Pressable>
  );
}

export function IconButton({ icon, label, onPress, tint = color.ink, size = 22 }: {
  icon: IconName; label: string; onPress: () => void; tint?: string; size?: number;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={4}
      style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.5 }]}>
      <Icon name={icon} size={size} color={tint} />
    </Pressable>
  );
}

export function Field({ label, hint, ...props }: TextInputProps & { label: string; hint?: string }) {
  return (
    <View style={{ marginBottom: 16 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor="#6B778C" {...props} style={[styles.input, props.style]} />
      {hint && <Text style={styles.hint}>{hint}</Text>}
    </View>
  );
}

export function Header({ title, right }: { title: string; right?: React.ReactNode }) {
  const _insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: _insets.top + 10 }]}>
      <Text accessibilityRole="header" style={styles.title}>{title}</Text>
      {right}
    </View>
  );
}

export function Empty({ icon, title, body, children }: { icon: IconName; title: string; body: string; children?: React.ReactNode }) {
  return (
    <View style={styles.empty}>
      <Icon name={icon} size={40} color={color.peacock} />
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyBody}>{body}</Text>
      {children}
    </View>
  );
}

export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
  const _insets = useSafeAreaInsets();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable accessibilityLabel="Close" style={styles.shade} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: _insets.bottom + 20 }]}>
          <View style={styles.sheetHead}>
            <Text accessibilityRole="header" style={styles.sheetTitle}>{title}</Text>
            <IconButton icon="close" label="Close" onPress={onClose} />
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** Asks before anything that cannot be undone. */
export function confirm(title: string, body: string, action: string, run: () => void) {
  if (Platform.OS === 'web') {
    if (window.confirm(`${title}\n${body}`)) run();
    return;
  }
  Alert.alert(title, body, [{ text: 'Cancel', style: 'cancel' }, { text: action, style: 'destructive', onPress: run }]);
}

const styles = StyleSheet.create({
  button: {
    minHeight: 50, borderRadius: 14, paddingHorizontal: 18, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center',
  },
  buttonText: { fontFamily: font.strong, fontSize: 17, lineHeight: 26 },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 14, fontWeight: '600', color: color.ink, marginBottom: 6 },
  hint: { fontSize: 13, color: color.quiet, marginTop: 6, lineHeight: 18 },
  input: {
    minHeight: 50, borderRadius: 12, borderWidth: 1.5, borderColor: '#A9B7BD', backgroundColor: '#fff', paddingHorizontal: 14,
    fontSize: 17, color: color.ink,
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 6, minHeight: 60,
  },
  title: { fontFamily: font.display, fontSize: 30, lineHeight: 42, color: color.ink },
  empty: { alignItems: 'center', paddingHorizontal: 36, paddingVertical: 56, gap: 6 },
  emptyTitle: { fontFamily: font.strong, fontSize: 20, lineHeight: 28, color: color.ink, textAlign: 'center' },
  emptyBody: { fontSize: 15, lineHeight: 22, color: color.quiet, textAlign: 'center', marginBottom: 14 },
  shade: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(10,20,35,0.5)' },
  sheet: { backgroundColor: color.card, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 12, maxHeight: '92%' },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  sheetTitle: { fontFamily: font.display, fontSize: 24, lineHeight: 34, color: color.ink },
});
