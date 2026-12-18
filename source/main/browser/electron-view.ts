import {
	type BrowserWindow,
	dialog,
	type Session,
	session,
	shell,
	WebContentsView,
	webContents,
} from 'electron';
import type {
	BrowserViewHandle,
	BrowserViewHooks,
	BrowserViewLaunch,
} from '@/main/browser/browser-service';
import {createExternalOpener} from '@/main/browser/external';
import {iconCandidate, iconScript} from '@/main/browser/favicon';
import {nativeBrowserRegionDirection} from '@/main/browser/keyboard';
import {nativeBrowserShortcut} from '@/main/browser/native-shortcuts';
import {denyBrowserPermissions} from '@/main/browser/profile';
import {fromView} from '@/main/browser/request-owner';
import {BROWSER_CHANNELS, type BrowserRegionFocus} from '@/shared/browser';

const requestOwners = new WeakMap<Session, Map<number, BrowserViewHooks>>();
const browserSessions = new WeakSet<Session>();
const ERR_ABORTED = -3;
// A world of its own, so page scripts cannot see or replace the broker's helpers (SEC-13).
const AGENT_WORLD = 1287;
const SCREENSHOT_WIDTH = 1280;
// Requests that load a document into a frame inside the page (BRW-03).
const FRAME_TYPES = new Set(['subFrame', 'object']);

export async function clearBrowserPartition(partition: string): Promise<void> {
	const target = session.fromPartition(partition);
	await target.clearStorageData();
	await target.clearCache();
	await target.clearAuthCache();
}

export function createSystemOpener(
	host: () => BrowserWindow | undefined,
): (url: string) => Promise<boolean> {
	return createExternalOpener({
		confirm: async url => {
			const options = {
				type: 'question' as const,
				buttons: ['Cancel', 'Open in system browser'],
				defaultId: 0,
				cancelId: 0,
				title: 'Open outside the app',
				message: 'Open this page in your system browser?',
				detail: url,
			};
			const window = host();
			const {response} = window
				? await dialog.showMessageBox(window, options)
				: await dialog.showMessageBox(options);
			return response === 1;
		},
		open: url => shell.openExternal(url),
	});
}

export function isBrowserSession(candidate: Session): boolean {
	return browserSessions.has(candidate);
}

