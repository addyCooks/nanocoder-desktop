import {randomUUID} from 'node:crypto';
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import test, {type ExecutionContext} from 'ava';
import {createComposerStateService} from '@/main/composer/composer-state';
import {TurnTracker} from '@/main/git/turn-tracker';
import {IpcFailure} from '@/main/ipc/handle-request';
import {
	markPreDispatchFailure,
	NanocoderFailure,
} from '@/main/nanocoder/acp-client';
import {fakeRuntime} from '@/main/nanocoder/fixtures/fake-project';
import {launchNanocoder} from '@/main/nanocoder/launch';
import {connectProject} from '@/main/nanocoder/open-project';
import {ProjectSupervisor} from '@/main/nanocoder/supervisor';
import {desktopStoreFactory} from '@/main/store';
import {createNodeSqliteDriver} from '@/main/store/node-sqlite';
import {createThreadService} from '@/main/threads/thread-service';
import type {
	PermissionRequestInfo,
	ProjectEvent,
	ProjectInfo,
} from '@/shared/ipc';

function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	const promise = new Promise<T>(done => {
		resolve = done;
	});
	return {promise, resolve};
}

function controlledStdout() {
	const stdout = new PassThrough();
	const launch: typeof launchNanocoder = (...args) => {
		const child = launchNanocoder(...args);
		const source = child.stdout;
		source.on('error', error => stdout.destroy(error));
		source.pipe(stdout);
		// Keep draining the OS pipe so the child can exit normally.
		stdout.once('close', () => source.resume());
		child.stdout = stdout;
		return child;
	};
	return {launch, end: () => stdout.end()};
}

async function setup(
	t: ExecutionContext,
	observe?: (event: ProjectEvent) => void,
	launch?: typeof launchNanocoder,
) {
	const root = realpathSync.native(
		mkdtempSync(path.join(tmpdir(), 'nd-followup-')),
	);
	const projectRoot = path.join(root, 'repo');
	mkdirSync(projectRoot);
	const store = await desktopStoreFactory.open({
		databasePath: path.join(root, 'desktop.sqlite'),
		driver: createNodeSqliteDriver(),
	});
	const project: ProjectInfo = {
		id: randomUUID(),
		canonicalRoot: projectRoot,
		sessionCwd: projectRoot,
		displayName: 'repo',
		trusted: true,
		defaultMode: 'normal',
		lastOpenedAt: '2026-11-28T00:00:00.000Z',
		createdAt: '2026-11-28T00:00:00.000Z',
		availability: 'available',
	};
	store.projects.save(project);
	const supervisor = new ProjectSupervisor({
		connect: launch && (options => connectProject({...options, launch})),
		resolveRuntime: async () => ({
			ok: true,
			runtime: {
				...fakeRuntime,
				nodeVersion: process.version,
				version: '9.9.9',
				source: 'override',
			},
		}),
		clientInfo: {name: 'test', title: 'Test', version: '0.0.0'},
		homeDir: root,
		confirmTrust: async () => true,
	});
	let service!: ReturnType<typeof createThreadService>;
	const composer = createComposerStateService({
		hasThread: (projectId, threadId) =>
			store.threads.get(projectId, threadId) !== undefined,
		isThreadMutable: (projectId, threadId) => {
			const thread = store.threads.get(projectId, threadId);
			return (
				thread !== undefined &&
				thread.runState !== 'view-only' &&
				thread.archiveState !== 'archived'
			);
		},
		activeTurnId: (projectId, threadId) =>
			service.activeTurnId(projectId, threadId),
		isProjectBusy: (projectId, excludeThreadId) =>
			service.isProjectBusy(projectId, excludeThreadId),
	});
	const queuedPermissions: PermissionRequestInfo[] = [];
	const waiters: Array<(request: PermissionRequestInfo) => void> = [];
	const pushPermission = (request: PermissionRequestInfo) => {
		const waiter = waiters.shift();
		if (waiter) waiter(request);
		else queuedPermissions.push(request);
	};
	const nextPermission = () => {
		const ready = queuedPermissions.shift();
		if (ready) return Promise.resolve(ready);
		return new Promise<PermissionRequestInfo>(resolve => {
			waiters.push(resolve);
		});
	};
	service = createThreadService({
		store,
		supervisor,
		onEvent: event => {
			observe?.(event);
			if (event.type !== 'turn') return;
			for (const item of event.events) {
				if (item.type === 'permission') pushPermission(item.request);
			}
		},
		composer,
		onThreadSelected: (projectId, threadId) =>
			composer.holdOtherThreads(projectId, threadId),
	});
	t.teardown(async () => {
		await service.settlePins();
		await supervisor.close();
		composer.dispose();
		service.dispose();
		store.close();
		rmSync(root, {recursive: true, force: true});
	});
	await supervisor.ensureProcess(project);
	service.attachProject(project.id);
	const thread = await service.createThread({projectId: project.id});
	const scope = {projectId: project.id, threadId: thread.id};
	return {
		root,
		project,
		thread,
		scope,
		service,
		store,
		composer: {
			...composer,
			queueFollowUp(request: typeof scope & {text: string}) {
				return composer.queueFollowUp({
					...request,
					turnId:
						service.activeTurnId(request.projectId, request.threadId) ??
						randomUUID(),
				});
			},
		},
		supervisor,
		nextPermission,
	};
}

