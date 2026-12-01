import { Alert } from 'react-native';

/** Asks before signing out; runs `onConfirm` only when the user agrees. */
export function confirmSignOut(onConfirm: () => void) {
  Alert.alert('Sign out of Ourviyo?', "You'll need a new email code to sign back in on this device.", [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign out', style: 'destructive', onPress: onConfirm },
  ]);
}
