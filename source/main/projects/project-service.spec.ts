import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test, {type ExecutionContext} from 'ava';
import {IpcFailure} from '@/main/ipc/handle-request';
import {FakeClock} from '@/main/nanocoder/fixtures/fake-clock';
import {fakeRuntime} from '@/main/nanocoder/fixtures/fake-project';
import {ProjectSupervisor} from '@/main/nanocoder/supervisor';
import {createProjectService} from '@/main/projects/project-service';
import {desktopStoreFactory} from '@/main/store';
import {createNodeSqliteDriver} from '@/main/store/node-sqlite';
import type {ProjectInfo, SupervisorState} from '@/shared/ipc';

async function fixture(t: ExecutionContext, reuseReady = false) {
	const root = realpathSync.native(
		mkdtempSync(path.join(tmpdir(), 'nd-projects-')),
	);
	const store = await desktopStoreFactory.open({
		databasePath: path.join(root, 'desktop.sqlite'),
		driver: createNodeSqliteDriver(),
	});
	t.teardown(() => {
		store.close();
		rmSync(root, {recursive: true, force: true});
	});
	const calls: string[] = [];
	const announcements: ProjectInfo[] = [];
	const changes: Array<{
		project: ProjectInfo | undefined;
		activeProjectId: string | null;
	}> = [];
	let chosen: string | undefined;
	let picker: (() => Promise<string | undefined>) | undefined;
	let status: SupervisorState['status'] = 'untrusted';
	let beforeProbe: ((project: ProjectInfo) => Promise<void>) | undefined;
	let beforeStop: ((projectId: string) => Promise<void>) | undefined;
	const abort = new AbortController();
	let ready: SupervisorState | undefined;
	const activeProject = {
		readyActiveProject: (id: string) =>
			reuseReady && ready?.projectId === id ? ready : undefined,
	};
	const service = createProjectService({
		...activeProject,
		store,
		chooseRoot: () => picker?.() ?? Promise.resolve(chosen),
		signal: () => abort.signal,
		announceProject: project => announcements.push(project),
		projectsChanged: projectId =>
			changes.push({
				project: store.projects.get(projectId),
				activeProjectId: store.getUiState().activeProjectId,
			}),
		supervisor: {
			probeProject: async (project, options) => {
				options?.beginProbe({ownsEntry: () => true, isReady: () => true});
				calls.push('probe');
				await beforeProbe?.(project);
				const state: SupervisorState = {
					projectId: project.id,
					status,
					reason: status === 'untrusted' ? 'Trust cancelled' : null,
					runtime: null,
					agent: null,
					gates: null,
					activeThreadId: null,
					exit: null,
					restart: {attempt: 0, limit: 0, nextAttemptAt: null},
				};
				ready = state.status === 'ready' ? state : undefined;
				return state;
			},
			stop: async projectId => {
				calls.push('stop');
				await beforeStop?.(projectId);
				return {} as SupervisorState;
			},
		},
	});
	return {
		root,
		store,
		calls,
		announcements,
		changes,
		service,
		abort,
		picker: (callback: () => Promise<string | undefined>) => {
			picker = callback;
		},
		beforeStop: (callback: (projectId: string) => Promise<void>) => {
			beforeStop = callback;
		},
		outcome: (value: SupervisorState['status']) => {
			status = value;
		},
		beforeProbe: (callback: (project: ProjectInfo) => Promise<void>) => {
			beforeProbe = callback;
		},
		choose: (folder: string | undefined) => {
			chosen = folder;
		},
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(done => {
		resolve = done;
	});
	return {promise, resolve};
}

test('recents invalidations follow committed add, open and locate without selecting additions', async t => {
	const {root, choose, service, store, outcome, changes, announcements} =
		await fixture(t);
	const folder = path.join(root, 'project');
	mkdirSync(folder);
	choose(folder);
	const added = await service.addProject({});
	if (added.status !== 'selected') return t.fail();
	t.deepEqual(changes, [{project: added.project, activeProjectId: null}]);
	t.deepEqual(announcements, []);
	outcome('ready');
	await service.openProject({projectId: added.project.id});
	t.deepEqual(changes[1], {
		project: store.projects.get(added.project.id),
		activeProjectId: added.project.id,
	});
	t.true(changes[1]?.project?.trusted);
	const moved = path.join(root, 'moved');
	renameSync(folder, moved);
	choose(moved);
	await service.locateProject({projectId: added.project.id});
	t.deepEqual(changes[2], {
		project: store.projects.get(added.project.id),
		activeProjectId: added.project.id,
	});
	t.is(changes[2]?.project?.canonicalRoot, moved);
	t.false(changes[2]?.project?.trusted);
	t.is(changes.length, 3);
});

test('cancelled, failed and refused operations publish no recents invalidation', async t => {
	const {root, choose, service, changes} = await fixture(t);
	await service.addProject({});
	choose(path.join(root, 'missing'));
	await t.throwsAsync(service.addProject({}));
	t.deepEqual(changes, []);
	choose(root);
	const added = await service.addProject({});
	if (added.status !== 'selected') return t.fail();
	changes.length = 0;
	await service.addProject({});
	await service.openProject({projectId: added.project.id});
	choose(undefined);
	await service.locateProject({projectId: added.project.id});
	choose(path.join(root, 'missing'));
	await t.throwsAsync(service.locateProject({projectId: added.project.id}));
	await t.throwsAsync(
		service.openProject({projectId: '11111111-1111-4111-8111-111111111111'}),
	);
	t.deepEqual(changes, []);
});

test('a failed active-project commit never publishes successful-open invalidation', async t => {
	const {root, choose, service, store, outcome, changes} = await fixture(t);
	choose(root);
	const added = await service.addProject({});
	if (added.status !== 'selected') return t.fail();
	changes.length = 0;
	outcome('ready');
	store.updateUiState = () => {
		throw new Error('fixture commit refusal');
	};
	await t.throwsAsync(service.openProject({projectId: added.project.id}));
	t.deepEqual(changes, []);
});

for (const operation of ['add', 'locate'] as const) {
	test(`a failed ${operation} metadata commit publishes no recents invalidation`, async t => {
		const {root, choose, service, store, changes} = await fixture(t);
		choose(root);
		const added = await service.addProject({});
		if (added.status !== 'selected') return t.fail();
		const target = path.join(root, 'other');
		mkdirSync(target);
		choose(target);
		changes.length = 0;
		store.projects.save = () => {
			throw new Error('fixture metadata refusal');
		};
		await t.throwsAsync(
			operation === 'add'
				? service.addProject({})
				: service.locateProject({projectId: added.project.id}),
		);
		t.deepEqual(changes, []);
		t.deepEqual(store.projects.get(added.project.id), added.project);
	});
}

test('picker cancellation does not save or start a project (CHAT-01)', async t => {
	const {service, store, calls} = await fixture(t);
	t.deepEqual(await service.addProject({}), {status: 'cancelled'});
	t.deepEqual(store.projects.list(), []);
	t.deepEqual(calls, []);
});

test('opening an unknown project refuses before a probe (CHAT-01)', async t => {
	const {service, calls} = await fixture(t);
	const error = await t.throwsAsync(
		service.openProject({projectId: '11111111-1111-4111-8111-111111111111'}),
		{instanceOf: IpcFailure},
	);
	t.is((error as IpcFailure).code, 'NOT_FOUND');
	t.deepEqual(calls, []);
});

test('opening announces the real stored project before probing its process', async t => {
	const {root, choose, service, store, beforeProbe, announcements} =
		await fixture(t);
	const folder = path.join(root, 'project');
	mkdirSync(folder);
	choose(folder);
	const selected = await service.addProject({});
	if (selected.status !== 'selected') return t.fail();
	beforeProbe(async project => {
		t.deepEqual(announcements, [store.projects.get(project.id)]);
	});
	await service.openProject({projectId: selected.project.id});
	t.is(announcements[0]?.id, selected.project.id);
	t.is(announcements[0]?.trusted, false);
	t.is(announcements[0]?.availability, 'available');
});

for (const changed of [false, true]) {
	test(`opening a ${changed ? 'replaced' : 'missing'} root refuses before a probe (SEC-17)`, async t => {
		const {root, choose, service, store, calls} = await fixture(t);
		const folder = path.join(root, 'project');
		mkdirSync(folder);
		choose(folder);
		const added = await service.addProject({});
		if (added.status !== 'selected') return t.fail();
		renameSync(folder, `${folder}-moved`);
		if (changed)
			symlinkSync(
				`${folder}-moved`,
				folder,
				process.platform === 'win32' ? 'junction' : 'dir',
			);
		const error = await t.throwsAsync(
			service.openProject({projectId: added.project.id}),
			{instanceOf: IpcFailure},
		);
		t.is((error as IpcFailure).code, 'DENIED');
		t.false(store.projects.get(added.project.id)?.trusted);
		t.deepEqual(calls, []);
	});
}

test('an untrusted outcome keeps desktop trust false without opening a session (DEC-30)', async t => {
	const {root, choose, service, store, calls} = await fixture(t);
	choose(root);
	const added = await service.addProject({});
	if (added.status !== 'selected') return t.fail();
	store.projects.save({...added.project, trusted: true});
	t.deepEqual(await service.openProject({projectId: added.project.id}), {
		status: 'untrusted',
		message: 'Trust cancelled',
	});
	t.false(store.projects.get(added.project.id)?.trusted);
	t.deepEqual(calls, ['probe']);
});

test('a ready probe grants desktop trust and records the active recent project (CHAT-02)', async t => {
	const {root, choose, service, store, outcome, beforeProbe, calls} =
		await fixture(t);
	choose(root);
	const added = await service.addProject({});
	if (added.status !== 'selected') return t.fail();
	outcome('ready');
	store.projects.save({
		...added.project,
		lastOpenedAt: '2020-01-01T00:00:00.000Z',
	});
	beforeProbe(async project => {
		t.false(project.trusted);
		t.false(store.projects.get(project.id)?.trusted);
	});
	const result = await service.openProject({projectId: added.project.id});
	t.is(result.status, 'opened');
	t.true(store.projects.get(added.project.id)?.trusted);
	t.is(store.getUiState().activeProjectId, added.project.id);
	t.not(
		store.projects.get(added.project.id)?.lastOpenedAt,
		'2020-01-01T00:00:00.000Z',
	);
	t.deepEqual(calls, ['probe']);
});

test('opening the active ready project keeps its trusted process (CHAT-02)', async t => {
	const {root, choose, service, outcome, calls, announcements} = await fixture(
		t,
		true,
	);
	choose(root);
	const added = await service.addProject({});
	if (added.status !== 'selected') return t.fail();
	outcome('ready');
	const request = {projectId: added.project.id};
	const first = await service.openProject(request);
	t.deepEqual(await service.openProject(request), first);
	t.deepEqual(calls, ['probe']);
	t.is(announcements.length, 1);
});

test('reopening refuses a ready project whose folder became unavailable after validation (SEC-17)', async t => {
	const {root, choose, service, outcome, calls, store} = await fixture(t, true);
	choose(root);
	const added = await service.addProject({});
	if (added.status !== 'selected') return t.fail();
	outcome('ready');
	const request = {projectId: added.project.id};
	await service.openProject(request);
	const get = store.projects.get.bind(store.projects);
	let reads = 0;
	store.projects.get = id => {
		const project = get(id);
		if (++reads === 2 && project) return {...project, availability: 'missing'};
		return project;
	};
	await t.throwsAsync(service.openProject(request), {code: 'DENIED'});
	t.deepEqual(calls, ['probe']);
});

const probeRuntime = {
	...fakeRuntime,
	source: 'override' as const,
	version: '9.9.9',
	nodeVersion: process.version,
};

for (const outcome of ['stop', 'replace', 'crash'] as const) {
	test(`a ready probe followed by ${outcome} cannot commit trust or stop a replacement`, async t => {
		const {store, root} = await fixture(t);
		const clock = new FakeClock();
		const supervisor = new ProjectSupervisor({
			clock,
			clientInfo: {name: 'test', version: '0'},
			confirmTrust: async () => false,
			resolveRuntime: async () => ({ok: true, runtime: probeRuntime}),
		});
		t.teardown(() => supervisor.close());
		let cleanup = 0;
		const service = createProjectService({
			store,
			chooseRoot: async () => root,
			supervisor: {
				stop: id => {
					cleanup++;
					return supervisor.stop(id);
				},
				probeProject: async (...args) => {
					const state = await supervisor.probeProject(...args);
					const project = args[0];
					if (outcome === 'stop') {
						// Stop at the metadata read immediately after the final realpath check.
						const get = store.projects.get.bind(store.projects);
						store.projects.get = id => {
							store.projects.get = get;
							void supervisor.stop(project.id);
							return get(id);
						};
					} else if (outcome === 'replace') {
						await supervisor.stop(project.id);
						await supervisor.probeProject(project);
					} else {
						const session = await supervisor
							.getConnection(project.id)
							.newSession('normal');
						const failed = deferred<void>();
						const off = supervisor.subscribe(event => {
							if (
								event.type === 'supervisor' &&
								event.state.restart.nextAttemptAt
							)
								failed.resolve();
						});
						await t.throwsAsync(
							supervisor.prompt(project.id, session.id, 'synthetic'),
						);
						await failed.promise;
						off();
					}
					return state;
				},
			},
		});
		writeFileSync(path.join(root, '.fake-nanocoder'), 'die-in-turn');
		const selected = await service.addProject({});
		if (selected.status !== 'selected') return t.fail();
		const projectId = selected.project.id;
		await t.throwsAsync(service.openProject({projectId}), {code: 'DENIED'});
		t.false(store.projects.get(projectId)?.trusted);
		t.is(store.getUiState().activeProjectId, null);
		t.is(cleanup, outcome === 'crash' ? 1 : 0);
		if (outcome === 'replace')
			t.is(supervisor.getState(projectId).status, 'ready');
		if (outcome === 'crash') {
			clock.advance(1000);
			t.is(supervisor.getState(projectId).status, 'stopped');
		}
	});
}

test('reopening a crashed folder lets its in-flight recovery finish under its existing trust', async t => {
	const {store, root} = await fixture(t);
	const clock = new FakeClock();
	const restoring = deferred<void>();
	const release = deferred<void>();
	const probing = deferred<void>();
	const supervisor = new ProjectSupervisor({
		clock,
		clientInfo: {name: 'test', version: '0'},
		confirmTrust: async () => false,
		resolveRuntime: async () => ({
			ok: true,
			runtime: probeRuntime,
		}),
		recover: async project => {
			restoring.resolve();
			await release.promise;
			if (!store.projects.get(project.id)?.trusted)
				throw new IpcFailure('DENIED', 'The project session changed');
		},
	});
	t.teardown(() => supervisor.close());
	const service = createProjectService({
		store,
		chooseRoot: async () => root,
		supervisor: {
			stop: id => supervisor.stop(id),
			probeProject: (...args) => {
				const result = supervisor.probeProject(...args);
				if (supervisor.getState(args[0].id).restart.attempt > 0)
					probing.resolve();
				return result;
			},
		},
	});
	writeFileSync(path.join(root, '.fake-nanocoder'), 'die-in-turn');
	const selected = await service.addProject({});
	if (selected.status !== 'selected') return t.fail();
	const projectId = selected.project.id;
	await service.openProject({projectId});
	const session = await supervisor
		.getConnection(projectId)
		.newSession('normal');
	const exited = deferred<void>();
	const off = supervisor.subscribe(event => {
		if (
			event.type === 'supervisor' &&
			event.state.status === 'failed' &&
			event.state.restart.nextAttemptAt
		)
			exited.resolve();
	});
	await t.throwsAsync(supervisor.prompt(projectId, session.id, 'synthetic'));
	await exited.promise;
	off();
	clock.advance(1000);
	await restoring.promise;
	const reopened = service.openProject({projectId});
	try {
		await probing.promise;
	} finally {
		release.resolve();
	}
	t.is((await reopened).status, 'opened');
	t.true(store.projects.get(projectId)?.trusted);
	t.is(supervisor.getState(projectId).status, 'ready');
});

test('a root changed during trust confirmation cannot retain a running process or gain trust (SEC-03)', async t => {
	const {root, choose, service, store, outcome, beforeProbe, calls} =
		await fixture(t);
	const folder = path.join(root, 'project');
	mkdirSync(folder);
	choose(folder);
	const added = await service.addProject({});
	if (added.status !== 'selected') return t.fail();
	outcome('ready');
	beforeProbe(async () => {
		renameSync(folder, `${folder}-moved`);
		symlinkSync(
			`${folder}-moved`,
			folder,
			process.platform === 'win32' ? 'junction' : 'dir',
		);
	});
	const error = await t.throwsAsync(
		service.openProject({projectId: added.project.id}),
		{instanceOf: IpcFailure},
	);
	t.is((error as IpcFailure).code, 'DENIED');
	t.false(store.projects.get(added.project.id)?.trusted);
	t.deepEqual(calls, ['probe', 'stop']);
});

test('adding a symlinked non-Git folder saves its canonical root and equal session cwd (CHAT-01)', async t => {
	const {root, choose, service, store, calls} = await fixture(t);
	const folder = path.join(root, 'project');
	mkdirSync(folder);
	const link = path.join(root, 'alias');
	symlinkSync(folder, link, process.platform === 'win32' ? 'junction' : 'dir');
	choose(link);
	const result = await service.addProject({});
	t.is(result.status, 'selected');
	if (result.status !== 'selected') return;
	t.is(result.project.canonicalRoot, folder);
	t.is(result.project.sessionCwd, folder);
	t.is(result.project.displayName, 'project');
	t.regex(result.project.id, /^[\da-f-]{36}$/);
	t.false(result.project.trusted);
	t.is(result.project.defaultMode, 'normal');
	t.deepEqual(store.projects.get(result.project.id), result.project);
	t.deepEqual(calls, []);
});

for (const kind of ['missing', 'file', 'relative'] as const) {
	test(`adding a ${kind} picker result is refused without saving or launching (SEC-03)`, async t => {
		const {root, choose, service, store, calls} = await fixture(t);
		const selected = kind === 'relative' ? '.' : path.join(root, kind);
		if (kind === 'file') writeFileSync(selected, 'fixture');
		choose(selected);
		const error = await t.throwsAsync(service.addProject({}), {
			instanceOf: IpcFailure,
		});
		t.is((error as IpcFailure).code, 'DENIED');
		t.deepEqual(store.projects.list(), []);
		t.deepEqual(calls, []);
	});
}

test('adding the same canonical folder reuses its project without changing recency (CHAT-01)', async t => {
	const {root, choose, service, store} = await fixture(t);
	choose(root);
	const first = await service.addProject({});
	t.is(first.status, 'selected');
	const second = await service.addProject({});
	t.deepEqual(second, first);
	t.is(store.projects.list().length, 1);
});

test('locating a moved project stops its old process before changing paths and clears trust (CHAT-01)', async t => {
	const {root, choose, service, store, calls, beforeStop} = await fixture(t);
	const old = path.join(root, 'old');
	const moved = path.join(root, 'moved');
	mkdirSync(old);
	choose(old);
	const added = await service.addProject({});
	if (added.status !== 'selected') return t.fail();
	store.projects.save({...added.project, trusted: true});
	renameSync(old, moved);
	const link = path.join(root, 'new-alias');
	symlinkSync(moved, link, process.platform === 'win32' ? 'junction' : 'dir');
	beforeStop(async id => {
		t.is(store.projects.get(id)?.canonicalRoot, old);
	});
	choose(link);
	const result = await service.locateProject({projectId: added.project.id});
	t.is(result.status, 'selected');
	if (result.status !== 'selected') return;
	t.is(result.project.id, added.project.id);
	t.is(result.project.createdAt, added.project.createdAt);
	t.is(result.project.canonicalRoot, moved);
	t.is(result.project.sessionCwd, moved);
	t.false(result.project.trusted);
	t.deepEqual(calls, ['stop']);
});

for (const kind of ['cancelled', 'missing', 'file', 'duplicate'] as const) {
	test(`a ${kind} locate selection leaves the original project untouched (SEC-03)`, async t => {
		const {root, choose, service, store, calls} = await fixture(t);
		choose(root);
		const added = await service.addProject({});
		if (added.status !== 'selected') return t.fail();
		const target = path.join(root, kind);
		if (kind === 'file') writeFileSync(target, 'fixture');
		if (kind === 'duplicate') {
			mkdirSync(target);
			choose(target);
			await service.addProject({});
		}
		choose(kind === 'cancelled' ? undefined : target);
		if (kind === 'cancelled') {
			t.deepEqual(await service.locateProject({projectId: added.project.id}), {
				status: 'cancelled',
			});
		} else {
			const error = await t.throwsAsync(
				service.locateProject({projectId: added.project.id}),
				{instanceOf: IpcFailure},
			);
			t.is((error as IpcFailure).code, 'DENIED');
		}
		t.deepEqual(store.projects.get(added.project.id), added.project);
		t.deepEqual(calls, []);
	});
}

test('concurrent picker operations are refused rather than opening another dialog (SEC-17)', async t => {
	const {service, picker, store} = await fixture(t);
	const entered = deferred<void>();
	const selected = deferred<string | undefined>();
	let first = true;
	picker(() => {
		if (!first) return Promise.resolve(undefined);
		first = false;
		entered.resolve();
		return selected.promise;
	});
	const pending = service.addProject({});
	await entered.promise;
	try {
		const error = await t.throwsAsync(service.addProject({}), {
			instanceOf: IpcFailure,
		});
		t.is((error as IpcFailure).code, 'BUSY');
	} finally {
		selected.resolve(undefined);
		await pending;
	}
	t.is(store.projects.list().length, 0);
});

test('a late picker selection after renderer detachment cannot save or launch (SEC-17)', async t => {
	const {root, service, picker, abort, store, calls} = await fixture(t);
	const selected = deferred<string | undefined>();
	picker(() => selected.promise);
	const request = service.addProject({});
	abort.abort();
	selected.resolve(root);
	const error = await t.throwsAsync(request, {instanceOf: IpcFailure});
	t.is((error as IpcFailure).code, 'AGENT_UNAVAILABLE');
	t.is(store.projects.list().length, 0);
	t.deepEqual(calls, []);
});

test('picker failures return a fixed refusal without exposing their inputs (SEC-07)', async t => {
	const {service, picker} = await fixture(t);
	picker(async () => {
		throw new Error('fixture-sensitive-value');
	});
	const error = await t.throwsAsync(service.addProject({}), {
		instanceOf: IpcFailure,
	});
	t.false(error?.message.includes('fixture-sensitive-value'));
});

test('unsupported or failed probes refuse opening without trust; later actions stay unavailable (ACP-04)', async t => {
	const {root, choose, service, store, outcome} = await fixture(t);
	choose(root);
	const added = await service.addProject({});
	if (added.status !== 'selected') return t.fail();
	for (const [status, code] of [
		['unsupported', 'UNSUPPORTED'],
		['failed', 'AGENT_UNAVAILABLE'],
	] as const) {
		outcome(status);
		await t.throwsAsync(service.openProject({projectId: added.project.id}), {
			code,
			message: 'Nanocoder could not start',
		});
		t.false(store.projects.get(added.project.id)?.trusted);
	}
	for (const action of [
		() => service.removeProject({projectId: added.project.id}),
		() =>
			service.setProjectDefaultMode({
				projectId: added.project.id,
				mode: 'plan',
			} as never),
	])
		await t.throwsAsync(action(), {code: 'UNAVAILABLE'});
});
