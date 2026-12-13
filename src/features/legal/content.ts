// The privacy policy and terms shown in the app. docs/PRIVACY.md and docs/TERMS.md are generated from these (tests/legal.test.ts).
// Plain statements of what the app does; not legal advice. Review before any public release.
export type LegalDoc = { title: string; updated: string; sections: { heading: string; body: string[] }[] };

export const PRIVACY: LegalDoc = {
  title: 'Privacy policy',
  updated: '14 December 2026',
  sections: [
    { heading: 'Who runs Ourviyo', body: ['Ourviyo is a small private beta run by an individual developer for a few invited people. To ask a question or make a request, contact the person who invited you.'] },
    {
      heading: 'What we store',
      body: [
        'Your email address, display name, time zone, and the time you confirmed you are 18 or older.',
        'The photos and captions you share, the time each photo was taken, and which circle it went to.',
        'Circle memberships, invitations (stored in scrambled form), people you block and photos you report.',
        'If you turn on notifications: a push token for your device and your notification settings.',
        'Technical records needed to run and protect the service, such as sign-in events with an IP address.',
      ],
    },
    { heading: 'Photo information', body: ['Before upload the app re-creates each photo and removes hidden information such as location and camera details. A photo that cannot be cleaned is not sent.'] },
    {
      heading: 'Who can see your photos',
      body: [
        'Only members of the circles you choose, and only after their reveal time (8 AM). Someone who leaves or is removed loses access to the circle. Blocking hides photos in both directions.',
        'Anyone who can see a photo can still take a screenshot or photograph the screen, so share only with people you trust.',
        'The developer can access stored data to run the service, handle reports and fix faults.',
      ],
    },
    {
      heading: 'Services we rely on',
      body: ['Supabase (database, sign-in and photo storage), Brevo (sign-in emails), Expo, and Google or Apple (notifications and app delivery). We do not sell your data and there is no advertising or analytics tracking.'],
    },
    {
      heading: 'Keeping and deleting',
      body: [
        'Photos stay until you delete them, the circle is deleted, or you delete your account.',
        'You can delete your account in Settings. This removes your profile, photos and memberships. Reports you made are deleted with it.',
        'Manual backups may keep copies for up to 35 days before they are destroyed. If we ever have to restore from a backup, things deleted after it was made could come back; tell us and we will delete them again. Sign-in security records may be kept by our provider for longer.',
      ],
    },
    { heading: 'Your choices', body: ['You can ask for a copy or correction of your data, or for deletion, by contacting the person who invited you.'] },
  ],
};

export const TERMS: LegalDoc = {
  title: 'Terms of use',
  updated: '14 December 2026',
  sections: [
    { heading: 'The beta', body: ['Ourviyo is a free, unfinished test version for invited people aged 18 or older. It may change, stop working or lose data. Keep your own copies of photos that matter to you.'] },
    { heading: 'Your account', body: ['Use your own email address. Do not share sign-in codes, invitations or the app download with others without the developer’s permission.'] },
    {
      heading: 'What you share',
      body: [
        'Share only photos you have the right to share, with the consent of the people in them.',
        'Never share sexual content involving minors, intimate images without consent, violence, threats, harassment, or anything illegal.',
        'You keep ownership of your photos. You allow Ourviyo to store them and show them to the circles you choose.',
      ],
    },
    { heading: 'Reporting and blocking', body: ['Report a photo or block a person from the photo screen. Reports are reviewed by the developer, who may remove content or accounts that break these terms.'] },
    { heading: 'Circles', body: ['A circle owner can invite and remove members and delete the circle.'] },
    { heading: 'Ending', body: ['You can stop at any time and delete your account in Settings. The developer can end the beta or remove an account.'] },
    { heading: 'No warranty', body: ['The beta is provided as it is, without promises, to the extent the law allows.'] },
  ],
};

export function toMarkdown(doc: LegalDoc): string {
  return [`# ${doc.title}`, '', `Last updated: ${doc.updated}`, ...doc.sections.flatMap((s) => ['', `## ${s.heading}`, ...s.body.flatMap((p) => ['', p])]), ''].join('\n');
}
