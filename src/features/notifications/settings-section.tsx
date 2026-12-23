import { StyleSheet, Switch, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { formatTime } from './quiet-hours.ts';
import { useNotificationSettings } from './use-settings';

function Row({ label, hint, value, onValueChange, disabled }: { label: string; hint?: string; value: boolean; onValueChange: (v: boolean) => void; disabled?: boolean }) {
  const theme = useTheme();
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <ThemedText type="bodyStrong">{label}</ThemedText>
        {hint ? <ThemedText type="caption" themeColor="textSecondary">{hint}</ThemedText> : null}
      </View>
      <Switch value={value} onValueChange={onValueChange} disabled={disabled} accessibilityLabel={label} trackColor={{ true: theme.primary, false: theme.border }} />
    </View>
  );
}

function TimeStepper({ label, time, onStep, disabled }: { label: string; time: string; onStep: (d: number) => void; disabled: boolean }) {
  return (
    <View style={styles.row}>
      <ThemedText>{label}</ThemedText>
      <View style={styles.stepper}>
        <Button label="Earlier" size="sm" variant="secondary" disabled={disabled} onPress={() => onStep(-1)} />
        <ThemedText type="bodyStrong" accessibilityLabel={`${label} ${formatTime(time)}`}>{formatTime(time)}</ThemedText>
        <Button label="Later" size="sm" variant="secondary" disabled={disabled} onPress={() => onStep(1)} />
      </View>
    </View>
  );
}

/** Settings block for notifications. Nothing here prompts at launch: the system prompt appears only from "Turn on notifications". */
export function NotificationSettingsSection() {
  const s = useNotificationSettings();
  const body = s.state;
  return (
    <View style={styles.block}>
      <ThemedText type="caption" themeColor="textSecondary">Notifications</ThemedText>
      {body.status === 'loading' ? <ThemedText type="caption" themeColor="textSecondary">Loading...</ThemedText> : null}
      {body.status === 'error' ? <Banner kind="info" message={body.message} /> : null}
      {s.message ? <Banner kind="error" message={s.message} /> : null}
      {body.status === 'ready' ? (
        <>
          {body.permission === 'unavailable' ? (
            <ThemedText type="caption" themeColor="textSecondary">Notifications need the installed Ourviyo app on a phone. They are not available here.</ThemedText>
          ) : null}
          {!body.prefs.optedIn && (body.permission === 'undetermined' || body.permission === 'granted') ? (
            <>
              <ThemedText type="caption" themeColor="textSecondary">Get a gentle reminder before a photo window closes, and a note when your highlights are ready. Notifications never show names or photos.</ThemedText>
              <Button label="Turn on notifications" size="sm" loading={s.busy} onPress={() => void s.enableNotifications()} />
            </>
          ) : null}
          {body.prefs.optedIn ? (
            <Row label="Notifications" hint="Turn everything off for this account." value onValueChange={() => void s.disableNotifications()} disabled={s.busy} />
          ) : null}
          {body.permission === 'denied' ? (
            <>
              <ThemedText type="caption" themeColor="textSecondary">Notifications are off for Ourviyo on this phone. You can turn them on in your phone’s settings.</ThemedText>
              <Button label="Open phone settings" size="sm" variant="secondary" onPress={s.openSystemSettings} />
            </>
          ) : null}
          {body.prefs.optedIn ? (
            <>
          <Row label="Photo reminders" hint="A nudge shortly before a section closes." value={body.prefs.captureReminders} onValueChange={(v) => s.toggle('captureReminders', v)} disabled={s.busy} />
          <Row label="Highlights ready" hint="When a circle's highlights open for you." value={body.prefs.highlightReady} onValueChange={(v) => s.toggle('highlightReady', v)} disabled={s.busy} />
          {body.socialAvailable ? (
            <>
              <Row label="Comments on my photos" hint="When someone comments on one of your photos." value={body.prefs.comments} onValueChange={(v) => s.toggleSocial('comments', v)} disabled={s.busy} />
              <Row label="Replies to my comments" hint="When someone replies to something you wrote." value={body.prefs.replies} onValueChange={(v) => s.toggleSocial('replies', v)} disabled={s.busy} />
            </>
          ) : null}
          <Row
            label="Quiet hours"
            hint="No photo reminders in this window. Highlights wait until it ends."
            value={body.prefs.quietStart !== null && body.prefs.quietEnd !== null}
            onValueChange={s.setQuiet}
            disabled={s.busy}
          />
          {body.prefs.quietStart && body.prefs.quietEnd ? (
            <>
              <TimeStepper label="From" time={body.prefs.quietStart} onStep={(d) => s.nudge('start', d)} disabled={s.busy} />
              <TimeStepper label="Until" time={body.prefs.quietEnd} onStep={(d) => s.nudge('end', d)} disabled={s.busy} />
              <ThemedText type="caption" themeColor="textSecondary">Uses the time zone of your circle day.</ThemedText>
            </>
          ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: Spacing.two, alignItems: 'stretch' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.three },
  rowText: { flex: 1, gap: 2 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
});
