import test from 'ava';
import {
	describeTheme,
	type MediaQueryListLike,
	nextToggleTheme,
	resolveTheme,
	watchSystemTheme,
} from '@/renderer/theme';

function fakeMedia(matches = false) {
	const listeners = new Set<(event: {matches: boolean}) => void>();
	const media: MediaQueryListLike = {
		matches,
		addEventListener: (_type, listener) => {
			listeners.add(listener);
		},
		removeEventListener: (_type, listener) => {
			listeners.delete(listener);
		},
	};
	return {
		media,
		listeners,
		emit(next: boolean) {
			media.matches = next;
			for (const listener of [...listeners]) listener({matches: next});
		},
	};
}

test('a dark or light choice ignores the operating system', t => {
	t.is(resolveTheme('dark', true), 'dark');
	t.is(resolveTheme('dark', false), 'dark');
	t.is(resolveTheme('light', true), 'light');
	t.is(resolveTheme('light', false), 'light');
});

test('the system choice follows the operating system', t => {
	t.is(resolveTheme('system', true), 'light');
	t.is(resolveTheme('system', false), 'dark');
});

test('a live operating system change reaches the listener', t => {
	const fake = fakeMedia(false);
	const seen: boolean[] = [];
	watchSystemTheme(fake.media, prefersLight => seen.push(prefersLight));
	fake.emit(true);
	fake.emit(false);
	t.deepEqual(seen, [true, false]);
	t.deepEqual(
		seen.map(prefersLight => resolveTheme('system', prefersLight)),
		['light', 'dark'],
	);
});

test('the cleanup removes the listener, so later changes are ignored', t => {
	const fake = fakeMedia(false);
	const seen: boolean[] = [];
	const stop = watchSystemTheme(fake.media, prefersLight =>
		seen.push(prefersLight),
	);
	t.is(fake.listeners.size, 1);
	stop();
	t.is(fake.listeners.size, 0);
	fake.emit(true);
	t.deepEqual(seen, []);
});

test('a missing media query is watched as nothing', t => {
	t.notThrows(() => watchSystemTheme(null, () => t.fail())());
	t.notThrows(() => watchSystemTheme(undefined, () => t.fail())());
});

test('the toggle moves to the other effective theme', t => {
	t.is(nextToggleTheme('dark'), 'light');
	t.is(nextToggleTheme('light'), 'dark');
});

test('the description names the system choice with its effective theme', t => {
	t.is(describeTheme('system', 'light'), 'system (light)');
	t.is(describeTheme('system', 'dark'), 'system (dark)');
	t.is(describeTheme('dark', 'dark'), 'dark');
	t.is(describeTheme('light', 'light'), 'light');
});
