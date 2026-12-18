import {appendFileSync, existsSync, readFileSync, watch} from 'node:fs';
import {createInterface} from 'node:readline';

let scenario = '';
try {
	scenario = readFileSync('.fake-nanocoder', 'utf8').trim();
} catch {}
const wizard = scenario === 'wizard';
let nextSession = 0;
let provider = 'a';
let model = 'old';
let effort = 'default';
// Like Nanocoder 1.32.0 (nanocoder#1919): each session keeps its own provider and model.
const perSession =
	scenario === 'per-session-model' || scenario === 'start-models' || wizard;
// Like Nanocoder after 1.32.0: each provider lists its own models.
const startModels = scenario === 'start-models' || wizard;
const added = new Map();
const modelsFor = name =>
	added.get(name) ??
	(startModels && name === 'b' ? ['b-one', 'b-two'] : ['old', 'confirmed']);
const saved = new Map();
const load = sessionId => {
	if (!perSession) return;
	({provider, model} = saved.get(sessionId) ?? {provider: 'a', model: 'old'});
};
// Like Nanocoder 1.32.0: the tools a session turned off, of those it knows, are echoed back.
const disabledEcho = params => {
	const requested = params?._meta?.['nanocoder/disabledTools'];
	return {
		_meta: {
			'nanocoder/disabledTools': Array.isArray(requested)
				? requested.filter(name => name === 'browser')
				: [],
		},
	};
};

const send = body =>
	process.stdout.write(`${JSON.stringify({jsonrpc: '2.0', ...body})}\n`);
const config = () => [
	{
		id: 'provider',
		name: 'provider',
		type: 'select',
		category: 'model',
		currentValue: provider,
		options: [
			{name: 'a', value: 'a'},
			{name: 'b', value: 'b'},
			...[...added.keys()].map(name => ({name, value: name})),
		],
	},
	{
		id: 'model',
		name: 'model',
		type: 'select',
		category: 'model',
		currentValue: model,
		options: modelsFor(provider).map(name => ({name, value: name})),
	},
	{
		id: 'reasoning_effort',
		name: 'Reasoning effort',
		type: 'select',
		category: 'thought_level',
		currentValue: effort,
		options: ['Default', 'Low', 'Medium', 'High'].map(name => ({
			name,
			value: name.toLowerCase(),
		})),
	},
];
const modes = () => ({
	currentModeId: 'normal',
	availableModes: [
		'normal',
		'auto-accept',
		'yolo',
		'plan',
		'architect',
		'future',
	].map(id => ({id, name: id})),
});
const notifyConfig = sessionId =>
	send({
		method: 'session/update',
		params: {
			sessionId,
			update: {
				sessionUpdate: 'config_option_update',
				configOptions:
					scenario === 'config-notify-malformed'
						? [{...config()[1], currentValue: true}]
						: scenario === 'config-notify-malformed-mixed'
							? [config()[0], {...config()[1], currentValue: true}]
							: scenario === 'config-notify-empty'
								? []
								: config(),
			},
		},
	});
const failure = id =>
	send({id, error: {code: -32603, message: 'fixture refusal'}});