test('natural end_turn allows one atomic auto-claim of an armed follow-up (#70)', async t => {
	const {scope, service, composer, nextPermission, root, store} =
		await setup(t);
	const original = 'Update both desktop and mobile layouts.';
	const correction = 'QUEUED_FIXTURE_8d39 Only update the mobile layout.';
	const turn = service.promptThread({...scope, text: original});
	const request = await Promise.race([
		nextPermission(),
		turn.then(result => {
			throw new Error(
				`turn ended before permission: ${JSON.stringify(result)}`,
			);
		}),
	]);

	const snapshot = await service.getThreadSnapshot(scope);
	const history = store.threadHistory.read({
		...scope,
		sessionId:
			snapshot.thread.nanocoderSessionId ?? t.fail('expected a session'),
	});
	const storedTurnId =
		history?.turns[0]?.id ?? t.fail('expected a stored turn');
	t.false(JSON.stringify(snapshot).includes(storedTurnId));
	t.truthy(service.activeTurnId(scope.projectId, scope.threadId));
	const queued = composer.queueFollowUp({
		...scope,
		text: correction,
	});
	t.deepEqual(queued.followUp, {text: correction, status: 'armed'});

	for (const file of readdirSync(root).filter(name =>
		name.startsWith('desktop.sqlite'),
	))
		t.false(readFileSync(path.join(root, file)).includes(correction));

	const seenPrompts = async () =>
		(await service.getThreadSnapshot(scope)).events
			.filter(event => event.type === 'user')
			.map(event => event.text);
	t.deepEqual(await seenPrompts(), [original]);

	// While running, auto-claim must not release.
	t.deepEqual(composer.claimFollowUp({...scope, mode: 'auto'}), {
		claimed: false,
		state: {
			followUp: {text: correction, status: 'armed'},
			stashes: [],
			citations: [],
		},
	});

	await service.answerThreadPermission({
		...scope,
		requestId: request.id,
		optionId: 'allow',
	});
	t.deepEqual(await turn, {stopReason: 'end_turn'});

	const claim = composer.claimFollowUp({...scope, mode: 'auto'});
	t.true(claim.claimed);
	if (!claim.claimed) return;
	t.is(claim.text, correction);
	// Claim does not delete until promptThread admits the follow-up turn.
	t.deepEqual(composer.get(scope).followUp, {
		text: correction,
		status: 'armed',
	});
	const nextTurn = service.promptThread({
		...scope,
		text: claim.text,
		followUpClaim: {token: claim.claimToken, mode: 'auto'},
	});
	await t.throwsAsync(
		() =>
			service.promptThread({
				...scope,
				text: claim.text,
				followUpClaim: {token: claim.claimToken, mode: 'auto'},
			}),
		{code: 'BUSY'},
	);

	const nextReq = await Promise.race([
		nextPermission(),
		nextTurn.then(() => null),
	]);
	if (nextReq) {
		await service.answerThreadPermission({
			...scope,
			requestId: nextReq.id,
			optionId: 'allow',
		});
	}
	await nextTurn;
	t.deepEqual(await seenPrompts(), [original, correction]);
	t.is(composer.get(scope).followUp, null);
	// Reusing the old claim token is refused.
	await t.throwsAsync(
		() =>
			service.promptThread({
				...scope,
				text: claim.text,
				followUpClaim: {token: claim.claimToken, mode: 'auto'},
			}),
		{code: 'NOT_FOUND'},
	);
});

