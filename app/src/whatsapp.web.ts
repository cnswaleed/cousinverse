import type { Api, Family } from './api';

const open = async (address: string) => void window.open(address, '_blank', 'noopener');

export const sendText = (text: string) => open(`https://wa.me/?text=${encodeURIComponent(text)}`);
export const openGroup = (family: Family) => open(family.whatsappLink);
export const inviteText = (family: Family) =>
  `Join ${family.name}, our family walkie talkie app.\n${family.inviteLink}\nInvite code: ${family.inviteCode}`;

/** Opens the share sheet with the talk as an MP3, or saves it where sharing files is not possible. */
export async function shareTalk(api: Api, talkId: number, name: string) {
  const _response = await fetch(`${api.server}/api/talks/${talkId}/audio.mp3`, { headers: api.headers });
  if (!_response.ok) throw new Error('Talk missing');
  const _file = new File([await _response.blob()], `Walkie ${name.replace(/[^\p{L}\p{N} ]/gu, '')} ${talkId}.mp3`, { type: 'audio/mpeg' });
  if (navigator.canShare?.({ files: [_file] })) {
    try {
      return await navigator.share({ files: [_file] });
    } catch (error) {
      if ((error as Error).name === 'AbortError') return;
      // An iPhone may refuse when loading took longer than the tap allows. Saving still works.
    }
  }
  const _link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(_file), download: _file.name });
  _link.click();
  setTimeout(() => URL.revokeObjectURL(_link.href), 10_000);
}
