import {randomUUID} from 'node:crypto';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test, {type ExecutionContext} from 'ava';
import {FakeClock} from '@/main/nanocoder/fixtures/fake-clock';
import {desktopStoreFactory} from '@/main/store';
import {createNodeSqliteDriver} from '@/main/store/node-sqlite';
import {createThreadMetadata} from '@/main/threads/thread-metadata';
import type {ProjectInfo, ThreadInfo, ThreadUndoOffer} from '@/shared/ipc';

async function fixture(t: ExecutionContext) {
	const root = realpathSync.native(
		mkdtempSync(path.join(tmpdir(), 'nd-metadata-')),
	);
	const store = await desktopStoreFactory.open({
		databasePath: path.join(root, 'desktop.sqlite'),
		driver: createNodeSqliteDriver(),
	});
	t.teardown(() => {
		store.close();
		rmSync(root, {recursive: true, force: true});
	});
	const project: ProjectInfo = {
		id: randomUUID(),
		canonicalRoot: root,
		sessionCwd: root,
		displayName: 'project',
		trusted: true,
		defaultMode: 'normal',
		availability: 'available',
		createdAt: '2026-10-30T00:00:00.000Z',
		lastOpenedAt: '2026-10-30T00:00:00.000Z',
	};
	store.projects.save(project);
	const thread: ThreadInfo = {
		id: randomUUID(),
		projectId: project.id,
		nanocoderSessionId: null,
		title: 'first title',
		archiveState: 'active',
		runState: 'new',
		lastActivityAt: '2026-10-30T00:00:00.000Z',
		sessionCwd: root,
		mode: 'normal',
		viewOnlyReason: null,
	};
	store.threads.save(thread);
	const state = {
		active: null as string | null,
		resuming: false,
		preparing: false,
	};
	const log: string[] = [];
	const offers: ThreadUndoOffer[] = [];
	const selected: string[] = [];
	const clock = new FakeClock();
	const metadata = createThreadMetadata({
		store,
		supervisor: {
			getState: () => ({activeThreadId: state.active}) as never,
			publishThreadRemoved: (projectId, threadId) =>
				log.push(`removed ${projectId}/${threadId}`),
		},
		operations: {
			removeOwnedThread: (_lease, work) => work(),
			invalidateThread: (_projectId, threadId) =>
				log.push(`invalidate ${threadId}`),
			assertMetadataCurrent: () => {},
		},
		runMetadataOperation: ((
			_projectId: string,
			_kind: string,
			work: (lease: never) => Promise<unknown>,
		) => work({} as never)) as never,
		recorder: {forget: threadId => log.push(`recorder ${threadId}`)},
		resume: {
			forget: request => log.push(`resume ${request.threadId}`),
			isResuming: () => state.resuming,
		},
		undoClock: clock,
		getThread: ({projectId, threadId}) => {
			const found = store.threads.get(projectId, threadId);
			if (!found) throw new Error('missing thread');
			return found;
		},
		saveThread: row => {
			store.threads.save(row);
			return row;
		},
		presentThread: row => row,
		publishThread: row => row,
		attachProject: projectId => log.push(`attach ${projectId}`),
		isPreparing: () => state.preparing,
		onUndoOffered: offer => offers.push(offer),
		onThreadSelected: (projectId, threadId) =>
			selected.push(`${projectId}/${threadId}`),
	});
	t.teardown(() => metadata.dispose());
	return {
		store,
		project,
		thread,
		metadata,
		state,
		log,
		offers,
		selected,
		clock,
		request: {projectId: project.id, threadId: thread.id},
	};
}

test('CHAT-17 a thread is not changed while it is working, resuming, preparing or mutating', async t => {
	const f = await fixture(t);
	t.notThrows(() => f.metadata.assertMutable(f.thread));
	f.state.resuming = true;
	t.throws(() => f.metadata.assertMutable(f.thread), {code: 'BUSY'});
	f.state.resuming = false;
	f.state.preparing = true;
	t.throws(() => f.metadata.assertMutable(f.thread), {code: 'BUSY'});
	f.state.preparing = false;
	f.state.active = 'session-1';
	t.notThrows(() => f.metadata.assertMutable(f.thread));
	t.throws(
		() =>
			f.metadata.assertMutable({...f.thread, nanocoderSessionId: 'session-1'}),
		{code: 'BUSY'},
	);
});

test('CHAT-17 a thread stays busy for as long as its change is in flight, even if the change fails', async t => {
	const f = await fixture(t);
	let release!: () => void;
	const held = f.metadata.mutating(
		f.thread.id,
		() => new Promise<string>(resolve => (release = () => resolve('done'))),
	);
	t.throws(() => f.metadata.assertMutable(f.thread), {code: 'BUSY'});
	release();
	t.is(await held, 'done');
	t.notThrows(() => f.metadata.assertMutable(f.thread));
	await t.throwsAsync(
		f.metadata.mutating(f.thread.id, async () => {
			throw new Error('failed');
		}),
		{message: 'failed'},
	);
	t.notThrows(() => f.metadata.assertMutable(f.thread));
});

