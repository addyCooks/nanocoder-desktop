import type {BrowserProfileList} from '@/shared/browser';

export function profileLabel(
	current: string,
	profiles: BrowserProfileList | null,
): string {
	if (current === 'project') return "this project's own profile";
	if (current === 'default') return 'the shared default profile';
	if (current === 'incognito') return 'incognito';
	return `the ${profiles?.profiles.find(entry => entry.id === current)?.name ?? 'named'} profile`;
}

export function profileOptions(profiles: BrowserProfileList | null) {
	return [
		{value: 'project', label: "this project's own"},
		{value: 'default', label: 'shared default'},
		...(profiles?.profiles.map(entry => ({
			value: entry.id,
			label: entry.name,
		})) ?? []),
		{value: 'incognito', label: 'incognito, not saved'},
	];
}
