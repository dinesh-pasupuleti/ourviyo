import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Screen } from '@/components/ui/screen';
import { confirmSignOut } from '@/features/auth/confirm-sign-out';
import { useAuth } from '@/features/auth/provider';

/** Signed in, but the profile could not be loaded (typically offline at startup). The session is kept. */
export default function Retry() {
  const { state, reloadProfile, signOut } = useAuth();
  const offline = state.status === 'signedIn' && state.profile.kind === 'error' && state.profile.offline;
  return (
    <Screen centered>
      <EmptyState title={offline ? "You're offline" : "Couldn't load your account"} body={offline ? 'Ourviyo needs a connection to open. Your sign-in is saved, so just try again when you are back online.' : 'Something went wrong on our side. Please try again.'}>
        <Button label="Try again" onPress={reloadProfile} />
        <Button label="Sign out" variant="ghost" onPress={() => confirmSignOut(() => void signOut())} />
      </EmptyState>
      <ThemedText type="micro" themeColor="textSecondary" style={{ textAlign: 'center' }}>
        Ourviyo
      </ThemedText>
    </Screen>
  );
}