test('CHAT-22 detaching releases every thread that was busy', async t => {
	const f = await fixture(t);
	void f.metadata.mutating(f.thread.id, () => new Promise<void>(() => {}));
	t.throws(() => f.metadata.assertMutable(f.thread), {code: 'BUSY'});
	f.metadata.detached();
	t.notThrows(() => f.metadata.assertMutable(f.thread));
});

test('CHAT-03 selecting a thread makes it the active one once and attaches its project', async t => {
	const f = await fixture(t);
	f.metadata.select(f.request);
	f.metadata.select(f.request);
	const ui = f.store.getUiState();
	t.is(ui.activeProjectId, f.project.id);
	t.is(ui.activeThreadId, f.thread.id);
	t.deepEqual(ui.openThreadIds, [f.thread.id]);
	t.deepEqual(f.selected, [
		`${f.project.id}/${f.thread.id}`,
		`${f.project.id}/${f.thread.id}`,
	]);
	t.deepEqual(f.log, [`attach ${f.project.id}`, `attach ${f.project.id}`]);
});

test('CHAT-14 removing a thread forgets it everywhere and offers an undo that brings it back', async t => {
	const f = await fixture(t);
	f.metadata.select(f.request);
	t.is(await f.metadata.remove(f.request), null);
	t.is(f.store.threads.get(f.project.id, f.thread.id), undefined);
	t.deepEqual(f.store.getUiState().openThreadIds, []);
	t.is(f.store.getUiState().activeThreadId, null);
	t.true(f.log.includes(`invalidate ${f.thread.id}`));
	t.true(f.log.includes(`resume ${f.thread.id}`));
	t.true(f.log.includes(`recorder ${f.thread.id}`));
	t.true(f.log.includes(`removed ${f.project.id}/${f.thread.id}`));
	t.is(f.offers.length, 1);
	t.is(f.offers[0].kind, 'remove');
	const restored = await f.metadata.undo({
		...f.request,
		token: f.offers[0].token,
	});
	t.is(restored.thread.id, f.thread.id);
	t.false(restored.selected);
	t.truthy(f.store.threads.get(f.project.id, f.thread.id));
});

test('CHAT-14 a removal cannot be undone once its window has passed', async t => {
	const f = await fixture(t);
	await f.metadata.remove(f.request);
	f.clock.advance(60 * 60 * 1000);
	await t.throwsAsync(
		f.metadata.undo({...f.request, token: f.offers[0].token}),
		{instanceOf: Error},
	);
	t.is(f.store.threads.get(f.project.id, f.thread.id), undefined);
});

test('CHAT-14 CHAT-17 removing a busy thread is refused and changes nothing', async t => {
	const f = await fixture(t);
	f.state.preparing = true;
	await t.throwsAsync(f.metadata.remove(f.request), {code: 'BUSY'});
	t.truthy(f.store.threads.get(f.project.id, f.thread.id));
	t.deepEqual(f.offers, []);
});

test('CHAT-13 archiving offers an undo only when the state changed, and undoing it selects the thread', async t => {
	const f = await fixture(t);
	const archived = await f.metadata.archive({...f.request, archived: true});
	t.is(archived.archiveState, 'archived');
	t.is(f.offers.length, 1);
	t.is(f.offers[0].kind, 'archive');
	await f.metadata.archive({...f.request, archived: true});
	t.is(f.offers.length, 1);
	f.store.updateUiState({activeProjectId: f.project.id});
	const restored = await f.metadata.undo({
		...f.request,
		token: f.offers[0].token,
	});
	t.is(restored.thread.archiveState, 'active');
	t.true(restored.selected);
	t.is(f.store.getUiState().activeThreadId, f.thread.id);
});

test('CHAT-12 renaming a thread that was never saved keeps the title it had for the undo', async t => {
	const f = await fixture(t);
	const renamed = await f.metadata.renameUnsaved(f.request, {
		...f.request,
		title: 'second title',
		manuallySet: true,
	});
	t.is(renamed.title, 'second title');
	t.true(f.store.threads.getTitleManuallySet(f.project.id, f.thread.id));
	t.is(f.offers[0].kind, 'rename');
	const restored = await f.metadata.undo({
		...f.request,
		token: f.offers[0].token,
	});
	t.is(restored.thread.title, 'first title');
	t.false(f.store.threads.getTitleManuallySet(f.project.id, f.thread.id));
});

test('CHAT-12 a rename cannot be undone after the title was changed again', async t => {
	const f = await fixture(t);
	await f.metadata.renameUnsaved(f.request, {
		...f.request,
		title: 'second title',
		manuallySet: true,
	});
	const offer = f.offers[0];
	await f.metadata.renameUnsaved(f.request, {
		...f.request,
		title: 'third title',
		manuallySet: true,
	});
	await t.throwsAsync(f.metadata.undo({...f.request, token: offer.token}), {
		instanceOf: Error,
	});
	t.is(f.store.threads.get(f.project.id, f.thread.id)?.title, 'third title');
});
