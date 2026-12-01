import { Alert } from 'react-native';

type Dialog = { title: string; message: string; confirmLabel: string; destructive?: boolean };

/** Cancel is always the first, safe choice; `onConfirm` runs only when the user agrees (same pattern as confirm-sign-out). */
export function confirmAction({ title, message, confirmLabel, destructive = false }: Dialog, onConfirm: () => void) {
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: confirmLabel, style: destructive ? 'destructive' : 'default', onPress: onConfirm },
  ]);
}

export const confirmAcceptTransfer = (circleName: string, fromName: string, onConfirm: () => void) =>
  confirmAction(
    {
      title: `Become the owner of "${circleName}"?`,
      message: `${fromName} becomes a regular member. You will be able to invite and remove people, change the daily photo limit, hand the circle over, and delete it. You stay responsible for the circle until you hand it over or delete it.`,
      confirmLabel: 'Become owner',
    },
    onConfirm,
  );
export const confirmDeclineTransfer = (circleName: string, fromName: string, onConfirm: () => void) =>
  confirmAction(
    { title: 'Decline ownership?', message: `${fromName} stays the owner of "${circleName}" and this request closes. You stay a member.`, confirmLabel: 'Decline', destructive: true },
    onConfirm,
  );
export const confirmCancelTransfer = (toName: string, onConfirm: () => void) =>
  confirmAction({ title: 'Cancel the ownership request?', message: `You stay the owner and ${toName} is not asked any more.`, confirmLabel: 'Cancel request', destructive: true }, onConfirm);
export const confirmRequestTransfer = (toName: string, circleName: string, onConfirm: () => void) =>
  confirmAction(
    {
      title: `Ask ${toName} to become the owner?`,
      message: `${toName} must accept before anything changes. You stay the owner until they do, and you can cancel the request. If they accept, you become a regular member of "${circleName}".`,
      confirmLabel: 'Send request',
    },
    onConfirm,
  );
export const confirmLeave = (circleName: string, onConfirm: () => void) =>
  confirmAction(
    { title: `Leave "${circleName}"?`, message: "You'll stop seeing this circle's days and its members' photos. Photos you shared stay until you delete them. To come back you'd need a new invitation.", confirmLabel: 'Leave circle', destructive: true },
    onConfirm,
  );
export const confirmRemove = (name: string, onConfirm: () => void) =>
  confirmAction(
    { title: `Remove ${name}?`, message: `${name} will lose access to this circle's photos. Photos they shared stay unless they delete them. They can only return with a newer invitation.`, confirmLabel: 'Remove', destructive: true },
    onConfirm,
  );
export const confirmRevokeInvite = (onConfirm: () => void) =>
  confirmAction({ title: 'Revoke this invitation?', message: 'The code stops working straight away. People who already joined stay in the circle.', confirmLabel: 'Revoke', destructive: true }, onConfirm);
export const confirmDeleteCircle = (circleName: string, onConfirm: () => void) =>
  confirmAction(
    { title: `Delete "${circleName}" for everyone?`, message: 'Access ends immediately for every member, and the circle and its photos are removed in the background. This cannot be undone.', confirmLabel: 'Delete circle', destructive: true },
    onConfirm,
  );
