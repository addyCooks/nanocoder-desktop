import test from 'ava';
import {inspectorPersistence} from '@/renderer/inspector-persistence';

function fixture(load: Promise<string | null>) {
	const saved: (string | null)[] = [];
	const restored: string[] = [];
	const state = inspectorPersistence<string>({
		load: () => load,
		save: value => saved.push(value),
		restore: value => restored.push(value),
	});
	return {state, saved, restored};
}

test('a panel choice made before the saved state loads wins and is saved once it loads', async t => {
	let resolve!: (value: string | null) => void;
	const {state, saved, restored} = fixture(
		new Promise(done => {
			resolve = done;
		}),
	);
	state.changed('files');
	state.changed(null);
	t.deepEqual(saved, []);
	resolve('browser');
	await state.ready;
	t.deepEqual(restored, []);
	t.deepEqual(saved, [null]);
	state.changed('review');
	t.deepEqual(saved, [null, 'review']);
});

test('with no choice yet, the saved panel is restored and later choices are saved', async t => {
	const {state, saved, restored} = fixture(Promise.resolve('browser'));
	await state.ready;
	t.deepEqual(restored, ['browser']);
	t.deepEqual(saved, []);
	state.changed('files');
	t.deepEqual(saved, ['files']);
});

test('a failed load still lets panel choices be saved', async t => {
	const {state, saved, restored} = fixture(Promise.reject(new Error('ipc')));
	state.changed('review');
	await state.ready;
	t.deepEqual(restored, []);
	t.deepEqual(saved, ['review']);
	state.changed(null);
	t.deepEqual(saved, ['review', null]);
});
