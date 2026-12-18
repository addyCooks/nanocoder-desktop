import {
	type ClientCapabilities,
	type ContentBlock,
	client,
	type Implementation,
	type McpServerHttp,
	methods,
	PROTOCOL_VERSION,
	type PromptRequest,
	RequestError,
	type RequestPermissionRequest,
	type RequestPermissionResponse,
	type ResumeSessionResponse,
	type SessionNotification,
} from '@agentclientprotocol/sdk';
import {readTextForAgent} from '@/main/files/acp-fs';
import {
	describeAgent,
	type ExtensionProbes,
	START_MODELS_METHOD,
} from '@/main/nanocoder/capabilities';
import {
	projectConfigOptions,
	sessionModeOptions,
} from '@/main/nanocoder/control-options';
import {
	confirmsDisabledTools,
	disabledToolsMeta,
} from '@/main/nanocoder/disabled-tools';
import {type Exit, launchNanocoder, waitForExit} from '@/main/nanocoder/launch';
import {
	ProtocolViolation,
	protocolStream,
} from '@/main/nanocoder/protocol-stream';
import {
	type ConfigOptionsObserver,
	createSessionControls,
	type SessionOffers,
} from '@/main/nanocoder/session-controls';
import {
	type SessionTitleChange,
	sessionTitle,
} from '@/main/nanocoder/session-title';
import {
	parseStartModels,
	type StartModelList,
	startWithMeta,
} from '@/main/nanocoder/start-models';
import {redact, StderrRing} from '@/main/nanocoder/stderr-ring';
import {
	parseTimelineEntries,
	parseTimelineRead,
	type TimelineEntry,
	type TimelineRead,
} from '@/main/nanocoder/timeline';
import {type TrustRefusal, trustRefusal} from '@/main/nanocoder/trust';
import {toTurnEvent} from '@/main/nanocoder/turn-events';
import {parsePromptMetadata} from '@/main/nanocoder/turn-metadata';
import {
	supportsClientMcpServers,
	supportsDisabledTools,
} from '@/main/nanocoder/version-policy';
import type {
	ConnectedAgent,
	NanocoderMode,
	NanocoderRuntime,
	ProjectConfigSelect,
	SessionInfo,
	StartSelection,
	StreamMetadata,
	TurnEvent,
	TurnResult,
} from '@/shared/ipc';
import {
	type ProviderSetupRequest,
	type ProviderSetupResult,
	providerSetupResult,
} from '@/shared/provider-setup';

export type {SessionOffers} from '@/main/nanocoder/session-controls';

const INITIALIZE_TIMEOUT_MS = 60_000;
const MODES = new Set<string>([
	'normal',
	'auto-accept',
	'yolo',
	'plan',
	'architect',
]);
const SHUTDOWN_GRACE_MS = 5_000;
const NANOCODER_PREFIX = '[nanocoder] ';

// readTextFile is advertised (ACP-02) and answered by readTextForAgent (ACP-11).
const CLIENT_CAPABILITIES: ClientCapabilities = {
	fs: {readTextFile: true, writeTextFile: false},
	terminal: false,
};

const preDispatchFailures = new WeakSet<object>();

export function markPreDispatchFailure<T extends object>(error: T): T {
	preDispatchFailures.add(error);
	return error;
}

export function isPreDispatchFailure(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		preDispatchFailures.has(error)
	);
}

export class NanocoderFailure extends Error {
	constructor(
		readonly code: 'AGENT_UNAVAILABLE' | 'UNSUPPORTED' | 'NOT_FOUND',
		message: string,
		readonly trust?: TrustRefusal,
	) {
		super(message);
	}
}

