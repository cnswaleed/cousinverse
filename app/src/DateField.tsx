import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { color } from './theme';
import { Button, Icon } from './ui';

type Props = {
  label: string; mode: 'date' | 'time'; value: Date | null; shown: string; onChange: (value: Date) => void;
  maximumDate?: Date; minimumDate?: Date;
};

/** The phone's own date or time picker behind a normal-looking field. */
export function DateField({ label, mode, value, shown, onChange, maximumDate, minimumDate }: Props) {
  const [open, setOpen] = useState(false);
  const _value = value ?? new Date();
  const _limits = { maximumDate, minimumDate };

  if (Platform.OS === 'web') {
    return (
      <View style={{ marginBottom: 16 }}>
        <Text style={styles.label}>{label}</Text>
        <TextInput accessibilityLabel={label} style={styles.field} placeholder={mode === 'date' ? 'YYYY-MM-DD' : 'HH:MM'}
          onChangeText={(text) => {
            const _date = new Date(mode === 'date' ? `${text}T00:00` : `2000-01-01T${text}`);
            if (!Number.isNaN(_date.getTime())) onChange(_date);
          }} />
      </View>
    );
  }
  const show = () => {
    if (Platform.OS === 'ios') return setOpen(!open);
    DateTimePickerAndroid.open({
      ..._limits, value: _value, mode, onChange: (event, date) => { if (event.type === 'set' && date) onChange(date); },
    });
  };
  return (
    <View style={{ marginBottom: 16 }}>
      <Text style={styles.label}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}, ${shown}`} onPress={show} style={styles.field}>
        <Text style={{ fontSize: 17, color: value ? color.ink : '#6B778C' }}>{shown}</Text>
        <Icon name={mode === 'date' ? 'calendar-outline' : 'time-outline'} size={20} color={color.quiet} />
      </Pressable>
      {open && (
        <View>
          <DateTimePicker {..._limits} value={_value} mode={mode} display="spinner" themeVariant="light"
            onChange={(_event, date) => date && onChange(date)} />
          <Button kind="plain" label="Done" onPress={() => { onChange(_value); setOpen(false); }} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 14, fontWeight: '600', color: color.ink, marginBottom: 6 },
  field: {
    minHeight: 50, borderRadius: 12, borderWidth: 1.5, borderColor: '#A9B7BD', backgroundColor: '#fff', paddingHorizontal: 14,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', fontSize: 17, color: color.ink,
  },
});
