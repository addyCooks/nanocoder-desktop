import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {App} from '@/renderer/app';
import {PanelSizesProvider} from '@/renderer/resize-handle';
import '@/renderer/styles/recovery-tools.css';
import '@xterm/xterm/css/xterm.css';
import '@/renderer/styles/foundations.css';
import '@/renderer/styles/app-shell.css';
import '@/renderer/styles/approvals.css';
import '@/renderer/styles/technical-gate.css';
import '@/renderer/styles/composer.css';
import '@/renderer/styles/provider-wizard.css';
import '@/renderer/styles/conversation-stream.css';
import '@/renderer/styles/find-bar.css';
import '@/renderer/styles/overlays.css';
import '@/renderer/styles/settings.css';
import '@/renderer/styles/projects.css';
import '@/renderer/styles/threads.css';
import '@/renderer/styles/tasks.css';
import '@/renderer/styles/thread-details.css';
import '@/renderer/styles/panels.css';
import '@/renderer/styles/files.css';
import '@/renderer/styles/workbench-tabs.css';
import '@/renderer/styles/projects-dialog.css';
import '@/renderer/styles/runtime-dialogs.css';
import '@/renderer/styles/terminal.css';
import '@/renderer/styles/browser.css';
import '@/renderer/styles/zoom-indicator.css';
import {ZoomWatcher} from '@/renderer/zoom-indicator';

const root = document.getElementById('root');
if (!root) {
	throw new Error('Missing #root element');
}

// Text fields match :focus-visible even when clicked.
document.addEventListener(
	'pointerdown',
	() => {
		document.documentElement.removeAttribute('data-keyboard-focus');
	},
	true,
);
document.addEventListener(
	'keydown',
	event => {
		const editing =
			(event.target instanceof HTMLInputElement &&
				!['radio', 'checkbox'].includes(event.target.type)) ||
			event.target instanceof HTMLTextAreaElement;
		if (
			!editing ||
			event.key === 'Tab' ||
			event.key === 'F6' ||
			event.key === 'Escape' ||
			event.metaKey ||
			event.ctrlKey
		) {
			document.documentElement.setAttribute('data-keyboard-focus', '');
		}
	},
	true,
);

createRoot(root).render(
	<StrictMode>
		<PanelSizesProvider>
			<App />
		</PanelSizesProvider>
		<ZoomWatcher />
	</StrictMode>,
);
