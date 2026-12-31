import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Linking } from 'react-native';
import type { Api, Family } from './api';

/** Opens WhatsApp with the text ready. The person picks the group and presses send. */
export const sendText = (text: string) => Linking.openURL(`https://wa.me/?text=${encodeURIComponent(text)}`);

export const openGroup = (family: Family) => Linking.openURL(family.whatsappLink);

export const inviteText = (family: Family) =>
  `Join ${family.name}, our family walkie talkie app.\n${family.inviteLink}\nInvite code: ${family.inviteCode}`;

/** Hands a talk to the share sheet as an MP3 voice clip. */
export async function shareTalk(api: Api, talkId: number, name: string) {
  const _safe = name.replace(/[^\p{L}\p{N} ]/gu, '').trim() || 'cousin';
  const _file = new File(Paths.cache, `Walkie ${_safe} ${talkId}.mp3`);
  if (_file.exists) _file.delete();
  const _saved = await File.downloadFileAsync(`${api.server}/api/talks/${talkId}/audio.mp3`, _file, { headers: api.headers });
  await Sharing.shareAsync(_saved.uri, { mimeType: 'audio/mpeg', UTI: 'public.mp3', dialogTitle: 'Share to WhatsApp' });
}
