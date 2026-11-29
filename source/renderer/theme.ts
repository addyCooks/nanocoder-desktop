export type ThemeChoice = 'dark' | 'light' | 'system';
export type EffectiveTheme = 'dark' | 'light';

type ThemeListener = (event: {matches: boolean}) => void;

export interface MediaQueryListLike {
	matches: boolean;
	addEventListener(type: 'change', listener: ThemeListener): void;
	removeEventListener(type: 'change', listener: ThemeListener): void;
}

export function resolveTheme(
	choice: ThemeChoice,
	prefersLight: boolean,
): EffectiveTheme {
	if (choice === 'system') return prefersLight ? 'light' : 'dark';
	return choice;
}

export function nextToggleTheme(effective: EffectiveTheme): EffectiveTheme {
	return effective === 'dark' ? 'light' : 'dark';
}

export function describeTheme(
	choice: ThemeChoice,
	effective: EffectiveTheme,
): string {
	return choice === 'system' ? `system (${effective})` : effective;
}

export function watchSystemTheme(
	media: MediaQueryListLike | null | undefined,
	onChange: (prefersLight: boolean) => void,
): () => void {
	if (!media) return () => {};
	const listener: ThemeListener = event => onChange(event.matches);
	media.addEventListener('change', listener);
	return () => media.removeEventListener('change', listener);
}
