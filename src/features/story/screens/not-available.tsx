import { useRouter } from 'expo-router';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Screen } from '@/components/ui/screen';

/** A malformed or unauthorized link: the same calm answer either way (no existence oracle). */
export function NotAvailable() {
  const router = useRouter();
  return (
    <Screen centered>
      <EmptyState title="Not available" body="This highlight can't be opened.">
        <Button label="Go back" variant="secondary" onPress={() => router.back()} />
      </EmptyState>
    </Screen>
  );
}