test('a failed user-event commit leaves the queued follow-up held and unsent', async t => {
	const {scope, service, store, supervisor, composer, nextPermission} =
		await setup(t);
	const turn = service.promptThread({...scope, text: 'initial prompt'});
	const permission = await nextPermission();
	composer.queueFollowUp({...scope, text: 'keep through a failed commit'});
	await service.answerThreadPermission({
		...scope,
		requestId: permission.id,
		optionId: 'allow',
	});
	await turn;

	const claim = composer.claimFollowUp({...scope, mode: 'auto'});
	if (!claim.claimed) return t.fail('The follow-up was not claimable');
	store.threadHistory.apply = () => {
		throw new Error('The user event could not be committed');
	};
	let dispatched = false;
	supervisor.prompt = async () => {
		dispatched = true;
		return {stopReason: 'end_turn'};
	};
	await t.throwsAsync(() =>
		service.promptThread({
			...scope,
			text: claim.text,
			followUpClaim: {token: claim.claimToken, mode: 'auto'},
		}),
	);
	t.false(dispatched);
	t.deepEqual(composer.get(scope).followUp, {text: claim.text, status: 'held'});
});

test('switching away and back during prompt preparation invalidates an automatic claim', async t => {
	const {scope, service, supervisor, composer, nextPermission} = await setup(t);
	const turn = service.promptThread({...scope, text: 'initial prompt'});
	const permission = await nextPermission();
	composer.queueFollowUp({...scope, text: 'hold after selection changes'});
	await service.answerThreadPermission({
		...scope,
		requestId: permission.id,
		optionId: 'allow',
	});
	await turn;
	const claim = composer.claimFollowUp({...scope, mode: 'auto'});
	if (!claim.claimed) return t.fail('The follow-up was not claimable');

	const reached = deferred<void>();
	const release = deferred<void>();
	const ensure = supervisor.ensureProcess.bind(supervisor);
	supervisor.ensureProcess = async project => {
		reached.resolve();
		await release.promise;
		return ensure(project);
	};
	let dispatched = false;
	supervisor.prompt = async () => {
		dispatched = true;
		return {stopReason: 'end_turn'};
	};
	const sending = t.throwsAsync(
		() =>
			service.promptThread({
				...scope,
				text: claim.text,
				followUpClaim: {token: claim.claimToken, mode: 'auto'},
			}),
		{code: 'NOT_FOUND'},
	);
	try {
		await Promise.race([
			reached.promise,
			sending.then(() => {
				throw new Error(
					'The claim was refused before the test reached preparation',
				);
			}),
		]);
		await service.createThread({projectId: scope.projectId});
		await service.openThread(scope);
	} finally {
		release.resolve();
	}
	await sending;
	t.false(dispatched);
	t.deepEqual(composer.get(scope).followUp, {text: claim.text, status: 'held'});
});

test('cancelling a running turn holds the follow-up so only manual claim releases it (#70)', async t => {
	const {scope, service, composer, nextPermission} = await setup(t);
	const turn = service.promptThread({...scope, text: 'prompt to cancel'});
	await Promise.race([
		nextPermission(),
		turn.then(result => {
			throw new Error(
				`turn ended before permission: ${JSON.stringify(result)}`,
			);
		}),
	]);

	const queued = composer.queueFollowUp({
		...scope,
		text: 'held after cancel',
	});
	t.is(queued.followUp?.status, 'armed');

	await service.cancelThread(scope);
	t.deepEqual(await turn, {stopReason: 'cancelled'});

	t.deepEqual(composer.get(scope).followUp, {
		text: 'held after cancel',
		status: 'held',
	});
	t.deepEqual(composer.claimFollowUp({...scope, mode: 'auto'}), {
		claimed: false,
		state: {
			followUp: {text: 'held after cancel', status: 'held'},
			stashes: [],
			citations: [],
		},
	});
	const claim = composer.claimFollowUp({...scope, mode: 'manual'});
	t.true(claim.claimed);
	if (!claim.claimed) return;
	t.is(claim.text, 'held after cancel');
	// Sending a manual claim consumes it at prompt admission.
	const manualTurn = service.promptThread({
		...scope,
		text: claim.text,
		followUpClaim: {token: claim.claimToken, mode: 'manual'},
	});
	const manualReq = await Promise.race([
		nextPermission(),
		manualTurn.then(() => null),
	]);
	if (manualReq) {
		await service.answerThreadPermission({
			...scope,
			requestId: manualReq.id,
			optionId: 'allow',
		});
	}
	await manualTurn;
	t.is(composer.get(scope).followUp, null);
});

