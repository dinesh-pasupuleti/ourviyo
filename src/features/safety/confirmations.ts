import { confirmAction } from '../circles/confirmations.ts';

export const confirmBlock = (name: string, onConfirm: () => void) =>
  confirmAction(
    {
      title: `Block ${name}?`,
      message: `You and ${name} will no longer see each other's photos in any circle. ${name} is not told. You can unblock in Settings.`,
      confirmLabel: 'Block',
      destructive: true,
    },
    onConfirm,
  );
