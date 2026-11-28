/**
 * Entry point. The national map is the product. The town-scale Park Rynie
 * modules remain for their unit tests; they are not what boots.
 */

import { boot } from './sa/app.ts';

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app');

boot(root).catch((error: unknown) => {
  console.error('[sa-civ] fatal boot error', error);
});
