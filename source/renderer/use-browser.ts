import {useCallback, useEffect, useRef, useState} from 'react';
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

export function useBrowser(
	projectId: string | null,
	options?: UseBrowserOptions,
) {
	const [state, setState] = useState<BrowserState | null>(null);
	const controller = useRef<BrowserController | null>(null);
	const updateSettings = useRef(options?.updateSettings);
	updateSettings.current = options?.updateSettings;
	const managedSettings = Boolean(options?.updateSettings);
	useEffect(() => {
		const model = new BrowserController(
			window.desktop,
			setState,
			managedSettings
				? patch =>
						updateSettings.current
							? updateSettings.current(patch)
							: window.desktop.updateSettings({patch})
				: undefined,
		);
		controller.current = model;
		return () => {
			model.dispose();
			if (controller.current === model) controller.current = null;
		};
	}, [managedSettings]);
	useEffect(() => {
		void controller.current?.select(projectId);
	}, [projectId]);
	const publicBrowsingEnabled = options?.settings?.publicBrowsingEnabled;
	const nanocoderBrowserEnabled = options?.settings?.nanocoderBrowserEnabled;
	useEffect(() => {
		if (
			publicBrowsingEnabled === undefined ||
			nanocoderBrowserEnabled === undefined
		)
			return;
		controller.current?.syncSettings({
			publicBrowsingEnabled,
			nanocoderBrowserEnabled,
		});
	}, [publicBrowsingEnabled, nanocoderBrowserEnabled]);
	const current = state?.projectId === projectId ? state : null;
	return {
		snapshot: current?.snapshot ?? null,
		publicSites: current?.publicSites ?? false,
		nanocoderBrowser: current?.nanocoderBrowser ?? false,
		profiles: current?.profiles ?? null,
		loading: current?.loading ?? true,
		pending: current?.pending ?? false,
		error: current?.error ?? null,
		open: useCallback(
			(input: string) =>
				controller.current?.open(input) ?? Promise.resolve(false),
			[],
		),
		navigate: (action: BrowserNavigation) => {
			void controller.current?.navigate(action);
		},
		setPublicSites: (enabled: boolean) => {
			void controller.current?.setPublicSites(enabled);
		},
		setNanocoderBrowser: (enabled: boolean) => {
			void controller.current?.setNanocoderBrowser(enabled);
		},
		setAgentPaused: (paused: boolean) => {
			void controller.current?.setAgentPaused(paused);
		},
		interruptAgent: () => {
			void controller.current?.interruptAgent();
		},
		forgetSite: (origin: string) => {
			void controller.current?.forgetSite(origin);
		},
		setProfile: (profile: string) => {
			void controller.current?.setProfile(profile);
		},
		createProfile: (name: string) =>
			controller.current?.createProfile(name) ?? Promise.resolve(false),
		deleteProfile: (id: string) =>
			controller.current?.deleteProfile(id) ?? Promise.resolve(false),
		clearData: (profile: string) =>
			controller.current?.clearData(profile) ?? Promise.resolve(false),
		openExternal: () => {
			void controller.current?.openExternal();
		},
		allowAndOpen: (url: string) => {
			void controller.current?.allowAndOpen(url);
		},
		setBounds: useCallback((bounds: BrowserBounds | null) => {
			controller.current?.setBounds(bounds);
		}, []),
	};
}
