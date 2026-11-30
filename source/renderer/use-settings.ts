import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react';
import {
	OpenCycleGate,
	SettingsController,
} from '@/renderer/settings-controller';
import type {SettingsPatch} from '@/shared/ipc';

export function useSettings() {
	const [controller] = useState(() => new SettingsController(window.desktop));
	const subscribe = useCallback(
		(listener: () => void) => controller.subscribe(listener),
		[controller],
	);
	const state = useSyncExternalStore(subscribe, () => controller.snapshot());
	useEffect(() => {
		void controller.load();
		return () => controller.dispose();
	}, [controller]);
	useEffect(() => {
		document.documentElement.dataset.bodyFont = state.settings.bodyFont;
		document.documentElement.dataset.codeFont = state.settings.codeFont;
	}, [state.settings.bodyFont, state.settings.codeFont]);
	return {
		settings: state.settings,
		loaded: state.loaded,
		saving: state.saving,
		error: state.error,
		current: useCallback(() => controller.snapshot().settings, [controller]),
		update: useCallback(
			(patch: SettingsPatch) => controller.update(patch),
			[controller],
		),
	};
}

export function useOncePerOpen(options: {
	open: boolean;
	ready: boolean;
	run: () => void;
}) {
	const [gate] = useState(() => new OpenCycleGate());
	const runRef = useRef(options.run);
	runRef.current = options.run;
	const {open, ready} = options;
	useEffect(() => {
		if (gate.claim(open, ready)) runRef.current();
	}, [gate, open, ready]);
	return useMemo(
		() => ({
			consume: () => gate.consume(),
			consumeNextOpen: () => gate.consumeNextOpen(),
		}),
		[gate],
	);
}
