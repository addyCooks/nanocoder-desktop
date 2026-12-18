import {writeFileSync} from 'node:fs';
import path from 'node:path';
import test from 'ava';
import {connectNanocoder, NanocoderFailure} from '@/main/nanocoder/acp-client';
import {
	clientInfo,
	createWorkFolder,
	requireCli,
	runtime,
	setupProject,
} from '@/main/nanocoder/fixtures/real-nanocoder';
import {SCRIPTED_MODEL} from '@/main/nanocoder/fixtures/scripted-provider';
import {trustDirectory} from '@/main/nanocoder/trust';
import type {NanocoderMode} from '@/shared/ipc';

const folder = createWorkFolder('nd-controls-real-');
test.before(requireCli);
test.after.always(folder.remove);

test('pinned ACP offers and a provider-confirmed different model, and resume restores the model saved with the session (CHAT-10 ACP-14)', async t => {
	t.timeout(120_000);
	const {root, provider, env} = await setupProject(folder.work, 'config', [
		{text: 'fixture saved history'},
	]);
	t.teardown(() => provider.close());
	writeFileSync(
		path.join(env.NANOCODER_CONFIG_DIR, 'agents.config.json'),
		JSON.stringify({
			nanocoder: {
				providers: [
					{
						name: 'Scripted',
						baseUrl: provider.baseUrl,
						models: [SCRIPTED_MODEL],
					},
					{
						name: 'Other',
						baseUrl: provider.baseUrl,
						models: ['other-fixture-model'],
					},
				],
			},
		}),
	);
	await trustDirectory({runtime, root, env});
	const connection = await connectNanocoder({runtime, root, env, clientInfo});
	t.teardown(() => connection.close());
	const session = await connection.newSession('normal');
	const initial = connection.getSessionOffers(session.id);
	t.truthy(initial);
	t.deepEqual(initial?.offeredModes, [
		'normal',
		'auto-accept',
		'yolo',
		'plan',
		'architect',
	]);
	t.is(
		initial?.configOptions?.find(option => option.id === 'model')?.currentValue,
		SCRIPTED_MODEL,
	);
	await connection.prompt(session.id, 'save synthetic fixture history');
	const confirmed = await connection.setConfigOption(
		session.id,
		'provider',
		'Other',
	);
	t.is(
		confirmed.configOptions?.find(option => option.id === 'provider')
			?.currentValue,
		'Other',
	);
	t.is(
		confirmed.configOptions?.find(option => option.id === 'model')
			?.currentValue,
		'other-fixture-model',
	);
	await connection.resumeSession(session.id, 'normal');
	// Model state is per session (nanocoder#1919): resume restores what was saved, not the process's last choice.
	t.is(
		connection
			.getSessionOffers(session.id)
			?.configOptions?.find(option => option.id === 'model')?.currentValue,
		SCRIPTED_MODEL,
	);
});

test('pinned ACP live mode changes acknowledge before readiness, and unknown modes fail closed (ACP-13 DEC-31)', async t => {
	t.timeout(120_000);
	const {root, provider, env} = await setupProject(folder.work, 'mode', []);
	t.teardown(() => provider.close());
	await trustDirectory({runtime, root, env});
	const connection = await connectNanocoder({runtime, root, env, clientInfo});
	t.teardown(() => connection.close());
	const session = await connection.newSession('normal');
	const changing = connection.setMode(session.id, 'plan');
	t.is(connection.getSessionOffers(session.id), undefined);
	t.deepEqual(await changing, {id: session.id, mode: 'plan'});
	t.truthy(connection.getSessionOffers(session.id));
	await t.throwsAsync(
		connection.setMode(session.id, 'future' as NanocoderMode),
		{instanceOf: NanocoderFailure},
	);
	t.truthy(connection.getSessionOffers(session.id));
	t.deepEqual(await connection.setMode(session.id, 'normal'), {
		id: session.id,
		mode: 'normal',
	});
});