test('follow-ups queued after Cancel stay held when ACP races to end_turn (#70)', async t => {
	const {project, scope, service, composer, supervisor} = await setup(t);
	const prompted = deferred<void>();
	const cancelled = deferred<void>();
	const reply = deferred<{stopReason: 'end_turn'}>();
	const connection = supervisor.getConnection(project.id);
	connection.prompt = () => {
		prompted.resolve();
		return reply.promise;
	};
	connection.cancel = async () => cancelled.resolve();

	const turn = service.promptThread({...scope, text: 'turn to cancel'});
	await prompted.promise;
	const cancelling = service.cancelThread(scope);
	await cancelled.promise;

	const first = composer.queueFollowUp({...scope, text: 'first correction'});
	composer.clearFollowUp(scope);
	const text = 'replacement after Cancel';
	const replacement = composer.queueFollowUp({...scope, text});
	reply.resolve({stopReason: 'end_turn'});
	await Promise.all([turn, cancelling]);

	t.is(first.followUp?.status, 'held');
	t.deepEqual(replacement.followUp, {text, status: 'held'});
	t.false(composer.claimFollowUp({...scope, mode: 'auto'}).claimed);
	t.true(composer.claimFollowUp({...scope, mode: 'manual'}).claimed);
});

test('starting a regular turn holds an unclaimed armed follow-up from an earlier turn (#70)', async t => {
	const {project, scope, service, composer, supervisor} = await setup(t);
	const ready = deferred<void>();
	const release = deferred<void>();
	let call = 0;
	supervisor.getConnection(project.id).prompt = async () => {
		call++;
		if (call === 1) {
			ready.resolve();
			await release.promise;
		}
		return {stopReason: 'end_turn'};
	};

	const firstTurn = service.promptThread({...scope, text: 'turn one'});
	await ready.promise;
	composer.queueFollowUp({...scope, text: 'stale follow-up from turn one'});
	release.resolve();
	t.deepEqual(await firstTurn, {stopReason: 'end_turn'});
	t.is(composer.get(scope).followUp?.status, 'armed');

	// User starts a regular prompt instead of sending the armed follow-up.
	t.deepEqual(
		await service.promptThread({...scope, text: 'fresh prompt turn two'}),
		{stopReason: 'end_turn'},
	);
	t.deepEqual(composer.get(scope).followUp, {
		text: 'stale follow-up from turn one',
		status: 'held',
	});
	t.false(composer.claimFollowUp({...scope, mode: 'auto'}).claimed);
});

test('a non-end_turn stop reason holds the follow-up instead of auto-claiming it (#70)', async t => {
	const {project, scope, service, composer, supervisor} = await setup(t);
	const ready = deferred<void>();
	const release = deferred<void>();
	supervisor.getConnection(project.id).prompt = async () => {
		ready.resolve();
		await release.promise;
		return {stopReason: 'max_tokens'};
	};

	const turn = service.promptThread({...scope, text: 'hits token limit'});
	await Promise.race([
		ready.promise,
		turn.then(result => {
			throw new Error(`turn ended before ready: ${JSON.stringify(result)}`);
		}),
	]);

	const queued = composer.queueFollowUp({
		...scope,
		text: 'must stay held on max_tokens',
	});
	t.is(queued.followUp?.status, 'armed');

	release.resolve();
	t.deepEqual(await turn, {stopReason: 'max_tokens'});

	t.deepEqual(composer.get(scope).followUp, {
		text: 'must stay held on max_tokens',
		status: 'held',
	});
	t.deepEqual(composer.claimFollowUp({...scope, mode: 'auto'}), {
		claimed: false,
		state: {
			stashes: [],
			citations: [],
			followUp: {text: 'must stay held on max_tokens', status: 'held'},
		},
	});
});