export interface NanocoderConnection {
	readonly agent: ConnectedAgent;
	readonly stderr: StderrRing;
	readonly exited: Promise<Exit>;
	// Whether sessions get the desktop's browser server (ACP-22).
	readonly browserServer?: boolean;
	// Whether this Nanocoder can turn its own browser off per session (BRW-18).
	readonly browserSwitch?: boolean;
	// The mode Nanocoder last confirmed for a session; the public-site rule reads it (BRW-16).
	sessionMode?(sessionId: string): NanocoderMode | undefined;
	listSessions?(): Promise<unknown>;
	newSession(mode: NanocoderMode, start?: StartSelection): Promise<SessionInfo>;
	// The providers and models a new session could start on, with no session opened (DEC-51).
	providerSetup?(request: ProviderSetupRequest): Promise<ProviderSetupResult>;
	addProvider?(preset: string, model: string): Promise<void>;
	listModels?(provider?: string): Promise<StartModelList>;
	resumeSession(
		sessionId: string,
		mode: NanocoderMode,
	): Promise<ResumedSession>;
	deleteSession(sessionId: string): Promise<void>;
	renameSession(sessionId: string, title: string): Promise<string>;
	pinSession(sessionId: string, pinned: boolean): Promise<void>;
	// Read-only views of Nanocoder's pre-edit snapshots for one live session (GIT-09).
	listTimeline(sessionId: string): Promise<TimelineEntry[]>;
	readTimeline(
		sessionId: string,
		checkpointId: string,
		path: string,
	): Promise<TimelineRead>;
	getSessionOffers(sessionId: string): SessionOffers | undefined;
	observeConfigOptions?(observer: ConfigOptionsObserver): () => void;
	setMode(sessionId: string, mode: NanocoderMode): Promise<SessionInfo>;
	setConfigOption(
		sessionId: string,
		configId: ProjectConfigSelect['id'],
		value: string,
	): Promise<SessionOffers>;
	assertCanPrompt?(sessionId: string): void;
	prompt(
		sessionId: string,
		text: string,
		attachments?: ContentBlock[],
	): Promise<NanocoderTurnResult>;
	cancel(sessionId: string): Promise<void>;
	probeExtensions(): Promise<ExtensionProbes>;
	close(): Promise<void>;
}

export interface NanocoderTurnResult extends TurnResult {
	metadata?: StreamMetadata;
}

export interface ResumedSession {
	session: SessionInfo;
	// What Nanocoder replayed, oldest first. Replayed tool calls are finished history (ACP-07).
	history: TurnEvent[];
}

// One per session: the server Nanocoder connects to, and the secret's revocation (DEC-47).
export interface McpServerLease {
	server: McpServerHttp & {type: 'http'};
	// Names the session once Nanocoder has created it, so calls can be traced to their chat.
	bind(sessionId: string): void;
	release(): void;
}

export interface SessionMcpServers {
	ready(): boolean;
	lease(): McpServerLease | undefined;
}

export interface ConnectOptions {
	runtime: Pick<NanocoderRuntime, 'nodePath' | 'cliPath'>;
	root: string;
	clientInfo: Implementation;
	env?: NodeJS.ProcessEnv;
	homeDir?: string;
	stderr?: StderrRing;
	launch?: typeof launchNanocoder;
	initializeTimeoutMs?: number;
	shutdownGraceMs?: number;
	probeTimeoutMs?: number;
	signal?: AbortSignal;
	mcpServers?: SessionMcpServers;
	// Read at each session start, so a settings change applies to the next one (BRW-18).
	disabledTools?: () => readonly string[];
	onUpdate?: (update: SessionNotification['update']) => void;
	onSessionUpdate?: (notification: SessionNotification) => void;
	onTitleChanged?: (change: SessionTitleChange) => void;
	// Without it, every permission request is answered as cancelled: nothing is allowed by default.
	onPermission?: (
		request: RequestPermissionRequest,
	) => Promise<RequestPermissionResponse>;
}

export function describeExit(exit: Exit): string {
	if (exit.signal) {
		return `Nanocoder could not start (signal ${exit.signal})`;
	}
	if (exit.code !== null) {
		return `Nanocoder could not start (exit code ${exit.code})`;
	}
	return 'Nanocoder could not start';
}

// Nanocoder answers a missing session with an internal error that says so in `data.details`.
function missingSession(error: unknown): NanocoderFailure | undefined {
	const details =
		error instanceof RequestError
			? (error.data as {details?: unknown} | undefined)?.details
			: undefined;
	return typeof details === 'string' && details.startsWith('Session not found')
		? new NanocoderFailure(
				'NOT_FOUND',
				"Nanocoder no longer has this session. It was deleted, or removed by Nanocoder's retention settings.",
			)
		: undefined;
}

function failedToResume(): NanocoderFailure {
	return new NanocoderFailure(
		'AGENT_UNAVAILABLE',
		'Nanocoder could not resume the session',
	);
}

export function nanocoderMessage(lines: readonly string[]): string | undefined {
	return lines
		.filter(line => line.startsWith(NANOCODER_PREFIX))
		.at(-1)
		?.slice(NANOCODER_PREFIX.length);
}