test('a model change reaches one session when Nanocoder advertises per-session model state, and every session in the process when it does not (ACP-14 CHAT-10)', async t => {
	t.timeout(120_000);
	const {root, provider, env} = await setupProject(folder.work, 'scope', [
		{text: 'first'},
		{text: 'second'},
	]);
	t.teardown(() => provider.close());
	writeFileSync(
		path.join(env.NANOCODER_CONFIG_DIR, 'agents.config.json'),
		JSON.stringify({
			nanocoder: {
				providers: [
					{
						name: 'Scripted',
						baseUrl: provider.baseUrl,
						models: [SCRIPTED_MODEL],
					},
					{
						name: 'Other',
						baseUrl: provider.baseUrl,
						models: ['other-fixture-model'],
					},
				],
			},
		}),
	);
	await trustDirectory({runtime, root, env});
	const connection = await connectNanocoder({runtime, root, env, clientInfo});
	t.teardown(() => connection.close());
	const first = await connection.newSession('normal');
	const second = await connection.newSession('normal');
	const model = (id: string) =>
		connection
			.getSessionOffers(id)
			?.configOptions?.find(option => option.id === 'model')?.currentValue;
	await connection.setConfigOption(first.id, 'provider', 'Other');
	t.is(model(first.id), 'other-fixture-model');
	const advertised = connection.agent.capabilities.perSessionModel;
	t.log(JSON.stringify({version: connection.agent.version, advertised}));
	const askedModel = async (id: string) => {
		await connection.prompt(id, 'which model');
		return provider.requests.filter(r => r.tools?.length).at(-1)?.model;
	};
	t.is(await askedModel(first.id), 'other-fixture-model');
	t.is(
		await askedModel(second.id),
		advertised ? SCRIPTED_MODEL : 'other-fixture-model',
	);
	t.is(model(second.id), advertised ? SCRIPTED_MODEL : 'other-fixture-model');
});

test('models are listed before any session exists, and the chosen provider and model start the first session (DEC-51)', async t => {
	t.timeout(120_000);
	const {root, provider, env} = await setupProject(folder.work, 'start', []);
	t.teardown(() => provider.close());
	writeFileSync(
		path.join(env.NANOCODER_CONFIG_DIR, 'agents.config.json'),
		JSON.stringify({
			nanocoder: {
				providers: [
					{
						name: 'Scripted',
						baseUrl: provider.baseUrl,
						models: [SCRIPTED_MODEL],
					},
					{
						name: 'Other',
						baseUrl: provider.baseUrl,
						models: ['other-fixture-model', 'other-second-model'],
					},
				],
			},
		}),
	);
	await trustDirectory({runtime, root, env});
	const connection = await connectNanocoder({runtime, root, env, clientInfo});
	t.teardown(() => connection.close());
	if (!connection.agent.capabilities.startModels)
		return t.pass('this Nanocoder does not advertise _nanocoder/models/list');
	const first = await connection.listModels?.();
	t.truthy(first?.providers.includes('Other'));
	const other = await connection.listModels?.('Other');
	t.is(other?.provider, 'Other');
	t.deepEqual(other?.models, ['other-fixture-model', 'other-second-model']);
	const session = await connection.newSession('normal', {
		provider: 'Other',
		model: 'other-second-model',
	});
	const offers = connection.getSessionOffers(session.id);
	t.is(
		offers?.configOptions?.find(option => option.id === 'provider')
			?.currentValue,
		'Other',
	);
	t.is(
		offers?.configOptions?.find(option => option.id === 'model')?.currentValue,
		'other-second-model',
	);
});

test('CHAT-10 an advertised provider addition is available before the first session', async t => {
	t.timeout(120_000);
	const {root, provider, env} = await setupProject(
		folder.work,
		'add-preset',
		[],
	);
	t.teardown(() => provider.close());
	await trustDirectory({runtime, root, env});
	const connection = await connectNanocoder({runtime, root, env, clientInfo});
	t.teardown(() => connection.close());
	if (!connection.addProvider)
		return t.pass('Runtime has no provider setup extension');
	t.log('Testing advertised provider addition');
	await connection.addProvider('Ollama', 'sample:7b');
	const offered = await connection.listModels?.();
	t.true(offered?.providers.includes('Ollama'));
	const selection = await connection.listModels?.('Ollama');
	t.is(selection?.model, 'sample:7b');
	await t.throwsAsync(connection.addProvider('Ollama', 'duplicate'));
});

