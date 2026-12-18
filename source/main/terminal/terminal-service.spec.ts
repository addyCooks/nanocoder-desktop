import {mkdtemp, realpath, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'ava';
import type {PtyHostFactory, PtyLaunch} from '@/main/terminal/pty-contracts';
import {TerminalService} from '@/main/terminal/terminal-service';
import type {ProjectInfo} from '@/shared/ipc';
import type {AgentCommandInfo, TerminalEvent} from '@/shared/terminal';

async function fixture(t: {teardown(fn: () => Promise<void>): void}) {
	const root = await realpath(
		await mkdtemp(path.join(tmpdir(), 'terminal-spec-')),
	);
	t.teardown(() => rm(root, {recursive: true, force: true}));
	const project: ProjectInfo = {
		id: 'project',
		canonicalRoot: root,
		sessionCwd: root,
		displayName: 'fixture',
		trusted: true,
		defaultMode: 'normal',
		availability: 'available',
		createdAt: '',
		lastOpenedAt: '',
	};
	const events: TerminalEvent[] = [];
	const launches: PtyLaunch[] = [];
	const writes: string[] = [];
	const sizes: number[][] = [];
	const callbacks: Array<Parameters<PtyHostFactory>[1]> = [];
	let stops = 0;
	const service = new TerminalService({
		project: id => (id === project.id ? project : undefined),
		projects: () => [project],
		emit: event => events.push(event),
		shell: async () => ({file: '/bin/sh', args: ['-l']}),
		env: {LANG: 'en_GB.UTF-8', NODE_OPTIONS: '--require=secret'},
		createHost: async (launch, handlers) => {
			launches.push(launch);
			callbacks.push(handlers);
			return {
				write: data => writes.push(data),
				resize: (cols, rows) => sizes.push([cols, rows]),
				clear: () => {},
				stop: async () => {
					stops++;
				},
			};
		},
	});
	t.teardown(() => service.close());
	await service.activate(project.id);
	return {
		service,
		project,
		events,
		launches,
		writes,
		sizes,
		callbacks,
		stops: () => stops,
	};
}

test('TERM-01/03/04 canonical root, one PTY, UTF-8 and a clean launch environment', async t => {
	const f = await fixture(t);
	const request = {projectId: f.project.id};
	const [first, second] = await Promise.all([
		f.service.start(request),
		f.service.start(request),
	]);
	t.is(first.status, 'running');
	t.is(second.status, 'running');
	t.is(f.launches.length, 1);
	t.is(f.launches[0].root, f.project.canonicalRoot);
	t.deepEqual(f.launches[0].shell, {file: '/bin/sh', args: ['-l']});
	t.deepEqual(f.launches[0].env, {
		LANG: 'en_GB.UTF-8',
		TERM: 'xterm-256color',
		COLORTERM: 'truecolor',
	});
	f.service.write({...request, data: 'printf café 😀\r'});
	t.deepEqual(f.writes, ['printf café 😀\r']);
	f.service.resize({...request, cols: 120, rows: 40});
	t.deepEqual(f.sizes, [[120, 40]]);
});

test('TERM-09 input and resize results never copy the scrollback', async t => {
	const f = await fixture(t);
	const request = {projectId: f.project.id};
	await f.service.start(request);
	f.callbacks[0].data('scrollback secret\n'.repeat(1000));
	t.is(f.service.write({...request, data: 'ls\r'}), null);
	t.is(f.service.resize({...request, cols: 100, rows: 30}), null);
	const published = f.events.length;
	t.is(f.service.resize({...request, cols: 100, rows: 30}), null);
	t.is(f.events.length, published);
	t.deepEqual(f.sizes, [[100, 30]]);
});

test('TERM-02/06/09 output stays bounded in memory and clear/stop erase it', async t => {
	const f = await fixture(t);
	const request = {projectId: f.project.id};
	await f.service.start(request);
	f.callbacks[0].data('secret fixture\n'.repeat(100_000));
	t.true(f.service.get(request).output.length <= 1_048_576);
	t.true(f.service.get(request).truncated);
	t.is(f.service.clear(request).output, '');
	f.callbacks[0].data('latest');
	await f.service.stop(request);
	t.is(f.service.get(request).output, '');
	t.is(f.stops(), 1);
	await f.service.restart(request);
	t.is(f.launches.length, 2);
	f.callbacks[0].data('stale');
	t.is(f.service.get(request).output, '');
});

test('TERM-07 switching projects and quit await teardown and reject stale input', async t => {
	const f = await fixture(t);
	const request = {projectId: f.project.id};
	await f.service.start(request);
	const switching = f.service.activate('other');
	t.throws(() => f.service.write({...request, data: 'never'}), {
		code: 'DENIED',
	});
	await switching;
	t.is(f.stops(), 1);
	await f.service.activate(f.project.id);
	await f.service.start(request);
	await f.service.close();
	t.is(f.stops(), 2);
	await t.throwsAsync(f.service.start(request), {code: 'DENIED'});
});

test('SEC-03/17 unknown, untrusted, unavailable and changed roots never spawn', async t => {
	const f = await fixture(t);
	await t.throwsAsync(f.service.start({projectId: 'unknown'}), {
		code: 'DENIED',
	});
	f.project.trusted = false;
	await t.throwsAsync(f.service.start({projectId: f.project.id}), {
		code: 'DENIED',
	});
	f.project.trusted = true;
	f.project.availability = 'missing';
	await t.throwsAsync(f.service.start({projectId: f.project.id}), {
		code: 'DENIED',
	});
	f.project.availability = 'available';
	f.project.sessionCwd = path.join(f.project.canonicalRoot, 'nested');
	await t.throwsAsync(f.service.start({projectId: f.project.id}), {
		code: 'DENIED',
	});
	f.project.sessionCwd = f.project.canonicalRoot;
	const alias = `${f.project.canonicalRoot}-alias`;
	await symlink(f.project.canonicalRoot, alias, 'junction');
	t.teardown(() => rm(alias, {force: true}));
	f.project.canonicalRoot = alias;
	f.project.sessionCwd = alias;
	await t.throwsAsync(f.service.start({projectId: f.project.id}), {
		code: 'DENIED',
	});
	t.is(f.launches.length, 0);
});

test('TERM-01 a PTY failure leaves the service alive and explicitly restartable', async t => {
	const f = await fixture(t);
	const request = {projectId: f.project.id};
	await f.service.start(request);
	f.callbacks[0].exit(null, true);
	t.is(f.service.get(request).status, 'failed');
	await f.service.restart(request);
	t.is(f.service.get(request).status, 'running');
	f.project.trusted = false;
	t.throws(() => f.service.write({...request, data: 'never'}), {
		code: 'DENIED',
	});
	t.throws(() => f.service.resize({...request, cols: 80, rows: 24}), {
		code: 'DENIED',
	});
	await f.service.stop(request);
	t.is(f.service.get(request).status, 'stopped');
});

test('TERM-02 invalid sizes and oversized input never reach the PTY', async t => {
	const f = await fixture(t);
	const request = {projectId: f.project.id};
	t.throws(() => f.service.write({...request, data: 'text'}), {
		code: 'UNAVAILABLE',
	});
	await f.service.start(request);
	t.throws(() => f.service.write({...request, data: 'x'.repeat(65_537)}), {
		code: 'LIMIT',
	});
	t.throws(() => f.service.resize({...request, cols: 0, rows: 5000}), {
		code: 'VALIDATION',
	});
	t.deepEqual(f.writes, []);
	t.deepEqual(f.sizes, []);
});

test('TERM-07 a start still awaiting its host is stopped before a switch can finish', async t => {
	const f = await fixture(t);
	let entered!: () => void;
	let release!: () => void;
	const spawning = new Promise<void>(resolve => {
		entered = resolve;
	});
	const released = new Promise<void>(resolve => {
		release = resolve;
	});
	let stops = 0;
	const service = new TerminalService({
		project: () => f.project,
		projects: () => [f.project],
		emit: () => {},
		shell: async () => ({file: '/bin/sh', args: []}),
		createHost: async () => {
			entered();
			await released;
			return {
				write: () => {},
				resize: () => {},
				clear: () => {},
				stop: async () => {
					stops++;
				},
			};
		},
	});
	t.teardown(() => service.close());
	await service.activate(f.project.id);
	const starting = service.start({projectId: f.project.id});
	await spawning;
	const switched = service.activate(null);
	release();
	await t.throwsAsync(starting, {code: 'UNAVAILABLE'});
	await switched;
	t.is(stops, 1);
	t.throws(() => service.get({projectId: f.project.id}), {code: 'DENIED'});
});

test('TERM-12 agent commands reach only the active project snapshot', async t => {
	const f = await fixture(t);
	const command: AgentCommandInfo = {
		threadId: 't',
		command: 'ls',
		approval: 'pending',
	};
	f.service.setAgentCommand('other', command);
	t.is(f.service.get({projectId: f.project.id}).agentCommand, null);
	f.service.setAgentCommand(f.project.id, command);
	command.approval = 'allowed';
	t.deepEqual(f.service.get({projectId: f.project.id}).agentCommand, {
		threadId: 't',
		command: 'ls',
		approval: 'pending',
	});
});

const failedTeardown = test.macro(
	async (t, action: 'stop' | 'switch' | 'detach') => {
		const f = await fixture(t);
		let refuse = true;
		let stops = 0;
		let output: ((data: string) => void) | undefined;
		const service = new TerminalService({
			project: () => f.project,
			projects: () => [f.project],
			emit: event => f.events.push(event),
			shell: async () => ({file: '/bin/sh', args: []}),
			createHost: async (_launch, handlers) => {
				output = handlers.data;
				return {
					write: () => {},
					resize: () => {},
					clear: () => {},
					stop: async () => {
						stops++;
						if (refuse) throw new Error('still alive');
					},
				};
			},
		});
		t.teardown(async () => {
			refuse = false;
			await service.close();
		});
		const request = {projectId: f.project.id};
		await service.activate(f.project.id);
		await service.start(request);
		output?.('previous project output');
		t.is(service.get(request).output, 'previous project output');
		const before = f.events.length;
		const terminate = {
			stop: () => service.stop(request),
			switch: () => service.activate('other'),
			detach: () => service.activate(null),
		};
		const command = {
			threadId: 't',
			command: 'ls',
			approval: 'allowed',
		} as const;
		const termination = terminate[action]();
		if (action === 'switch') {
			service.setAgentCommand(request.projectId, command);
			t.is(f.events.length, before);
		}
		await t.throwsAsync(termination, {
			code: 'UNAVAILABLE',
			message: 'The terminal process tree could not be stopped',
		});
		refuse = false;
		if (action === 'detach') {
			t.throws(() => service.get(request), {code: 'DENIED'});
			t.deepEqual(f.events.slice(before), []);
			await service.activate(request.projectId);
		} else {
			t.is(service.get(request).status, 'failed');
			if (action === 'switch')
				t.deepEqual(service.get(request).agentCommand, command);
			await service.stop(request);
		}
		t.is(service.get(request).status, 'stopped');
		t.is(stops, 2);
	},
);

test(
	'TERM-07 a failed stop keeps the host for another stop',
	failedTeardown,
	'stop',
);
test(
	'TERM-07 a failed project switch keeps the previous terminal accessible for recovery',
	failedTeardown,
	'switch',
);
test(
	'TERM-07 a failed renderer detach revokes terminal access until the project opens',
	failedTeardown,
	'detach',
);

test('TERM-01 a clean shell exit records its code, releases the host and can start again', async t => {
	const f = await fixture(t);
	const request = {projectId: f.project.id};
	await f.service.start(request);
	f.callbacks[0].exit(0, false);
	t.like(f.service.get(request), {
		status: 'exited',
		exitCode: 0,
		reason: null,
	});
	t.throws(() => f.service.write({...request, data: 'x'}), {
		code: 'UNAVAILABLE',
	});
	t.is((await f.service.start(request)).status, 'running');
	t.is(f.launches.length, 2);
});

test('TERM-14 a remote connection cannot reuse a live terminal or bypass trust', async t => {
	const f = await fixture(t);
	const projectId = f.project.id;
	const request = {
		projectId,
		connection: {kind: 'ssh' as const, target: 'example.test'},
	};
	await f.service.start({projectId});
	await t.throwsAsync(f.service.start(request));
	t.deepEqual(f.writes, []);
	await f.service.stop({projectId});
	f.project.trusted = false;
	await t.throwsAsync(f.service.start(request));
	t.is(f.launches.length, 1);
});
