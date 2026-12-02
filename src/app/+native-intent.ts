import { joinLinkTarget } from '@/features/circles/join-link';
import { stripAddPhotoParams } from '@/features/photos/external-link';

/** An invite link (ourviyo://join?code=...) opens the Join screen. The code is read there and only prefills the field. */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return stripAddPhotoParams(joinLinkTarget(path) ?? path);
}
