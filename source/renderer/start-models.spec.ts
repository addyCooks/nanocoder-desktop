import test from 'ava';
import {createStartModelsController} from '@/renderer/start-models';
import type {IpcResult, StartModels} from '@/shared/ipc';

function list(provider: string, projectId = 'p'): StartModels {
	return {
		projectId,
		providers: ['alpha', 'beta'],
		provider,
		model: `${provider}-1`,
		models: [`${provider}-1`, `${provider}-2`],
	};
}

function setup() {
	const asked: Array<string | undefined> = [];
	let fail = false;
	const states: Array<ReturnType<typeof controller.getState>> = [];
	const controller = createStartModelsController({
		bridge: {
			listStartModels: async request => {
				asked.push(request.provider);
				const result: IpcResult<StartModels> = fail
					? {ok: false, error: {code: 'UNAVAILABLE', message: 'no models'}}
					: {ok: true, value: list(request.provider ?? 'alpha')};
				return result;
			},
		},
		onChange: state => states.push(state),
	});
	return {
		controller,
		asked,
		fail: () => {
			fail = true;
		},
	};
}

test('DEC-51 an empty thread loads the default models and shows them as the choice', async t => {
	const {controller, asked} = setup();
	await controller.select('p', 't1');
	t.deepEqual(asked, [undefined]);
	const {controls} = controller.getState();
	t.is(controls?.configOptions[0]?.id, 'provider');
	t.is(controls?.configOptions[0]?.currentValue, 'alpha');
	t.is(controls?.configOptions[1]?.currentValue, 'alpha-1');
	t.is(controls?.modelScope, 'thread');
	t.is(controls?.threadId, 't1');
	t.is(controller.startFor('t1'), undefined);
});

test('DEC-51 choosing a provider reloads its models and holds the choice for that thread', async t => {
	const {controller, asked} = setup();
	await controller.select('p', 't1');
	t.true(await controller.setConfig('provider', 'beta'));
	t.deepEqual(asked, [undefined, 'beta']);
	t.deepEqual(controller.startFor('t1'), {provider: 'beta', model: 'beta-1'});
	t.true(await controller.setConfig('model', 'beta-2'));
	t.deepEqual(controller.startFor('t1'), {provider: 'beta', model: 'beta-2'});
	await controller.select('p', 't2');
	t.is(controller.startFor('t2'), undefined);
	await controller.select('p', 't1');
	t.deepEqual(controller.startFor('t1'), {provider: 'beta', model: 'beta-2'});
	t.is(
		controller.getState().controls?.configOptions[1]?.currentValue,
		'beta-2',
	);
});

test('DEC-51 a model that was not listed is refused', async t => {
	const {controller} = setup();
	await controller.select('p', 't1');
	t.false(await controller.setConfig('model', 'invented'));
	t.is(controller.startFor('t1'), undefined);
});

test('DEC-51 the held choice is forgotten once the first message is sent', async t => {
	const {controller} = setup();
	await controller.select('p', 't1');
	await controller.setConfig('model', 'alpha-2');
	controller.forget('t1');
	t.is(controller.startFor('t1'), undefined);
});

test('DEC-51 a failed list leaves no controls and reports the reason', async t => {
	const {controller, fail} = setup();
	fail();
	await controller.select('p', 't1');
	t.is(controller.getState().controls, null);
	t.is(controller.getState().error, 'no models');
});

test('DEC-51 selecting no thread clears the controls', async t => {
	const {controller} = setup();
	await controller.select('p', 't1');
	await controller.select('p', null);
	t.is(controller.getState().controls, null);
});

test('CHAT-10 a newly added provider is confirmed before the first send', async t => {
	const {controller} = setup();
	await controller.select('p', 'draft');
	await controller.reload('beta');
	t.deepEqual(controller.startFor('draft'), {
		provider: 'beta',
		model: 'beta-1',
	});
});

test('CHAT-10 a failed provider switch keeps the previously confirmed selection', async t => {
	const {controller, fail} = setup();
	await controller.select('p', 'draft');
	await controller.setConfig('model', 'alpha-2');
	fail();
	t.false(await controller.setConfig('provider', 'beta'));
	t.deepEqual(controller.startFor('draft'), {
		provider: 'alpha',
		model: 'alpha-2',
	});
	t.is(controller.getState().controls?.configOptions[0]?.currentValue, 'alpha');
});

test('CHAT-10 setup confirms the requested model or keeps the current draft choice', async t => {
	const {controller, fail} = setup();
	await controller.select('p', 'draft');
	t.is(await controller.reload('beta', 'beta-2'), 'beta-2');
	t.deepEqual(controller.startFor('draft'), {
		provider: 'beta',
		model: 'beta-2',
	});
	t.is(await controller.reload('alpha', 'invented'), null);
	t.deepEqual(controller.startFor('draft'), {
		provider: 'beta',
		model: 'beta-2',
	});
	fail();
	t.is(await controller.reload('alpha', 'alpha-1'), null);
	t.deepEqual(controller.startFor('draft'), {
		provider: 'beta',
		model: 'beta-2',
	});
});

test('DEC-51 an unconfigured draft offers setup before a model can be chosen', async t => {
	const controller = createStartModelsController({
		onChange: () => {},
		bridge: {
			listStartModels: async ({projectId, provider}) => ({
				ok: true,
				value: provider
					? list(provider, projectId)
					: {
							projectId,
							providerSetup: true,
							models: [],
							providers: [],
							model: '',
							provider: '',
						},
			}),
		},
	});
	await controller.select('p', 't1');
	const before = controller.getState().controls;
	t.true(before?.providerSetup);
	t.deepEqual(before?.configOptions, []);
	t.false(before?.modelGate.enabled);
	t.is(await controller.reload('alpha', 'alpha-2'), 'alpha-2');
	t.is(controller.startFor('t1')?.model, 'alpha-2');
});
