/**
 * Web stand-in for the parts of expo-image this app uses (metro.config.js points `expo-image` here on web only). A plain <img>
 * would leave private photos in the browser's HTTP cache, so signed images are fetched with `no-store` and shown from object
 * URLs held in memory; `clearMemoryCache` (sign-out, lost access) releases them, like the native memory cache.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

type Source = { uri: string } | null | undefined;
type Fit = 'cover' | 'contain';
type ImageProps = {
  source: Source;
  placeholder?: Source;
  placeholderContentFit?: Fit;
  recyclingKey?: string;
  cachePolicy?: 'memory';
  contentFit?: Fit;
  transition?: number;
  accessible?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  onError?: () => void;
};

const MAX_ENTRIES = 160;
const ready = new Map<string, string>();
const loading = new Map<string, Promise<string | null>>();
const listeners = new Set<() => void>();
let generation = 0;

const isLocal = (uri: string) => uri.startsWith('blob:') || uri.startsWith('data:');
const notify = () => {
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

function load(url: string): Promise<string | null> {
  const have = ready.get(url);
  if (have) return Promise.resolve(have);
  let job = loading.get(url);
  if (!job) {
    const mine = generation;
    job = fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(async (res) => {
        if (!res.ok) return null;
        const blob = await res.blob();
        if (mine !== generation) return null; // cleared while this was loading
        const objectUrl = URL.createObjectURL(blob);
        ready.set(url, objectUrl);
        while (ready.size > MAX_ENTRIES) {
          const oldest = ready.entries().next().value;
          if (!oldest) break;
          ready.delete(oldest[0]);
          URL.revokeObjectURL(oldest[1]);
        }
        return objectUrl;
      })
      .catch(() => null)
      .finally(() => {
        if (mine === generation) loading.delete(url);
      });
    loading.set(url, job);
  }
  return job;
}

function useResolved(uri: string | null, onError?: () => void): string | null {
  const resolved = useSyncExternalStore(subscribe, () => (uri === null ? null : isLocal(uri) ? uri : (ready.get(uri) ?? null)), () => null);
  useEffect(() => {
    if (uri === null || isLocal(uri) || ready.has(uri)) return;
    let alive = true;
    void load(uri).then((ok) => {
      if (ok) notify();
      else if (alive) onError?.();
    });
    return () => {
      alive = false;
    };
    // onError is a fresh function on most renders; only a new URL starts a new load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri]);
  return resolved;
}

function ImageView(props: ImageProps) {
  const uri = props.source?.uri ?? null;
  const main = useResolved(uri, props.onError);
  const placeholder = useResolved(props.placeholder?.uri ?? null);
  // a refreshed signed URL for the same view keeps the previous picture on screen until the new one has arrived
  const [last, setLast] = useState<{ key: string | undefined; src: string } | null>(null);
  if (main && (last?.src !== main || last.key !== props.recyclingKey)) setLast({ key: props.recyclingKey, src: main });
  const kept = uri !== null && last && last.key === props.recyclingKey ? last.src : null;
  const src = main ?? kept ?? placeholder;
  const fit = main || kept ? (props.contentFit ?? 'cover') : (props.placeholderContentFit ?? props.contentFit ?? 'cover');
  return (
    <View style={[styles.box, props.style]}>
      {src ? (
        <img
          src={src}
          alt={props.accessible === false ? '' : (props.accessibilityLabel ?? '')}
          draggable={false}
          onError={main ? props.onError : undefined}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: fit, pointerEvents: 'none' }}
        />
      ) : null}
    </View>
  );
}

export const Image = Object.assign(ImageView, {
  prefetch(url: string, options?: { cachePolicy?: 'memory' }): Promise<boolean> {
    void options;
    return load(url).then((ok) => {
      if (ok) notify();
      return ok !== null;
    });
  },
  clearMemoryCache(): Promise<boolean> {
    generation++;
    for (const objectUrl of ready.values()) URL.revokeObjectURL(objectUrl);
    ready.clear();
    loading.clear();
    notify();
    return Promise.resolve(true);
  },
});

const styles = StyleSheet.create({ box: { overflow: 'hidden' } });
