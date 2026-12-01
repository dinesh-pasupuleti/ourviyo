import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Screen } from '@/components/ui/screen';
import { confirmSignOut } from '@/features/auth/confirm-sign-out';
import { useAuth } from '@/features/auth/provider';

/** The account has been closed and its data is being removed. Nothing else is reachable; signing out is the only action. */
export default function Deleting() {
  const { signOut } = useAuth();
  return (
    <Screen centered>
      <EmptyState title="Your account is being removed" body="Your account is closed and the removal of your data is in progress. It usually completes within a few minutes.">
        <Button label="Sign out" variant="secondary" onPress={() => confirmSignOut(() => void signOut())} />
      </EmptyState>
    </Screen>
  );
}
