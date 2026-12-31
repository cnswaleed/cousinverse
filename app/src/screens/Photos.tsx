import { Image, type ImageProps } from 'expo-image';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import React, { useEffect, useState } from 'react';
import { FlatList, Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Photo } from '../api';
import { agoDay } from '../dates';
import { useLive, useSession } from '../session';
import { color, font } from '../theme';
import { Button, confirm, Empty, Field, Header, IconButton, Sheet } from '../ui';

const LONG_EDGE = 1800;

const _webPhotos = new Map<number, Promise<string>>();

/** Photos need the sign-in. A browser cannot send that with a picture address, so there the photo is fetched first. */
function FamilyPhoto({ photo, ...props }: { photo: Photo } & Omit<ImageProps, 'source'>) {
  const { api } = useSession();
  const _uri = `${api.server}/api/photos/${photo.id}/file`;
  const [address, setAddress] = useState<string>();
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    let _shown = true;
    if (!_webPhotos.has(photo.id)) {
      const _load = fetch(_uri, { headers: api.headers }).then(async (response) => {
        if (!response.ok) throw new Error('Photo missing');
        return URL.createObjectURL(await response.blob());
      });
      _load.catch(() => _webPhotos.delete(photo.id));
      _webPhotos.set(photo.id, _load);
    }
    _webPhotos.get(photo.id)!.then((ready) => _shown && setAddress(ready)).catch(() => {});
    return () => void (_shown = false);
  }, [_uri, photo.id, api.headers]);
  return <Image {...props} source={Platform.OS === 'web' ? address : { uri: _uri, headers: api.headers }} />;
}

export function PhotosScreen() {
  const { api, me, member, toast } = useSession();
  const _insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [picked, setPicked] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Photo | null>(null);
  const _tile = (width - 4) / 3;

  useLive(['photos'], () => {
    api.get<{ photos: Photo[] }>('/api/photos').then((result) => setPhotos(result.photos)).catch((error) => toast(error.message));
  });

  const loadOlder = async () => {
    if (!photos || photos.length < 60) return;
    const _result = await api.get<{ photos: Photo[] }>(`/api/photos?before=${photos[photos.length - 1].id}`).catch(() => null);
    if (_result?.photos.length) {
      setPhotos((old) => [...(old ?? []), ..._result.photos.filter((photo) => !old?.some((one) => one.id === photo.id))]);
    }
  };

  const pick = async () => {
    const _result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
    if (!_result.canceled) {
      setCaption('');
      setPicked(_result.assets[0]);
    }
  };

  const upload = async () => {
    if (!picked) return;
    setBusy(true);
    try {
      // Saving again as a smaller JPEG is quick to send and drops the hidden location.
      const _context = ImageManipulator.manipulate(picked.uri);
      if (Math.max(picked.width, picked.height) > LONG_EDGE) {
        _context.resize(picked.width >= picked.height ? { width: LONG_EDGE } : { height: LONG_EDGE });
      }
      const _image = await _context.renderAsync();
      const _saved = await _image.saveAsync({ format: SaveFormat.JPEG, compress: 0.82 });
      const _blob = await (await fetch(_saved.uri)).blob();
      await api.post(`/api/photos?caption=${encodeURIComponent(caption.trim())}`, _blob);
      setPicked(null);
    } catch (error) {
      toast((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = (photo: Photo) =>
    confirm('Delete this photo?', 'It goes away for everyone.', 'Delete', () => {
      setOpen(null);
      api.remove(`/api/photos/${photo.id}`).catch((error) => toast(error.message));
    });

  return (
    <View style={{ flex: 1 }}>
      <Header title="Photos" right={<Button icon="add" label="Share" onPress={pick} style={{ minHeight: 44 }} />} />
      <FlatList
        data={photos ?? []}
        numColumns={3}
        keyExtractor={(photo) => String(photo.id)}
        columnWrapperStyle={{ gap: 2 }}
        contentContainerStyle={{ gap: 2, paddingTop: 8 }}
        onEndReached={loadOlder}
        ListEmptyComponent={photos ? <Empty icon="images-outline" title="No photos yet" body="Share the first one. Every cousin can see it here." /> : undefined}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="imagebutton" accessibilityLabel={`Photo from ${member(item.userId)?.name ?? 'a cousin'}`} onPress={() => setOpen(item)}>
            <FamilyPhoto photo={item} style={{ width: _tile, height: _tile, backgroundColor: color.line }} contentFit="cover" />
          </Pressable>
        )}
      />
      <Sheet open={!!picked} onClose={() => !busy && setPicked(null)} title="Share this photo">
        {picked && <Image source={{ uri: picked.uri }} style={styles.preview} contentFit="contain" />}
        <Field label="Caption (optional)" value={caption} onChangeText={setCaption} maxLength={140} />
        <Button label="Share with the family" onPress={upload} busy={busy} />
      </Sheet>
      <Modal visible={!!open} animationType="fade" onRequestClose={() => setOpen(null)} statusBarTranslucent navigationBarTranslucent>
        {open && (
          <View style={{ flex: 1, backgroundColor: '#0B1220', paddingTop: _insets.top, paddingBottom: _insets.bottom + 12 }}>
            <View style={styles.viewerHead}>
              <IconButton icon="close" label="Close" tint="#fff" size={26} onPress={() => setOpen(null)} />
              {(open.userId === me.id || me.isAdmin) && <IconButton icon="trash-outline" label="Delete photo" tint="#fff" onPress={() => remove(open)} />}
            </View>
            <FamilyPhoto photo={open} style={{ flex: 1 }} contentFit="contain" />
            <View style={{ padding: 20 }}>
              {open.caption && <Text style={styles.caption}>{open.caption}</Text>}
              <Text style={{ color: '#C5CEDB', fontSize: 14 }}>{open.userId === me.id ? 'You' : member(open.userId)?.name}, {agoDay(open.at)}</Text>
            </View>
          </View>
        )}
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  preview: { height: 260, borderRadius: 14, backgroundColor: color.page, marginBottom: 16 },
  viewerHead: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 8 },
  caption: { fontFamily: font.strong, fontSize: 18, lineHeight: 26, color: '#fff' },
});
