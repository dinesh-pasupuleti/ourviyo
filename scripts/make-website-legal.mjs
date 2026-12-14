// Writes website/privacy.html and website/terms.html from the same text the app shows.
import { writeFileSync } from 'node:fs';

import { PRIVACY, TERMS } from '../src/features/legal/content.ts';
import { legalPage } from './website-legal-page.mjs';

writeFileSync('website/privacy.html', legalPage(PRIVACY));
writeFileSync('website/terms.html', legalPage(TERMS));
