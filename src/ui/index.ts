/**
 * UI entry point.
 *
 * The shell imports this module once so the component stylesheet is bundled
 * exactly once alongside the factories. Components themselves never import CSS.
 */

import '../styles/ui.css';

export { createTopBar } from './top-bar.ts';
export { createLeftSidebar } from './left-sidebar.ts';
export { createRightSidebar } from './right-sidebar.ts';
export { createStatusBar } from './status-bar.ts';
export { createSourcesPanel } from './sources-panel.ts';
export { createSettingsDialog } from './settings.ts';