export function createElectronViewFactory(
	host: () => BrowserWindow | undefined,
): (launch: BrowserViewLaunch, hooks: BrowserViewHooks) => BrowserViewHandle {
	return (launch, hooks) => {
		const window = host();
		if (!window) throw new Error('No window');
		const partition = session.fromPartition(launch.partition);
		browserSessions.add(partition);
		denyBrowserPermissions(partition);
		const view = new WebContentsView({webPreferences: launch.preferences});
		const contents = view.webContents;
		const visible = () =>
			!contents.isDestroyed() &&
			view.getVisible() &&
			!window.isDestroyed() &&
			window.contentView.children.includes(view) &&
			host() === window &&
			!window.webContents.isDestroyed();
		contents.setWindowOpenHandler(details => {
			hooks.popup(details.url);
			return {action: 'deny'};
		});
		const guard = (
			event: {preventDefault(): void; isMainFrame?: boolean},
			url: string,
		) => {
			const allowed =
				event.isMainFrame === false ? hooks.frame(url) : hooks.allow(url);
			if (!allowed) event.preventDefault();
		};
		contents.on('will-navigate', guard);
		contents.on('will-redirect', guard);
		let favicon: string | null = null;
		let iconRevision = 0;
		const page = (kind?: 'document' | 'in-page') =>
			hooks.navigated(
				{
					url: contents.getURL(),
					title: contents.getTitle(),
					favicon,
					canGoBack: contents.navigationHistory.canGoBack(),
					canGoForward: contents.navigationHistory.canGoForward(),
				},
				kind,
			);
		contents.on('did-start-navigation', ({isMainFrame, isSameDocument}) => {
			if (isMainFrame && !isSameDocument) {
				iconRevision++;
				hooks.navigationStarted();
			}
		});
		contents.on('did-navigate', () => {
			iconRevision++;
			favicon = null;
			page('document');
		});
		contents.on('page-favicon-updated', (_event, icons) => {
			const revision = ++iconRevision;
			const url = contents.getURL();
			const icon = icons
				.slice(0, 8)
				.find(candidate => iconCandidate(url, candidate));
			if (favicon) {
				favicon = null;
				page();
			}
			if (!icon) return;
			void contents
				.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [
					{code: iconScript(icon)},
				])
				.then((value: unknown) => {
					if (
						revision !== iconRevision ||
						contents.isDestroyed() ||
						typeof value !== 'string' ||
						value.length > 8192 ||
						!/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(value)
					)
						return;
					favicon = value;
					page();
				})
				.catch(() => {});
		});
		contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
			if (isMainFrame) page('in-page');
		});
		contents.on('page-title-updated', () => page());
		contents.on('did-start-loading', () => hooks.loading(true));
		contents.on('did-stop-loading', () => hooks.loading(false));
		contents.on('found-in-page', (_event, result) => hooks.foundInPage(result));
		contents.on('before-input-event', (event, input) => {
			const direction = nativeBrowserRegionDirection(input, process.platform);
			const find = nativeBrowserShortcut(input, process.platform) === 'find';
			if (
				(!direction && !find) ||
				!visible() ||
				webContents.getFocusedWebContents() !== contents
			)
				return;
			const projectId = hooks.keyboardProject();
			if (!projectId || (find && !hooks.openFind())) return;
			event.preventDefault();
			const target = window.webContents;
			target.focus();
			if (direction)
				target.send(BROWSER_CHANNELS.regionFocus, {
					projectId,
					direction,
				} satisfies BrowserRegionFocus);
		});
		contents.on('did-fail-load', (_event, code, _text, _url, isMainFrame) => {
			if (isMainFrame && code !== ERR_ABORTED) hooks.failed(code);
		});
		contents.on('render-process-gone', () => hooks.failed());
		contents.on('destroyed', () => hooks.failed());
		const onDownload = (
			_event: unknown,
			item: Electron.DownloadItem,
			source: Electron.WebContents,
		) => {
			if (source !== contents) return;
			hooks.download({
				url: item.getURL(),
				filename: item.getFilename(),
				totalBytes: item.getTotalBytes(),
				setDestination: options => item.setSaveDialogOptions(options),
				cancel: () => item.cancel(),
				onProgress: listener =>
					item.on('updated', () =>
						listener(item.getReceivedBytes(), item.getTotalBytes()),
					),
				onDone: listener =>
					item.once('done', (_done, state) => {
						if (state === 'completed' || state === 'cancelled') listener(state);
						else listener('interrupted');
					}),
			});
		};
		partition.on('will-download', onDownload);
		const viewId = contents.id;
		const owners =
			requestOwners.get(partition) ?? new Map<number, BrowserViewHooks>();
		if (!owners.size) {
			requestOwners.set(partition, owners);
			partition.webRequest.onBeforeRequest((details, callback) => {
				const targets = [...owners]
					.filter(([id]) => fromView(details.webContentsId, id))
					.map(([, owner]) => owner);
				if (
					FRAME_TYPES.has(details.resourceType) &&
					targets.some(owner => !owner.frame(details.url))
				) {
					callback({cancel: true});
					return;
				}
				void Promise.all(
					targets.map(async owner =>
						owner.request(details.method, details.url),
					),
				).then(
					allowed => callback({cancel: allowed.includes(false)}),
					() => callback({cancel: true}),
				);
			});
		}
		owners.set(viewId, hooks);
		let retire: (() => void) | undefined;
		view.setVisible(false);
		view.setBorderRadius(0);
		window.contentView.addChildView(view);
		return {
			load: url => {
				retire?.();
				return new Promise<'loaded' | 'aborted'>((resolve, reject) => {
					const cleanup = () => {
						retire = undefined;
						contents.removeListener('did-finish-load', finished);
						contents.removeListener('did-fail-load', failed);
						contents.removeListener('did-stop-loading', stopped);
					};
					const finished = () => {
						cleanup();
						resolve('loaded');
					};
					const stopped = () => {
						cleanup();
						resolve('aborted');
					};
					const failed = (
						_event: unknown,
						code: number,
						_description: string,
						_url: string,
						isMainFrame: boolean,
					) => {
						if (!isMainFrame || code === ERR_ABORTED) return;
						cleanup();
						reject(new Error('load failed'));
					};
					retire = stopped;
					contents.on('did-finish-load', finished);
					contents.on('did-fail-load', failed);
					contents.on('did-stop-loading', stopped);
					contents.loadURL(url).catch(() => {
						if (retire !== stopped) return;
						cleanup();
						reject(new Error('load failed'));
					});
				});
			},
			goBack: () => contents.navigationHistory.goBack(),
			goForward: () => contents.navigationHistory.goForward(),
			peek: action => {
				const history = contents.navigationHistory;
				const index = history.getActiveIndex() + (action === 'back' ? -1 : 1);
				return history.getEntryAtIndex(index)?.url ?? null;
			},
			reload: () => contents.reload(),
			stop: () => contents.stop(),
			setBounds: bounds => {
				if (bounds) view.setBounds(bounds);
				view.setVisible(bounds !== null);
			},
			still: async () => {
				if (!visible()) return null;
				const image = await contents.capturePage();
				return image.isEmpty()
					? null
					: `data:image/jpeg;base64,${image.toJPEG(92).toString('base64')}`;
			},
			find: (query, action) => {
				if (!visible()) throw new Error('The browser view is unavailable');
				return contents.findInPage(query, {
					findNext: action === 'start',
					forward: action !== 'previous',
				});
			},
			stopFind: () => {
				if (!contents.isDestroyed()) contents.stopFindInPage('clearSelection');
			},
			focusPage: () => {
				if (!visible()) throw new Error('The browser view is unavailable');
				contents.focus();
			},
			driver: {
				run: code =>
					contents.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{code}]),
				click: async (x, y) => {
					contents.sendInputEvent({type: 'mouseMove', x, y});
					for (const type of ['mouseDown', 'mouseUp'] as const)
						contents.sendInputEvent({
							type,
							x,
							y,
							button: 'left',
							clickCount: 1,
						});
				},
				insertText: text => contents.insertText(text),
				capture: async () => {
					let image = await contents.capturePage();
					if (image.getSize().width > SCREENSHOT_WIDTH)
						image = image.resize({width: SCREENSHOT_WIDTH, quality: 'good'});
					const {width, height} = image.getSize();
					return {
						data: image.toJPEG(70).toString('base64'),
						mimeType: 'image/jpeg' as const,
						width,
						height,
					};
				},
			},
			destroy: () => {
				owners.delete(viewId);
				if (!owners.size) {
					partition.webRequest.onBeforeRequest(null);
					requestOwners.delete(partition);
				}
				partition.removeListener('will-download', onDownload);
				if (!window.isDestroyed()) window.contentView.removeChildView(view);
				if (!contents.isDestroyed()) contents.close();
			},
		};
	};
}
