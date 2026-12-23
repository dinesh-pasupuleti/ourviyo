// The privacy policy and terms shown in the app. docs/PRIVACY.md and docs/TERMS.md are generated from these (tests/legal.test.ts).
// Plain statements of what the app does; not legal advice.
import { REGISTRATION_OPEN } from '../../constants/release.ts';
import { SUPPORT_EMAIL } from '../../constants/support.ts';

export type LegalDoc = { title: string; updated: string; sections: { heading: string; body: string[] }[] };

const CONTACT = SUPPORT_EMAIL ? `email ${SUPPORT_EMAIL}` : 'use the contact address on Ourviyo\u2019s support page';

export const PRIVACY: LegalDoc = {
  title: 'Privacy policy',
  updated: '23 December 2026',
  sections: [
    { heading: 'Who runs Ourviyo', body: [`Ourviyo is a small ${REGISTRATION_OPEN ? 'private' : 'invitation-only'} photo journal run by an individual developer. To ask a question or make a request, ${CONTACT}.`] },
    {
      heading: 'What we store',
      body: [
        'Your email address, display name, time zone, and the time you confirmed you are 18 or older.',
        'If you add one: your profile picture, either a small square image (about 256 pixels, with its location and camera details removed) or the number of a built-in avatar. Only you and people who share a circle with you (or a day\u2019s story with you) can see it, and blocking hides it in both directions. A replaced or removed picture, and your picture when you delete your account, is deleted from storage.',
        'The photos and captions you share, the time each photo was taken, and which circle it went to.',
        'Circle memberships, invitations (stored in scrambled form), people you block, and photos and comments you report.',
        'The reactions, comments and replies you add to photos, with your name and the time.',
        'Your answers in the optional “Who captured this?” game: which circle and day, who you guessed, whether it was right, and whether you skipped the question. We also remember which daily memories you have opened. Only you can see them, as your own totals. They are deleted with your account.',
        'If you turn on notifications: a push token for your device (on iPhone, a web-push address from Apple\u2019s push service), your notification settings (including whether you want to hear about comments on your photos and replies to your comments, which are off until you choose them), and short delivery records that hold no photo, name or message. Comment and reply notifications say only that there is something new; they never include names or what was written.',
        'Technical records needed to run and protect the service, such as sign-in events with an IP address.',
      ],
    },
    {
      heading: 'Photo information and checks',
      body: [
        'Before upload the app re-creates each photo and removes hidden information such as location and camera details. A photo that cannot be cleaned is not sent.',
        'The app also checks each photo for nudity or sexual content on your phone, and does not send one it judges explicit. This check does not send your photo anywhere and can make mistakes.',
      ],
    },
    {
      heading: 'Who can see your photos',
      body: [
        'Only members of the circles you choose, and only after the circle\'s shared reveal time (6 AM in the time zone whose day ends last). Someone who leaves or is removed loses access to the circle. Blocking hides photos in both directions.',
        'Reactions, comments and replies on a photo can be seen by the members who can see that photo, with the name of the person who made them. Blocking hides them in both directions; if a comment you cannot see has replies you can see, you see only “This comment isn’t available”. If someone leaves a circle, the comments they already made stay for the members who remain.',
        'Anyone who can see a photo can still take a screenshot or photograph the screen, so share only with people you trust.',
        'The developer can access stored data to run the service, handle reports and fix faults.',
      ],
    },
    {
      heading: 'Services we rely on and where data is kept',
      body: [
        `Supabase (database, sign-in and photo storage, on servers in Japan), Brevo (sign-in emails), ${REGISTRATION_OPEN ? 'Cloudflare Turnstile (a bot check when you ask for a sign-in code, which sees your IP address and basic device signals but no photos or account data), ' : ''}Expo, and Google or Apple (notifications and app delivery).`,
        'On iPhone, Ourviyo is a web app saved to your Home Screen. It keeps your sign-in and a few settings in your browser\u2019s storage on your phone, and Apple delivers its notifications.',
        'We do not sell your data, share it for advertising, or use analytics or tracking.',
      ],
    },
    {
      heading: 'Keeping and deleting',
      body: [
        'Photos stay until you delete them, the circle is deleted, or you delete your account. To keep the service running we may one day keep photos for a limited time only. If so, the app will warn you at least 14 days before any of your photos can be removed, so you can save them to your phone first.',
        'You can delete your account in Settings. This removes your profile, photos and memberships. Reports you made are deleted with it. Deleting a photo deletes the reactions, comments and replies on it. Deleting a comment that has replies leaves an empty placeholder so the replies stay. Deleting your account deletes the reactions, comments and replies you made, and your notification records; other people\u2019s replies to your comments stay, with no name or text of yours.',
        'When someone reports a comment, a copy of its text is kept for the developer to review it, for at most 90 days, or less if the photo or the account is deleted first.',
        'Backups may keep copies for up to 35 days before they are destroyed. If we ever have to restore from a backup, things deleted after it was made could come back; tell us and we will delete them again. Sign-in security records may be kept by our provider for longer.',
      ],
    },
    { heading: 'Your choices', body: [`You can ask for a copy or correction of your data, or for deletion: ${CONTACT}. You can turn notifications off at any time.`] },
    { heading: 'Age and changes', body: ['Ourviyo is only for people aged 18 or older. If this policy changes in an important way, we will say so in the app.'] },
  ],
};

export const TERMS: LegalDoc = {
  title: 'Terms of use',
  updated: '14 December 2026',
  sections: [
    { heading: 'Who can use Ourviyo', body: [REGISTRATION_OPEN
      ? 'Ourviyo is free, for people aged 18 or older. Anyone can create an account with an email code, while places are available. Circles are private: you join one only with an invitation from a member.'
      : 'Ourviyo is free, for people aged 18 or older who have been invited. Anyone can download the app, but creating an account needs an invitation.',
    ] },
    { heading: 'Your account', body: ['Use your own email address. Keep sign-in codes to yourself, and invite only people you know.'] },
    {
      heading: 'What you share',
      body: [
        'Share only photos you have the right to share, with the consent of the people in them.',
        'There is no tolerance for objectionable content or abusive behaviour. Never share nudity or sexual content, anything sexual involving minors, intimate images without consent, violence, threats, harassment, hate, or anything illegal.',
        'You keep ownership of your photos. You allow Ourviyo to store them and show them to the circles you choose.',
      ],
    },
    {
      heading: 'Reporting, blocking and removal',
      body: [
        'Report a photo from the photo screen, and block a person there or in the circle. A reported photo is hidden from you at once.',
        `Reports are reviewed within 24 hours. Content that breaks these terms is removed and the person who shared it can be banned. You can also ${CONTACT}.`,
      ],
    },
    { heading: 'Circles', body: ['A circle owner can invite and remove members and delete the circle.'] },
    { heading: 'Limits', body: ['To keep the service running, there are limits on the number of members and on photo storage. Keep your own copies of photos that matter to you.'] },
    { heading: 'Ending', body: ['You can stop at any time and delete your account in Settings. The developer can remove content or accounts, change the service or close it.'] },
    { heading: 'No warranty', body: ['Ourviyo is provided as it is, without promises, to the extent the law allows.'] },
  ],
};

export function toMarkdown(doc: LegalDoc): string {
  return [`# ${doc.title}`, '', `Last updated: ${doc.updated}`, ...doc.sections.flatMap((s) => ['', `## ${s.heading}`, ...s.body.flatMap((p) => ['', p])]), ''].join('\n');
}
