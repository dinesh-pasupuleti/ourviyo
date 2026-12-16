/**
 * Web stand-in for `expo-router` in the sign-in routes only (metro.config.js). On the phones the address travels to the
 * verify screen as a route parameter; in a browser a route parameter is the URL, which ends up in history and host logs and is
 * readable by every script on the page. Here it is handed over in memory. After a reload there is none, and the verify
 * screen already sends a visitor without an address back to the email screen.
 */
import { useLocalSearchParams as useUrlParams, useRouter as useBaseRouter, type Href } from 'expo-router';
import { useMemo } from 'react';

import { splitVerifyHref, withoutUrlEmail } from './verify-handoff.ts';

export { Stack } from 'expo-router';

let handedOver = '';

export function useRouter() {
  const router = useBaseRouter();
  return useMemo(() => {
    const clean = (href: Href): Href => {
      const split = splitVerifyHref(href);
      if (!split) return href;
      handedOver = split.email;
      return { pathname: '/verify', params: split.params };
    };
    return {
      ...router,
      push: (href: Href) => router.push(clean(href)),
      replace: (href: Href) => router.replace(clean(href)),
      navigate: (href: Href) => router.navigate(clean(href)),
    };
  }, [router]);
}

export function useLocalSearchParams() {
  return withoutUrlEmail(useUrlParams(), handedOver);
}
