import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react';
import {
	BrowserController,
	type BrowserSettingsWriter,
	type BrowserState,
} from '@/renderer/browser-controller';
import type {BrowserBounds, BrowserNavigation} from '@/shared/browser';
import type {DesktopSettings} from '@/shared/ipc';

interface UseBrowserOptions {
	settings?: Pick<
		DesktopSettings,
		'publicBrowsingEnabled' | 'nanocoderBrowserEnabled'
	>;
	updateSettings?: BrowserSettingsWriter;
}

const noSubscription = () => () => {};
const nothing = () => null;

const ready = (state: BrowserState | null, projectId: string | null) =>
	state?.projectId === projectId &&
	!state.loading &&
	state.snapshot?.projectId === projectId;

// The app follows only whether the browser is ready, so page and profile
// changes re-render the browser panel and settings dialog alone.
export function useBrowser(
	projectId: string | null,
	options?: UseBrowserOptions,
) {
	const [controller, setController] = useState<BrowserController | null>(null);
	const updateSettings = useRef(options?.updateSettings);
	updateSettings.current = options?.updateSettings;
	const managedSettings = Boolean(options?.updateSettings);
	useEffect(() => {
		const model = new BrowserController(
			window.desktop,
			() => {},
			managedSettings
				? patch =>
						updateSettings.current
							? updateSettings.current(patch)
							: window.desktop.updateSettings({patch})
				: undefined,
		);
		setController(model);
		return () => {
			model.dispose();
			setController(current => (current === model ? null : current));
		};
	}, [managedSettings]);
	useEffect(() => {
		void controller?.select(projectId);
	}, [controller, projectId]);
	const publicBrowsingEnabled = options?.settings?.publicBrowsingEnabled;
	const nanocoderBrowserEnabled = options?.settings?.nanocoderBrowserEnabled;
	useEffect(() => {
		if (
			publicBrowsingEnabled === undefined ||
			nanocoderBrowserEnabled === undefined
		)
			return;
		controller?.syncSettings({
			publicBrowsingEnabled,
			nanocoderBrowserEnabled,
		});
	}, [controller, publicBrowsingEnabled, nanocoderBrowserEnabled]);
	return {
		controller,
		ready: useSyncExternalStore(
			controller?.subscribe ?? noSubscription,
			controller ? () => ready(controller.getState(), projectId) : () => false,
		),
		open: useCallback(
			(input: string) => controller?.open(input) ?? Promise.resolve(false),
			[controller],
		),
		navigate: (action: BrowserNavigation) => {
			void controller?.navigate(action);
		},
		setPublicSites: (enabled: boolean) => {
			void controller?.setPublicSites(enabled);
		},
		setNanocoderBrowser: (enabled: boolean) => {
			void controller?.setNanocoderBrowser(enabled);
		},
		setAgentPaused: (paused: boolean) => {
			void controller?.setAgentPaused(paused);
		},
		interruptAgent: () => {
			void controller?.interruptAgent();
		},
		forgetSite: (origin: string) => {
			void controller?.forgetSite(origin);
		},
		setProfile: (profile: string) => {
			void controller?.setProfile(profile);
		},
		createProfile: (name: string) =>
			controller?.createProfile(name) ?? Promise.resolve(false),
		deleteProfile: (id: string) =>
			controller?.deleteProfile(id) ?? Promise.resolve(false),
		clearData: (profile: string) =>
			controller?.clearData(profile) ?? Promise.resolve(false),
		openExternal: () => {
			void controller?.openExternal();
		},
		allowAndOpen: (url: string) => {
			void controller?.allowAndOpen(url);
		},
		still: useCallback(
			() => controller?.still() ?? Promise.resolve(null),
			[controller],
		),
		setBounds: useCallback(
			(bounds: BrowserBounds | null) => {
				controller?.setBounds(bounds);
			},
			[controller],
		),
	};
}

export type BrowserActions = ReturnType<typeof useBrowser>;

export function useBrowserView(
	controller: BrowserController | null,
	projectId: string | null,
) {
	const state = useSyncExternalStore(
		controller?.subscribe ?? noSubscription,
		controller?.getState ?? nothing,
		nothing,
	);
	const current = state?.projectId === projectId ? state : null;
	return {
		pages: current?.pages,
		snapshot: current?.snapshot ?? null,
		find: current?.find ?? null,
		publicSites: current?.publicSites ?? false,
		nanocoderBrowser: current?.nanocoderBrowser ?? false,
		profiles: current?.profiles ?? null,
		loading: current?.loading ?? true,
		pending: current?.pending ?? false,
		error: current?.error ?? null,
	};
}