test('a queued follow-up rejected before dispatch remains held and leaves no user echo (#70)', async t => {
	const {scope, service, store, supervisor, composer} = await setup(t);
	const text = 'follow-up survives pre-dispatch refusal';
	composer.queueFollowUp({...scope, text});
	const claim = composer.claimFollowUp({...scope, mode: 'manual'});
	if (!claim.claimed) return t.fail('Expected a manual claim');
	const request = {
		...scope,
		text,
		followUpClaim: {token: claim.claimToken, mode: 'manual' as const},
	};

	supervisor.prompt = async () => {
		throw markPreDispatchFailure(
			new NanocoderFailure('AGENT_UNAVAILABLE', 'Refused before dispatch'),
		);
	};
	await t.throwsAsync(service.promptThread(request), {
		code: 'AGENT_UNAVAILABLE',
	});
	t.deepEqual(composer.get(scope).followUp, {text, status: 'held'});
	t.false(
		(await service.getThreadSnapshot(scope)).events.some(
			event => event.type === 'user' && event.text === text,
		),
	);
	const sessionId = store.threads.get(
		scope.projectId,
		scope.threadId,
	)?.nanocoderSessionId;
	if (!sessionId) return t.fail('Expected a saved session');
	t.deepEqual(store.threadHistory.read({...scope, sessionId})?.turns, []);

	let dispatchedText: string | undefined;
	supervisor.prompt = async (_projectId, _sessionId, prompt) => {
		dispatchedText = prompt;
		return {stopReason: 'end_turn'};
	};
	const retry = composer.claimFollowUp({...scope, mode: 'manual'});
	if (!retry.claimed) return t.fail('Expected a retry claim');
	await service.promptThread({
		...request,
		followUpClaim: {token: retry.claimToken, mode: 'manual'},
	});
	t.is(dispatchedText, text);
	t.is(composer.get(scope).followUp, null);
});

test('stdout EOF before a follow-up write preserves the queue and transcript (#70)', async t => {
	const stdout = controlledStdout();
	const {project, scope, service, store, supervisor, composer, nextPermission} =
		await setup(t, undefined, stdout.launch);
	const initial = service.promptThread({...scope, text: 'initial prompt'});
	const permission = await nextPermission();
	await service.answerThreadPermission({
		...scope,
		requestId: permission.id,
		optionId: 'allow',
	});
	await initial;
	const before = await service.getThreadSnapshot(scope);
	const sessionId = before.thread.nanocoderSessionId;
	if (!sessionId) return t.fail('Expected a saved session');
	const historyScope = {...scope, sessionId};
	const previous = store.threadHistory.read(historyScope)?.turns;

	const connection = supervisor.getConnection(project.id);
	if (!connection.listSessions) return t.fail('Expected session listing');
	const listing = t.throwsAsync(connection.listSessions(), {
		code: 'AGENT_UNAVAILABLE',
	});
	stdout.end();
	await listing;
	// The failed listing observes EOF while the supervisor still owns this child.
	t.is(supervisor.getConnection(project.id), connection);
	const text = 'follow-up while stdout is closed';
	composer.queueFollowUp({...scope, text});
	const claim = composer.claimFollowUp({...scope, mode: 'manual'});
	if (!claim.claimed) return t.fail('Expected a manual claim');
	const error = await t.throwsAsync(
		service.promptThread({
			...scope,
			text,
			followUpClaim: {token: claim.claimToken, mode: 'manual'},
		}),
		{code: 'AGENT_UNAVAILABLE'},
	);
	t.deepEqual(composer.get(scope).followUp, {text, status: 'held'});
	t.true(error instanceof IpcFailure && error.preDispatch);
	t.deepEqual((await service.getThreadSnapshot(scope)).events, before.events);
	t.deepEqual(store.threadHistory.read(historyScope)?.turns, previous);
});

