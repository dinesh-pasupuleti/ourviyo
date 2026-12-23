import { BUILTIN_COUNT } from './model.ts';

export type Builtin = { id: number; glyph: string; bg: string; label: string };

/** 20 built-in pictures, drawn from system emoji on warm tints: nothing to download, nothing stored on the server, no licence to pay for. */
export const BUILTINS: readonly Builtin[] = [
  { id: 1, glyph: '🧑🏻', bg: '#F6D9C4', label: 'Person, light skin' },
  { id: 2, glyph: '🧑🏼', bg: '#EBD9A8', label: 'Person, medium-light skin' },
  { id: 3, glyph: '🧑🏽', bg: '#D9E3C5', label: 'Person, medium skin' },
  { id: 4, glyph: '🧑🏾', bg: '#CFE0DC', label: 'Person, medium-dark skin' },
  { id: 5, glyph: '🧑🏿', bg: '#E4D2E3', label: 'Person, dark skin' },
  { id: 6, glyph: '👩🏽', bg: '#F2CFCB', label: 'Woman, medium skin' },
  { id: 7, glyph: '👨🏾', bg: '#F6D9C4', label: 'Man, medium-dark skin' },
  { id: 8, glyph: '👵🏻', bg: '#CFE0DC', label: 'Older woman, light skin' },
  { id: 9, glyph: '🦊', bg: '#F6D9C4', label: 'Fox' },
  { id: 10, glyph: '🐼', bg: '#D9E3C5', label: 'Panda' },
  { id: 11, glyph: '🐨', bg: '#CFE0DC', label: 'Koala' },
  { id: 12, glyph: '🦁', bg: '#EBD9A8', label: 'Lion' },
  { id: 13, glyph: '🐸', bg: '#D9E3C5', label: 'Frog' },
  { id: 14, glyph: '🐙', bg: '#E4D2E3', label: 'Octopus' },
  { id: 15, glyph: '🦉', bg: '#EBD9A8', label: 'Owl' },
  { id: 16, glyph: '🐢', bg: '#CFE0DC', label: 'Turtle' },
  { id: 17, glyph: '🐬', bg: '#CFE0DC', label: 'Dolphin' },
  { id: 18, glyph: '🦋', bg: '#E4D2E3', label: 'Butterfly' },
  { id: 19, glyph: '🌻', bg: '#EBD9A8', label: 'Sunflower' },
  { id: 20, glyph: '🌵', bg: '#D9E3C5', label: 'Cactus' },
];

export const builtinById = (id: number): Builtin | undefined => (id >= 1 && id <= BUILTIN_COUNT ? BUILTINS[id - 1] : undefined);
