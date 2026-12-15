/**
 * Whether the PRODUCTION backend accepts registrations from anyone. Flip to true, regenerate the legal pages
 * (`node --experimental-strip-types scripts/make-website-legal.mjs`, then docs/PRIVACY.md and TERMS.md; tests/legal.test.ts checks them)
 * and update website/index.html and support.html in the same change that deploys open registration to production
 * (docs/RELEASE.md section C2). Until then the policy, terms and website must say what production really does.
 */
export const REGISTRATION_OPEN: boolean = false;