export async function connectNanocoder(
	options: ConnectOptions,
): Promise<NanocoderConnection> {
	options.signal?.throwIfAborted();
	const child = (options.launch ?? launchNanocoder)(
		options.runtime,
		['--acp'],
		options.root,
		options.env,
	);
	const exited = waitForExit(child);
	const stderr = options.stderr ?? new StderrRing({homeDir: options.homeDir});
	let violated = false;

	// EPIPE after Nanocoder exits is reported through the exit, not as a crash.
	child.stdin.on('error', () => {});
	child.stderr.setEncoding('utf8');
	child.stderr.on('data', (chunk: string) => stderr.write(chunk));
	child.stderr.on('end', () => stderr.flush());

	// Set while session/resume replays history, so replayed updates are not shown as new activity.
	let replay:
		| {
				sessionId: string;
				updates: SessionNotification['update'][];
				bytes: number;
				failed: boolean;
		  }
		| undefined;
	let disposed = false;
	const clearReplay = () => {
		if (!replay) return;
		replay.updates.length = 0;
		replay.bytes = 0;
	};
	const readySessions = new Set<string>();
	const liveModes = new Map<string, NanocoderMode>();
	const activePrompts = new Map<Promise<unknown>, string>();
	let notificationControls:
		| ReturnType<typeof createSessionControls>
		| undefined;
	let canCloseSession = false;
	const leases = new Map<string, McpServerLease>();
	const releaseLease = (sessionId: string) => {
		leases.get(sessionId)?.release();
		leases.delete(sessionId);
	};
	const releaseLeases = () => {
		for (const lease of leases.values()) lease.release();
		leases.clear();
	};
	const keepLease = (sessionId: string, lease: McpServerLease | undefined) => {
		releaseLease(sessionId);
		if (!lease) return;
		if (disposed) {
			lease.release();
			return;
		}
		lease.bind(sessionId);
		leases.set(sessionId, lease);
	};
	// The SDK forwards the request's params object to the transport.
	const attemptedPromptWrites = new WeakSet<object>();
	const stream = protocolStream(
		child.stdout,
		child.stdin,
		line => {
			violated = true;
			stderr.append(`[stdout] ${line}`);
			child.kill();
		},
		message => {
			connection.signal.throwIfAborted();
			if (
				'method' in message &&
				message.method === methods.agent.session.prompt &&
				typeof message.params === 'object' &&
				message.params !== null
			)
				attemptedPromptWrites.add(message.params);
		},
	);

	const connection = client({name: options.clientInfo.name})
		.onRequest(methods.client.session.requestPermission, ({params}) =>
			options.onPermission
				? options.onPermission(params)
				: {outcome: {outcome: 'cancelled'}},
		)
		.onRequest(methods.client.fs.readTextFile, ({params}) =>
			readTextForAgent(options.root, params),
		)
		.onNotification(methods.client.session.update, ({params}) => {
			if (replay) {
				if (disposed || params.sessionId !== replay.sessionId || replay.failed)
					return;
				const bytes = Buffer.byteLength(JSON.stringify(params.update), 'utf8');
				if (
					replay.updates.length >= 100_000 ||
					replay.bytes + bytes > 16 * 1024 * 1024
				) {
					replay.failed = true;
					clearReplay();
					void close();
					return;
				}
				replay.bytes += bytes;
				replay.updates.push(params.update);
			} else {
				const update = params.update as {
					sessionUpdate?: unknown;
					currentModeId?: unknown;
				};
				if (
					update.sessionUpdate === 'current_mode_update' &&
					typeof update.currentModeId === 'string' &&
					MODES.has(update.currentModeId)
				)
					liveModes.set(
						params.sessionId,
						update.currentModeId as NanocoderMode,
					);
				options.onUpdate?.(params.update);
				options.onSessionUpdate?.(params);
			}
		})
		.onNotification(
			'_nanocoder/sessionTitleChanged',
			sessionTitle,
			({params}) => {
				if (params) options.onTitleChanged?.(params);
			},
		)
		.connect({
			...stream,
			// The SDK drops malformed config entries; authority must see the original.
			readable: stream.readable.pipeThrough(
				new TransformStream({
					transform(frame, controller) {
						notificationControls?.receiveConfigNotification(frame, !!replay);
						controller.enqueue(frame);
					},
				}),
			),
		});

	const closeQuietly = async (sessionId: string) => {
		releaseLease(sessionId);
		if (!canCloseSession) return;
		await connection.agent
			.request(methods.agent.session.close, {sessionId})
			.catch(() => undefined);
	};

	let closing: Promise<void> | undefined;
	let hasExited = false;
	const close = (): Promise<void> => {
		disposed = true;
		releaseLeases();
		clearReplay();
		notificationControls?.dispose();
		closing ??= (async () => {
			const grace = options.shutdownGraceMs ?? SHUTDOWN_GRACE_MS;
			const terminate = () => {
				connection.close();
				child.stdin.end();
				child.kill();
			};
			const timer = setTimeout(terminate, grace);
			const kill = setTimeout(() => {
				child.kill('SIGKILL');
				child.stdin.destroy();
				child.stdout.destroy();
				child.stderr.destroy();
			}, grace * 2);
			if (!hasExited) {
				for (const sessionId of new Set(activePrompts.values()))
					void connection.agent
						.notify(methods.agent.session.cancel, {sessionId})
						.catch(() => undefined);
				await Promise.all([...readySessions].map(closeQuietly));
			}
			await Promise.allSettled([...activePrompts.keys()]);
			readySessions.clear();
			child.stdin.end();
			connection.close();
			await exited;
			clearTimeout(timer);
			clearTimeout(kill);
		})();
		return closing;
	};
	const abort = () => {
		void close();
	};
	options.signal?.addEventListener('abort', abort, {once: true});
	void exited.then(() => options.signal?.removeEventListener('abort', abort));
	void exited.then(() => {
		hasExited = true;
		disposed = true;
		releaseLeases();
		clearReplay();
		notificationControls?.dispose();
	});

	const timeoutMs = options.initializeTimeoutMs ?? INITIALIZE_TIMEOUT_MS;
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		connection.close();
	}, timeoutMs);
	const response = await connection.agent
		.request(methods.agent.initialize, {
			protocolVersion: PROTOCOL_VERSION,
			clientCapabilities: CLIENT_CAPABILITIES,
			clientInfo: options.clientInfo,
		})
		.catch(() => undefined);
	clearTimeout(timer);

	if (!response) {
		await close();
		stderr.flush();
		const exit = await exited;
		if (violated) {
			throw new NanocoderFailure(
				'AGENT_UNAVAILABLE',
				new ProtocolViolation().message,
			);
		}
		if (timedOut) {
			throw new NanocoderFailure(
				'AGENT_UNAVAILABLE',
				`Nanocoder did not answer within ${timeoutMs / 1000} seconds`,
			);
		}
		const own = nanocoderMessage(stderr.lines());
		const trust = own === undefined ? undefined : trustRefusal(own);
		// Nanocoder's advice to pass --trust-directory does not apply here: the desktop records trust itself.
		throw new NanocoderFailure(
			'AGENT_UNAVAILABLE',
			trust?.summary ?? own ?? describeExit(exit),
			trust,
		);
	}

	if (response.protocolVersion !== PROTOCOL_VERSION) {
		await close();
		throw new NanocoderFailure(
			'UNSUPPORTED',
			`Nanocoder uses ACP protocol version ${response.protocolVersion}; this app supports version ${PROTOCOL_VERSION}`,
		);
	}

	const agent = describeAgent(options.root, response);
	canCloseSession = agent.capabilities.sessions.close;
	const browserServers =
		options.mcpServers?.ready() &&
		agent.capabilities.mcp.http &&
		supportsClientMcpServers(agent.version)
			? options.mcpServers
			: undefined;

	// A session is handed out only once its mode is set, so nothing can prompt it before (DEC-31).
	const applyMode = async (
		sessionId: string,
		mode: NanocoderMode,
		availableModes: ReadonlyArray<{id: string}> | undefined,
	): Promise<void> => {
		try {
			if (!sessionModeOptions(availableModes).includes(mode)) {
				throw new NanocoderFailure(
					'UNSUPPORTED',
					`Nanocoder does not offer the ${mode} mode`,
				);
			}
			await connection.agent
				.request(methods.agent.session.setMode, {sessionId, modeId: mode})
				.catch(() => {
					throw new NanocoderFailure(
						'AGENT_UNAVAILABLE',
						`Nanocoder did not set the ${mode} mode`,
					);
				});
			liveModes.set(sessionId, mode);
		} catch (error) {
			await closeQuietly(sessionId);
			throw error;
		}
	};

	const sessionControls = createSessionControls({
		isReady: sessionId => readySessions.has(sessionId) && !closing,
		isPrompting: () => activePrompts.size > 0,
		setReady: (sessionId, ready) => {
			if (ready) readySessions.add(sessionId);
			else readySessions.delete(sessionId);
		},
		setMode: (sessionId, mode) =>
			connection.agent.request(methods.agent.session.setMode, {
				sessionId,
				modeId: mode,
			}),
		setConfigOption: async (sessionId, configId, value) =>
			(
				await connection.agent.request(methods.agent.session.setConfigOption, {
					sessionId,
					configId,
					value,
				})
			).configOptions,
		failure: (code, message) => new NanocoderFailure(code, message),
		perSessionModel: agent.capabilities.perSessionModel,
	});
	notificationControls = sessionControls;

	// Before 1.32.0 there is no switch: nothing is sent, and the capability gate says why (DEC-48).
	const browserSwitch = supportsDisabledTools(agent.version);
	const sessionTools = () =>
		browserSwitch ? [...(options.disabledTools?.() ?? [])] : [];
	// Asking Nanocoder to turn a tool off counts only once it says so; otherwise the session is refused (DEC-48).
	const confirmTools = async (
		sessionId: string,
		requested: readonly string[],
		meta: unknown,
	) => {
		if (confirmsDisabledTools(requested, meta)) return;
		await closeQuietly(sessionId);
		throw new NanocoderFailure(
			'UNSUPPORTED',
			"Nanocoder did not confirm that its own browser tool is off for this session. Update Nanocoder, or allow Nanocoder's browser in the browser tab.",
		);
	};

	const newSession = async (
		mode: NanocoderMode,
		start?: StartSelection,
	): Promise<SessionInfo> => {
		const lease = browserServers?.lease();
		const tools = sessionTools();
		const meta = {...disabledToolsMeta(tools)._meta, ...startWithMeta(start)};
		const created = await connection.agent
			.request(methods.agent.session.new, {
				cwd: options.root,
				mcpServers: lease ? [lease.server] : [],
				...(Object.keys(meta).length > 0 ? {_meta: meta} : {}),
			})
			.catch(() => {
				lease?.release();
				throw new NanocoderFailure(
					'AGENT_UNAVAILABLE',
					'Nanocoder could not start a session',
				);
			});
		keepLease(created.sessionId, lease);
		await confirmTools(created.sessionId, tools, created._meta);
		if (start?.requireConfirmation) {
			const choices = projectConfigOptions(created.configOptions);
			if (
				!choices?.some(
					o => o.id === 'provider' && o.currentValue === start.provider,
				) ||
				!choices.some(o => o.id === 'model' && o.currentValue === start.model)
			) {
				await closeQuietly(created.sessionId);
				throw new NanocoderFailure(
					'UNSUPPORTED',
					'Nanocoder did not confirm the selected provider and model. Your message was not sent.',
				);
			}
		}
		await applyMode(created.sessionId, mode, created.modes?.availableModes);
		sessionControls.remember(
			created.sessionId,
			created.modes?.availableModes,
			created.configOptions,
		);
		readySessions.add(created.sessionId);
		return {id: created.sessionId, mode};
	};

	// The project root is sent, but Nanocoder ignores it and resumes in the directory it saved (the desktop
	// only creates sessions at the root, DEC-30), then starts the session in auto-accept.
	const resumeSession = async (
		sessionId: string,
		mode: NanocoderMode,
	): Promise<ResumedSession> => {
		if (mode === 'yolo') mode = 'normal';
		if (disposed) throw failedToResume();
		if (replay)
			throw new NanocoderFailure(
				'AGENT_UNAVAILABLE',
				'A session replay is already active',
			);
		if (!agent.capabilities.sessions.resume) {
			throw new NanocoderFailure(
				'UNSUPPORTED',
				'This version of Nanocoder cannot resume sessions',
			);
		}
		const replayed = {
			sessionId,
			updates: [] as SessionNotification['update'][],
			bytes: 0,
			failed: false,
		};
		replay = replayed;
		// Nanocoder drops the servers a resumed session had and connects the ones sent now.
		releaseLease(sessionId);
		const lease = browserServers?.lease();
		const tools = sessionTools();
		let resumed: ResumeSessionResponse;
		let history: TurnEvent[];
		try {
			resumed = await connection.agent.request(methods.agent.session.resume, {
				sessionId,
				cwd: options.root,
				mcpServers: lease ? [lease.server] : [],
				...disabledToolsMeta(tools),
			});
			// Replayed updates are handled in the same turn of the event loop as the answer.
			await new Promise(resolve => setImmediate(resolve));
			if (replayed.failed || disposed || replay !== replayed)
				throw failedToResume();
			history = replayed.updates.flatMap(
				update =>
					toTurnEvent(update, {history: true, projectRoot: options.root}) ?? [],
			);
		} catch (error) {
			lease?.release();
			if (replayed.failed) {
				await close();
				throw new NanocoderFailure(
					'AGENT_UNAVAILABLE',
					'Nanocoder replay exceeded the safe history limit',
				);
			}
			throw missingSession(error) ?? failedToResume();
		} finally {
			replayed.updates.length = 0;
			replayed.bytes = 0;
			if (replay === replayed) replay = undefined;
		}
		keepLease(sessionId, lease);
		try {
			await confirmTools(sessionId, tools, resumed._meta);
		} catch (error) {
			history.length = 0;
			throw error;
		}
		await applyMode(sessionId, mode, resumed.modes?.availableModes);
		if (disposed) {
			history.length = 0;
			throw failedToResume();
		}
		sessionControls.remember(
			sessionId,
			resumed.modes?.availableModes,
			resumed.configOptions,
		);
		readySessions.add(sessionId);
		return {
			session: {id: sessionId, mode},
			history,
		};
	};

	const listSessions = async (): Promise<unknown> => {
		const failed = () =>
			new NanocoderFailure(
				'AGENT_UNAVAILABLE',
				'Nanocoder could not list saved sessions',
			);
		if (disposed) throw failed();
		if (!agent.capabilities.sessions.list)
			throw new NanocoderFailure(
				'UNSUPPORTED',
				'This version of Nanocoder cannot list saved sessions',
			);
		return connection.agent
			.request(methods.agent.session.list, {cwd: options.root})
			.catch(() => {
				throw failed();
			});
	};

	const deleteSession = async (sessionId: string): Promise<void> => {
		if (!agent.capabilities.sessions.delete) {
			throw new NanocoderFailure(
				'UNSUPPORTED',
				'This version of Nanocoder cannot delete sessions',
			);
		}
		await connection.agent
			.request(methods.agent.session.delete, {sessionId})
			.catch(() => {
				throw new NanocoderFailure(
					'AGENT_UNAVAILABLE',
					'Nanocoder could not delete the session',
				);
			});
		releaseLease(sessionId);
		liveModes.delete(sessionId);
		sessionControls.forget(sessionId);
	};

	const assertCanPrompt = (sessionId: string): void => {
		if (disposed || connection.signal.aborted)
			throw markPreDispatchFailure(
				new NanocoderFailure('AGENT_UNAVAILABLE', 'Nanocoder is disconnected'),
			);
		if (!sessionControls.canPrompt())
			throw markPreDispatchFailure(
				new NanocoderFailure(
					'AGENT_UNAVAILABLE',
					'Restart Nanocoder before sending after an unconfirmed model change',
				),
			);
		if (!readySessions.has(sessionId)) {
			throw markPreDispatchFailure(
				new NanocoderFailure(
					'AGENT_UNAVAILABLE',
					'The session cannot accept a prompt until its mode is set',
				),
			);
		}
	};

	const prompt = async (
		sessionId: string,
		text: string,
		attachments: ContentBlock[] = [],
	): Promise<NanocoderTurnResult> => {
		assertCanPrompt(sessionId);
		const params: PromptRequest = {
			sessionId,
			prompt: [{type: 'text', text}, ...attachments],
		};
		const pending = connection.agent
			.request(methods.agent.session.prompt, params)
			.catch((error: unknown) => {
				// The SDK can reject while its write is still queued.
				if (connection.signal.aborted && !attemptedPromptWrites.has(params))
					throw markPreDispatchFailure(
						new NanocoderFailure(
							'AGENT_UNAVAILABLE',
							'Nanocoder stopped before sending the prompt',
						),
					);
				// An error answer means Nanocoder is still running; anything else is the connection going.
				throw new NanocoderFailure(
					'AGENT_UNAVAILABLE',
					error instanceof RequestError
						? `Nanocoder could not finish the turn: ${redact(error.message, options.homeDir)}`
						: 'Nanocoder stopped during the turn',
				);
			});
		activePrompts.set(pending, sessionId);
		try {
			const response = await pending;
			const metadata = parsePromptMetadata(response);
			return {
				stopReason: response.stopReason,
				...(metadata ? {metadata} : {}),
			};
		} finally {
			activePrompts.delete(pending);
		}
	};

	let renameMethod: string | undefined;
	const renameSession = async (
		sessionId: string,
		title: string,
	): Promise<string> => {
		if (!renameMethod)
			throw new NanocoderFailure(
				'UNSUPPORTED',
				'Session rename is unavailable',
			);
		const change = sessionTitle({sessionId, title});
		if (!change)
			throw new NanocoderFailure(
				'UNSUPPORTED',
				'Choose a non-empty, bounded title',
			);
		try {
			const response: unknown = await connection.agent.request(
				renameMethod,
				change,
			);
			const renamed = sessionTitle({
				sessionId: change.sessionId,
				title:
					typeof response === 'object' &&
					response !== null &&
					'title' in response
						? response.title
						: undefined,
			});
			if (!renamed) throw new Error();
			return renamed.title;
		} catch (error) {
			throw (
				missingSession(error) ??
				new NanocoderFailure(
					'AGENT_UNAVAILABLE',
					'Nanocoder could not rename the session',
				)
			);
		}
	};
	let pinMethod: string | undefined;
	const pinSession = async (
		sessionId: string,
		pinned: boolean,
	): Promise<void> => {
		if (!pinMethod)
			throw new NanocoderFailure(
				'UNSUPPORTED',
				'Session pinning is unavailable',
			);
		try {
			const response: unknown = await connection.agent.request(pinMethod, {
				sessionId,
				pinned,
			});
			if (
				typeof response !== 'object' ||
				response === null ||
				!('pinned' in response) ||
				response.pinned !== pinned
			)
				throw new Error();
		} catch (error) {
			throw (
				missingSession(error) ??
				new NanocoderFailure(
					'AGENT_UNAVAILABLE',
					'Nanocoder could not pin the session',
				)
			);
		}
	};
	let timelineListMethod: string | undefined;
	let timelineReadMethod: string | undefined;
	const timelineRequest = async (
		method: string | undefined,
		params: Record<string, string>,
	): Promise<unknown> => {
		if (!method)
			throw new NanocoderFailure(
				'UNSUPPORTED',
				'Nanocoder did not offer its snapshot timeline',
			);
		try {
			return await connection.agent.request(method, params);
		} catch (error) {
			throw (
				missingSession(error) ??
				new NanocoderFailure(
					'AGENT_UNAVAILABLE',
					'Nanocoder could not read its snapshot timeline',
				)
			);
		}
	};
	const listTimeline = async (sessionId: string): Promise<TimelineEntry[]> => {
		const entries = parseTimelineEntries(
			await timelineRequest(timelineListMethod, {sessionId}),
		);
		if (!entries)
			throw new NanocoderFailure(
				'AGENT_UNAVAILABLE',
				'Nanocoder answered the snapshot timeline in an unknown shape',
			);
		return entries;
	};
	const readTimeline = async (
		sessionId: string,
		checkpointId: string,
		path: string,
	): Promise<TimelineRead> => {
		const read = parseTimelineRead(
			await timelineRequest(timelineReadMethod, {
				sessionId,
				checkpointId,
				path,
			}),
		);
		if (!read)
			throw new NanocoderFailure(
				'AGENT_UNAVAILABLE',
				'Nanocoder answered the snapshot read in an unknown shape',
			);
		return read;
	};
	const listModels = async (provider?: string): Promise<StartModelList> => {
		if (!agent.capabilities.startModels)
			throw new NanocoderFailure(
				'UNSUPPORTED',
				'This version of Nanocoder cannot list models before a session exists',
			);
		const unavailable = () =>
			new NanocoderFailure(
				'AGENT_UNAVAILABLE',
				'Nanocoder could not list its models',
			);
		let answer: unknown;
		try {
			answer = await connection.agent.request(START_MODELS_METHOD, {
				cwd: options.root,
				...(provider === undefined ? {} : {provider}),
			});
		} catch {
			throw unavailable();
		}
		if (
			agent.capabilities.providerSetup &&
			!provider &&
			answer &&
			typeof answer === 'object' &&
			'needsProvider' in answer &&
			answer.needsProvider === true
		) {
			return {provider: '', providers: [], model: '', models: []};
		}
		const list = parseStartModels(answer);
		if (!list) throw unavailable();
		return list;
	};
	const probeExtensions = async (): Promise<ExtensionProbes> => {
		const probe = async (
			name: string,
			expected: string,
		): Promise<string | undefined> => {
			for (const method of [`_${name}`, name]) {
				try {
					// No session ID or title: the pinned implementation refuses before any I/O.
					await connection.agent.request(method, {});
					return undefined;
				} catch (error) {
					if (!(error instanceof RequestError)) return undefined;
					const details = (error.data as {details?: unknown} | undefined)
						?.details;
					if (error.code === -32602 || details === expected) return method;
					if (
						error.code !== -32601 &&
						details !== `Unknown extension method: ${method}`
					)
						return undefined;
				}
			}
			return undefined;
		};
		let timer: ReturnType<typeof setTimeout> | undefined;
		const probes = Promise.all([
			probe(
				'renameSession',
				'renameSession requires string sessionId and title params',
			),
			probe('timeline/list', 'timeline/list requires a string sessionId'),
			probe(
				'pinSession',
				'pinSession requires a string sessionId and a boolean pinned',
			),
			// Answered only under its prefixed name, so the bare attempt is refused harmlessly.
			probe(
				'nanocoder/timeline/read',
				'timeline/read requires string sessionId, checkpointId and path',
			),
		]).then(([rename, timeline, pin, read]) => ({rename, timeline, pin, read}));
		try {
			const result = await Promise.race([
				probes,
				new Promise<undefined>(resolve => {
					timer = setTimeout(
						() => resolve(undefined),
						options.probeTimeoutMs ?? 2_000,
					);
				}),
			]);
			renameMethod = result?.rename;
			pinMethod = result?.pin;
			timelineListMethod = result?.timeline;
			timelineReadMethod = result?.read;
			return {
				rename: !!result?.rename,
				timeline: !!result?.timeline,
				pin: !!result?.pin,
				read: !!result?.read,
			};
		} finally {
			clearTimeout(timer);
		}
	};

	const api: NanocoderConnection = {
		agent,
		stderr,
		exited,
		browserServer: browserServers !== undefined,
		browserSwitch,
		sessionMode: sessionId => liveModes.get(sessionId),
		listSessions,
		newSession,
		...(agent.capabilities.providerSetup
			? {
					providerSetup: async (request: ProviderSetupRequest) => {
						const verify =
							request.action === 'save' && !!request.answers.apiKey;
						const result = providerSetupResult.parse(
							await connection.agent.request('_nanocoder/providers/setup', {
								...request,
								...(verify ? {verifyKey: true} : {}),
								cwd: options.root,
							}),
						);
						if (verify && 'verificationError' in result) return result;
						if (
							request.action === 'templates'
								? 'templates' in result
								: 'models' in result &&
									(request.action === 'discover'
										? !result.added
										: !!result.added &&
											result.added === request.answers.providerName?.trim() &&
											result.models.length > 0)
						)
							return result;
						throw new Error('Provider setup was not confirmed');
					},
				}
			: {}),
		...(agent.capabilities.addProvider
			? {
					addProvider: async (preset: string, model: string) => {
						const result: unknown = await connection.agent.request(
							'_nanocoder/providers/add',
							{cwd: options.root, preset, model},
						);
						if (
							!result ||
							typeof result !== 'object' ||
							!('added' in result) ||
							result.added !== preset
						)
							throw new Error('Provider not confirmed');
					},
				}
			: {}),
		listModels,
		resumeSession,
		deleteSession,
		renameSession,
		pinSession,
		listTimeline,
		readTimeline,
		getSessionOffers: sessionControls.getSessionOffers,
		observeConfigOptions: sessionControls.observeConfigOptions,
		setMode: sessionControls.setMode,
		setConfigOption: sessionControls.setConfigOption,
		assertCanPrompt: sessionId => {
			if (api.prompt === prompt) assertCanPrompt(sessionId);
		},
		prompt,
		cancel: sessionId =>
			connection.agent.notify(methods.agent.session.cancel, {sessionId}),
		probeExtensions,
		close,
	};
	return api;
}
