import { config } from '../config';

/**
 * Whether developer tools (the tier override, etc.) are available in this build.
 * TRUE in local dev (Metro) and in internal/preview EAS builds (which set EXPO_PUBLIC_DEV_TOOLS=1).
 * FALSE in the public App Store binary (the `production` profile never sets the flag), so a paid-tier
 * override can never reach real users.
 */
export const DEV_TOOLS_ENABLED = __DEV__ || config.devTools === true;
