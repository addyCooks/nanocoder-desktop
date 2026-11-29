import test from 'ava';
import {FakeClock} from '@/main/nanocoder/fixtures/fake-clock';
import {createThreadUndo} from '@/main/threads/thread-undo';

const target = {projectId: 'project', threadId: 'thread'};

test('only the latest offer for a thread can be used, with its exact scope and deadline', t => {
	const clock = new FakeClock();
	const undo = createThreadUndo(clock, {
		nextRemovalExpiry: () => undefined,
		purgeExpiredRemovals() {},
	});
	const first = undo.record(target, {kind: 'archive', previous: 'active'});
	const latest = undo.record(target, {kind: 'unarchive', previous: 'archived'});
	t.throws(() => undo.get(first), {code: 'DENIED'});
	t.throws(() => undo.get({...latest, projectId: 'foreign'}), {code: 'DENIED'});
	clock.advance(4999);
	t.is(undo.get(latest).change.kind, 'unarchive');
	clock.advance(1);
	t.throws(() => undo.get(latest), {code: 'DENIED'});
	t.is(clock.pending, 0);
});

test('a removal that survived restart is purged at its original deadline', t => {
	const clock = new FakeClock();
	const deadline = clock.now() + 1000;
	const purges: number[] = [];
	const undo = createThreadUndo(clock, {
		nextRemovalExpiry: () => (purges.length ? undefined : deadline),
		purgeExpiredRemovals: time => {
			purges.push(time);
		},
	});
	clock.advance(999);
	t.deepEqual(purges, []);
	clock.advance(1);
	t.deepEqual(purges, [deadline]);
	undo.dispose();
	t.is(clock.pending, 0);
});
