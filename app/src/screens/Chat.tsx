import React, { useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Message } from '../api';
import { agoDay, clock } from '../dates';
import { useLive, useSession } from '../session';
import { color, font } from '../theme';
import { Avatar, confirm, Empty, Header, Icon, IconButton } from '../ui';
import { openGroup } from '../whatsapp';

export function ChatScreen() {
  const { api, me, member, family, onLive, toast } = useSession();
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const _more = useRef(true);
  const _loading = useRef(false);

  const add = (list: Message[]) =>
    setMessages((old) => {
      const _byId = new Map([...(old ?? []), ...list].map((message) => [message.id, message]));
      return [..._byId.values()].sort((a, b) => b.id - a.id);
    });

  useLive(['ready'], () => {
    api.get<{ messages: Message[] }>('/api/messages').then((result) => add(result.messages)).catch((error) => toast(error.message));
  });
  useEffect(
    () =>
      onLive((live) => {
        if (live.type === 'message') add([live.message]);
        if (live.type === 'message_deleted') setMessages((old) => old?.filter((message) => message.id !== live.id) ?? null);
      }),
    [onLive],
  );

  const loadOlder = async () => {
    const _oldest = messages?.[messages.length - 1];
    if (!_oldest || !_more.current || _loading.current) return;
    _loading.current = true;
    try {
      const _result = await api.get<{ messages: Message[] }>(`/api/messages?before=${_oldest.id}`);
      _more.current = _result.messages.length === 50;
      add(_result.messages);
    } catch {
      // Scrolling up again tries once more.
    } finally {
      _loading.current = false;
    }
  };

  const send = async () => {
    const _body = draft.trim();
    if (!_body || sending) return;
    setSending(true);
    try {
      const _result = await api.post<{ message: Message }>('/api/messages', { body: _body });
      add([_result.message]);
      setDraft('');
    } catch (error) {
      toast((error as Error).message);
    } finally {
      setSending(false);
    }
  };

  const remove = (message: Message) => {
    if (message.userId !== me.id && !me.isAdmin) return;
    confirm('Delete this message?', 'It goes away for everyone.', 'Delete', () => {
      api.remove(`/api/messages/${message.id}`).catch((error) => toast(error.message));
    });
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <Header title="Chat" right={
        family.whatsappLink ? (
          <IconButton icon="logo-whatsapp" label="Open the WhatsApp group" tint={color.whatsapp} size={26}
            onPress={() => openGroup(family).catch(() => toast('WhatsApp did not open.'))} />
        ) : null
      } />
      {messages?.length === 0 ? (
        <View style={{ flex: 1 }}>
          <Empty icon="chatbubbles-outline" title="No messages yet" body="Start the family chat below." />
        </View>
      ) : (
        <FlatList
          inverted
          data={messages ?? []}
          keyExtractor={(message) => String(message.id)}
          onEndReached={loadOlder}
          contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 10 }}
          renderItem={({ item, index }) => {
            const _older = messages![index + 1];
            const _mine = item.userId === me.id;
            const _newDay = !_older || agoDay(_older.at) !== agoDay(item.at);
            const _first = _newDay || _older.userId !== item.userId;
            return (
              <View>
                {_newDay && <Text style={styles.day}>{agoDay(item.at)}</Text>}
                <View style={[styles.line, _mine && { justifyContent: 'flex-end' }, { marginTop: _first ? 10 : 3 }]}>
                  {!_mine && <View style={{ width: 34 }}>{_first && <Avatar member={member(item.userId)} size={34} />}</View>}
                  <Pressable onLongPress={() => remove(item)} style={[styles.bubble, _mine && styles.mine]}>
                    {_first && !_mine && <Text style={styles.author}>{member(item.userId)?.name}</Text>}
                    <Text style={[styles.body, _mine && { color: '#fff' }]}>{item.body}</Text>
                    <Text style={[styles.time, _mine && { color: color.peacockMist }]}>{clock(item.at)}</Text>
                  </Pressable>
                </View>
              </View>
            );
          }}
        />
      )}
      <View style={styles.compose}>
        <TextInput accessibilityLabel="Message" placeholder="Message everyone" placeholderTextColor="#6B778C" value={draft}
          onChangeText={setDraft} multiline maxLength={2000} style={styles.input} />
        <Pressable accessibilityRole="button" accessibilityLabel="Send" disabled={!draft.trim() || sending} onPress={send}
          style={[styles.send, (!draft.trim() || sending) && { opacity: 0.4 }]}>
          <Icon name="send" size={20} color={color.ink} />
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  day: { alignSelf: 'center', color: color.quiet, fontSize: 13, marginTop: 16, marginBottom: 2 },
  line: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  bubble: { maxWidth: '78%', backgroundColor: color.card, borderRadius: 16, borderTopLeftRadius: 4, paddingHorizontal: 13, paddingVertical: 8 },
  mine: { backgroundColor: color.peacock, borderTopLeftRadius: 16, borderTopRightRadius: 4 },
  author: { fontFamily: font.strong, fontSize: 14, lineHeight: 20, color: color.peacock },
  body: { fontSize: 16, lineHeight: 22, color: color.ink },
  time: { fontSize: 12, color: color.quiet, alignSelf: 'flex-end', marginTop: 2 },
  compose: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 12, backgroundColor: color.card, borderTopWidth: 1, borderColor: color.line },
  input: { flex: 1, minHeight: 46, maxHeight: 130, borderRadius: 23, backgroundColor: color.page, paddingHorizontal: 18, paddingVertical: 11, fontSize: 16, color: color.ink },
  send: { width: 46, height: 46, borderRadius: 23, backgroundColor: color.marigold, alignItems: 'center', justifyContent: 'center' },
});