test('stdout EOF after a follow-up write consumes the claim once (#70)', async t => {
	const stdout = controlledStdout();
	const {project, scope, service, store, supervisor, composer, nextPermission} =
		await setup(t, undefined, stdout.launch);
	const connection = supervisor.getConnection(project.id);
	const text = 'follow-up received before stdout closes';
	composer.queueFollowUp({...scope, text});
	const claim = composer.claimFollowUp({...scope, mode: 'manual'});
	if (!claim.claimed) return t.fail('Expected a manual claim');
	const request = {
		...scope,
		text,
		followUpClaim: {token: claim.claimToken, mode: 'manual' as const},
	};
	const sending = t.throwsAsync(service.promptThread(request), {
		code: 'AGENT_UNAVAILABLE',
	});
	await Promise.race([
		nextPermission(),
		sending.then(() => {
			throw new Error('The follow-up ended before Nanocoder asked permission');
		}),
	]);
	stdout.end();
	const error = await sending;
	t.is(supervisor.getConnection(project.id), connection);
	t.true(error instanceof IpcFailure && !error.preDispatch);
	t.is(composer.get(scope).followUp, null);
	const snapshot = await service.getThreadSnapshot(scope);
	t.deepEqual(
		snapshot.events.flatMap(event =>
			event.type === 'user' ? [event.text] : [],
		),
		[text],
	);
	const sessionId = snapshot.thread.nanocoderSessionId;
	if (!sessionId) return t.fail('Expected a saved session');
	t.is(store.threadHistory.read({...scope, sessionId})?.turns.length, 1);
	await t.throwsAsync(service.promptThread(request), {code: 'NOT_FOUND'});
});

test('a failed user-event notification rolls back the queued prompt echo and identity', async t => {
	let failedNotification = false;
	const {scope, service, store, supervisor, composer} = await setup(
		t,
		event => {
			if (
				failedNotification ||
				event.type !== 'turn' ||
				!event.events.some(item => item.type === 'user')
			)
				return;
			failedNotification = true;
			throw new Error('The event listener could not publish the user row');
		},
	);
	const text = 'keep after publication fails';
	composer.queueFollowUp({...scope, text});
	const claim = composer.claimFollowUp({...scope, mode: 'manual'});
	if (!claim.claimed) return t.fail('Expected a manual claim');
	let attempted = false;
	supervisor.prompt = async () => {
		attempted = true;
		return {stopReason: 'end_turn'};
	};

	const before = await service.getThreadSnapshot(scope);
	await t.throwsAsync(
		service.promptThread({
			...scope,
			text,
			followUpClaim: {token: claim.claimToken, mode: 'manual'},
		}),
		{code: 'AGENT_UNAVAILABLE'},
	);
	t.true(failedNotification);
	t.false(attempted);
	t.deepEqual(composer.get(scope).followUp, {text, status: 'held'});
	t.deepEqual((await service.getThreadSnapshot(scope)).events, before.events);
	const sessionId = store.threads.get(
		scope.projectId,
		scope.threadId,
	)?.nanocoderSessionId;
	if (!sessionId) return t.fail('Expected a saved session');
	t.deepEqual(store.threadHistory.read({...scope, sessionId})?.turns, []);
});

test('a failed history write reports pre-dispatch refusal and preserves the previous Git review', async t => {
	const tracker = new TurnTracker({
		head: async () => null,
		commits: async () => [],
		relative: (_project, filename) => filename,
		changed() {},
	});
	const {scope, service, store, supervisor, composer} = await setup(t, event =>
		tracker.observe(event),
	);
	const {projectId, threadId} = scope;
	await tracker.begin(projectId, threadId);
	tracker.observe({
		type: 'turn',
		...scope,
		sequence: 1,
		events: [
			{
				type: 'tool',
				id: 'edit',
				title: 'edited',
				status: 'completed',
				toolKind: 'edit',
				details: {locations: [{path: 'kept.ts'}]},
			},
		],
	});
	await tracker.end(projectId, threadId, true);
	const previous = tracker.latest(projectId);
	t.deepEqual(previous?.touched, ['kept.ts']);

	const text = 'unsent';
	composer.queueFollowUp({...scope, text});
	const claim = composer.claimFollowUp({...scope, mode: 'manual'});
	if (!claim.claimed) return t.fail('Expected a manual claim');
	store.threadHistory.apply = () => {
		throw new Error('History could not be written');
	};
	supervisor.prompt = async () => {
		t.fail('The prompt must not dispatch');
		return {stopReason: 'end_turn'};
	};
	await tracker.begin(projectId, threadId);
	const refusal = await t.throwsAsync(
		service.promptThread({
			...scope,
			text,
			followUpClaim: {token: claim.claimToken, mode: 'manual'},
		}),
	);
	await tracker.end(
		projectId,
		threadId,
		false,
		refusal instanceof IpcFailure && refusal.preDispatch,
	);
	t.deepEqual(tracker.latest(projectId), previous);
});