test('CHAT-10 a graphical setup can start a turn using the second model without relaunching', async t => {
	t.timeout(120_000);
	const {root, provider, env} = await setupProject(folder.work, 'wizard', [
		{text: 'local test reply'},
		{text: 'temporary provider reply'},
		{text: 'project provider reply'},
	]);
	t.teardown(() => provider.close());
	await trustDirectory({runtime, root, env});
	const connection = await connectNanocoder({runtime, root, env, clientInfo});
	t.teardown(() => connection.close());
	if (!connection.providerSetup)
		return t.pass('Runtime has no graphical provider setup');
	const templates = await connection.providerSetup({action: 'templates'});
	t.true(
		'templates' in templates &&
			templates.templates.some(item => item.id === 'custom'),
	);
	const verify = 'templates' in templates && templates.keyVerification;
	if (verify) {
		const failure = await connection.providerSetup({
			action: 'save',
			scope: 'session',
			template: 'custom',
			answers: {
				providerName: 'Fixture session',
				baseUrl: provider.baseUrl,
				model: 'alpha,bravo',
				apiKey: 'rejected-fixture-key',
			},
		});
		t.deepEqual(failure, {verificationError: 'credentials'});
		t.false(
			(await connection.listModels?.())?.providers.includes('Fixture session'),
		);
	}
	for (const scope of ['user', 'session', 'project'] as const) {
		const name = 'Fixture ' + scope;
		const result = await connection.providerSetup({
			action: 'save',
			scope,
			template: 'custom',
			answers: {
				providerName: name,
				baseUrl: provider.baseUrl,
				model: 'alpha,bravo',
				...(scope === 'session' && verify ? {apiKey: 'synthetic-key'} : {}),
			},
		});
		t.deepEqual(result, {added: name, models: ['alpha', 'bravo']});
		if (scope === 'session' && verify) {
			const probe = provider.requests.at(-1);
			t.is(probe?.model, 'alpha');
			t.is(probe?.stream, false);
			t.deepEqual(probe?.messages, [{role: 'user', content: 'Reply OK'}]);
			t.falsy(probe?.tools);
		}
		t.deepEqual((await connection.listModels?.(name))?.models, [
			'alpha',
			'bravo',
		]);
		const session = await connection.newSession('normal', {
			provider: name,
			model: 'bravo',
		});
		await connection.prompt(session.id, 'respond');
		t.is(provider.requests.filter(r => r.tools?.length).at(-1)?.model, 'bravo');
		t.log(scope + ' provider turn verified');
	}
});

test('CHAT-10 a fresh configuration can add its first provider and run a turn', async t => {
	t.timeout(120000);
	const {root, provider, env} = await setupProject(folder.work, 'first-setup', [
		{text: 'first model reply'},
	]);
	t.teardown(() => provider.close());
	await trustDirectory({runtime, root, env});
	const probe = await connectNanocoder({runtime, root, env, clientInfo});
	await probe.close();
	if (!probe.providerSetup)
		return t.pass('Runtime has no graphical provider setup');
	writeFileSync(
		path.join(env.NANOCODER_CONFIG_DIR, 'agents.config.json'),
		'{}',
	);
	const connection = await connectNanocoder({runtime, root, env, clientInfo});
	t.teardown(() => connection.close());
	t.deepEqual((await connection.listModels?.())?.providers, []);
	t.truthy(await connection.providerSetup?.({action: 'templates'}));
	await connection.providerSetup?.({
		action: 'save',
		scope: 'user',
		template: 'custom',
		answers: {
			providerName: 'First',
			model: 'first-model',
			baseUrl: provider.baseUrl,
		},
	});
	t.deepEqual((await connection.listModels?.())?.providers, ['First']);
	const session = await connection.newSession('normal', {
		provider: 'First',
		model: 'first-model',
	});
	await connection.prompt(session.id, 'respond');
	t.is(
		provider.requests.filter(r => r.tools?.length).at(-1)?.model,
		'first-model',
	);
});
