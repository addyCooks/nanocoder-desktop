import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {
	type EffectiveTheme,
	resolveTheme,
	type ThemeChoice,
	watchSystemTheme,
} from '@/renderer/theme';

function currentPrefersLight(): boolean {
	return typeof window !== 'undefined' &&
		typeof window.matchMedia === 'function'
		? window.matchMedia('(prefers-color-scheme: light)').matches
		: false;
}

export function useEffectiveTheme(choice: ThemeChoice, loaded: boolean) {
	const [prefersLight, setPrefersLight] = useState(currentPrefersLight);
	const prefersLightRef = useRef(prefersLight);
	prefersLightRef.current = prefersLight;

	useEffect(() => {
		if (
			typeof window === 'undefined' ||
			typeof window.matchMedia !== 'function'
		)
			return;
		const media = window.matchMedia('(prefers-color-scheme: light)');
		setPrefersLight(media.matches);
		return watchSystemTheme(media, setPrefersLight);
	}, []);

	const effectiveTheme = resolveTheme(choice, prefersLight);

	useLayoutEffect(() => {
		if (!loaded) return;
		document.documentElement.dataset.theme = effectiveTheme;
	}, [loaded, effectiveTheme]);

	const applyChoice = useCallback((next: ThemeChoice): EffectiveTheme => {
		const resolved = resolveTheme(next, prefersLightRef.current);
		document.documentElement.dataset.theme = resolved;
		return resolved;
	}, []);

	return {effectiveTheme, applyChoice};
}