watch('.', {persistent: false}, (_event, name) => {
	if (name !== '.fake-control-notification' || !nextSession) return;
	model = 'confirmed';
	notifyConfig(`session-${nextSession}`);
});
const requestLog = process.env.FAKE_CONTROL_REQUEST_LOG;
createInterface({input: process.stdin}).on('line', line => {
	const {id, method, params} = JSON.parse(line);
	// Record requests before replying. ACP replies and stderr use independent pipes.
	if (requestLog && id !== undefined && typeof method === 'string')
		appendFileSync(requestLog, `${method}\n`);
	process.stderr.write(`${JSON.stringify({method, params})}\n`);
	if (method === 'initialize') {
		send({
			id,
			result: {
				protocolVersion: 1,
				agentInfo: {name: 'nanocoder', version: '9.9.9'},
				agentCapabilities: {
					sessionCapabilities: {resume: {}, close: {}},
					...(perSession && {
						_meta: {
							nanocoder: {
								perSessionModel: true,
								...(startModels && {
									extMethods: [
										'_nanocoder/models/list',
										'_nanocoder/providers/add',
										...(wizard ? ['_nanocoder/providers/setup'] : []),
									],
								}),
							},
						},
					}),
				},
				authMethods: [],
			},
		});
	} else if (method === '_nanocoder/providers/setup' && wizard) {
		if (params.action === 'templates') {
			const field = (name, prompt, required = true) => ({
				name,
				prompt,
				required,
				type: 'string',
				initial: '',
			});
			send({
				id,
				result: {
					keyVerification: true,
					templates: [
						{
							id: 'openai',
							name: 'OpenAI',
							endpoint: 'https://api.openai.com/v1',
							login: false,
							fields: [
								{...field('providerName', 'Provider name'), initial: 'OpenAI'},
								field('apiKey', 'API key'),
								{
									...field('model', 'Model'),
									initial: 'first-default,second-default',
								},
							],
						},
						{
							id: 'custom',
							name: 'Custom Provider',
							endpoint: '',
							login: false,
							fields: [
								field('providerName', 'Provider name'),
								field('baseUrl', 'Base URL'),
								field('apiKey', 'API key', false),
								field('model', 'Models'),
							],
						},
					],
				},
			});
		} else if (params.action === 'discover') {
			send({
				id,
				result: {
					models: params.answers.baseUrl?.endsWith('/empty')
						? []
						: ['one', 'two', 'three'],
				},
			});
		} else {
			const {model, providerName, apiKey} = params.answers;
			if (!!apiKey !== (params.verifyKey === true)) {
				send({id, error: {code: -32602, message: 'Invalid verification mode'}});
				return;
			}
			if (apiKey === 'invalid-sample-password') {
				send({id, result: {verificationError: 'credentials'}});
				return;
			}
			const models = model.split(',');
			added.set(providerName, models);
			send({id, result: {added: providerName, models}});
		}
	} else if (method === '_nanocoder/providers/add' && startModels) {
		added.set(params.preset, [params.model]);
		send({id, result: {added: params.preset}});
	} else if (method === '_nanocoder/models/list' && startModels) {
		const name = params?.provider ?? 'a';
		send({
			id,
			result: {
				providers: ['a', 'b', ...added.keys()],
				provider: name,
				model: modelsFor(name)[0],
				models: modelsFor(name),
			},
		});
	} else if (method === 'session/new') {
		const sessionId = `session-${++nextSession}`;
		load(sessionId);
		const start = params?._meta?.['nanocoder/startWith'];
		if (startModels && start) {
			provider = start.provider ?? provider;
			model = start.model ?? modelsFor(provider)[0];
			saved.set(sessionId, {provider, model});
		}
		send({
			id,
			result: {
				sessionId,
				modes: modes(),
				configOptions: config(),
				...disabledEcho(params),
			},
		});
	} else if (
		method === 'session/resume' &&
		scenario === 'resume-missing' &&
		!existsSync('.fake-resume-ok')
	) {
		send({
			id,
			error: {
				code: -32603,
				message: 'Internal error',
				data: {details: `Session not found on disk: ${params.sessionId}`},
			},
		});
	} else if (method === 'session/resume') {
		load(params.sessionId);
		if (scenario === 'config-notify-replay') {
			model = 'confirmed';
			notifyConfig(params.sessionId);
			model = 'old';
		}
		send({
			id,
			result: {
				modes: modes(),
				configOptions: config(),
				...disabledEcho(params),
			},
		});
	} else if (method === 'session/set_config_option') {
		load(params.sessionId);
		if (params.configId === 'reasoning_effort') effort = params.value;
		else if (params.configId === 'provider') {
			provider = params.value;
			model = startModels ? modelsFor(provider)[0] : 'confirmed';
			effort = 'default';
		} else {
			model = params.value;
			effort = 'default';
		}
		if (perSession) saved.set(params.sessionId, {provider, model});
		if (scenario === 'config-fails') failure(id);
		else send({id, result: {configOptions: config()}});
	} else if (
		method === 'session/set_mode' &&
		params.modeId === 'plan' &&
		scenario === 'live-mode-fails'
	) {
		failure(id);
	} else if (
		method === 'session/set_mode' &&
		params.modeId === 'plan' &&
		scenario === 'live-mode-waits'
	) {
		send({
			method: 'session/update',
			params: {
				sessionId: params.sessionId,
				update: {
					sessionUpdate: 'agent_message_chunk',
					content: {type: 'text', text: 'mode waiting'},
				},
			},
		});
	} else if (method === 'session/prompt') {
		if (
			scenario.startsWith('config-notify-') &&
			scenario !== 'config-notify-unprompted' &&
			scenario !== 'config-notify-close'
		) {
			model = 'confirmed';
			notifyConfig(
				scenario === 'config-notify-foreign'
					? 'foreign-session'
					: scenario === 'config-notify-old'
						? 'session-1'
						: params.sessionId,
			);
		}
		send({id, result: {stopReason: 'end_turn'}});
	} else if (
		scenario === 'config-notify-unprompted' &&
		method === '_renameSession'
	) {
		if (nextSession) {
			model = 'confirmed';
			notifyConfig(`session-${nextSession}`);
		}
		send({id, error: {code: -32601, message: 'fixture unsupported'}});
	} else if (scenario === 'config-notify-close' && method === 'session/close') {
		model = 'confirmed';
		notifyConfig(params.sessionId);
		send({id, result: {}});
	} else if (id !== undefined) send({id, result: {}});
});
