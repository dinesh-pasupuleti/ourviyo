import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/ui/button';
import { Spacing } from '@/constants/theme';

export function LegalLinks() {
  const router = useRouter();
  return (
    <View style={styles.row}>
      <Button label="Privacy policy" size="sm" variant="ghost" onPress={() => router.push('/legal/privacy')} />
      <Button label="Terms of use" size="sm" variant="ghost" onPress={() => router.push('/legal/terms')} />
    </View>
  );
}
const styles = StyleSheet.create({ row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: Spacing.two } });
