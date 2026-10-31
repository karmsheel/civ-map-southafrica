/**
 * Entry point. Boots the app shell from src/app.ts.
 */

import './styles/base.css';
import './styles/app.css';
import { boot } from './app.ts';

const root = document.getElementById('app');

if (!root) {
  throw new Error('Missing #app mount point');
}

boot(root).catch((error: unknown) => {
  // app.ts paints its own error screen; this is the last-resort console trail.
  console.error('[park-rynie] fatal boot error', error);
});
