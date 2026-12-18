import {writeFile} from 'node:fs/promises';
import {homedir, release} from 'node:os';
import {join} from 'node:path';
import {
	app,
	BrowserWindow,
	clipboard,
	dialog,
	Notification,
	type OpenDialogOptions,
	shell,
	systemPreferences,
	type WebContents,
} from 'electron';
import {z} from 'zod';
import {createActivityNotifier} from '@/main/activity-notifier';
import {createAgentPolicy} from '@/main/browser/agent-policy';
import {BrowserTabs} from '@/main/browser/browser-tabs';
import {
	clearBrowserPartition,
	createElectronViewFactory,
	createSystemOpener,
	isBrowserSession,
} from '@/main/browser/electron-view';
import {BrowserProfiles} from '@/main/browser/profiles';
import {SiteAccess} from '@/main/browser/site-access';
import {browserBrokerTools} from '@/main/browser-control/broker';
import {
	type BrowserMcpServer,
	createBrowserMcpServer,
} from '@/main/browser-control/mcp-server';
import {browserStatusTool} from '@/main/browser-control/status-tool';
import {
	type ComposerStateService,
	createComposerStateService,
} from '@/main/composer/composer-state';
import {createWorkspaceControls} from '@/main/controls/workspace-controls';
import {confirmYolo} from '@/main/controls/yolo-consent';
import {resolveAttachments} from '@/main/files/attachments';
import {checkpointFiles, resolveCheckpoint} from '@/main/files/checkpoints';
import {createFilesRuntime, type FilesRuntime} from '@/main/files/runtime';
import {registerBrowserHandlers} from '@/main/ipc/browser';
import {clipboardWriteSchema, writeClipboard} from '@/main/ipc/clipboard';
import {registerComposerHandlers} from '@/main/ipc/composer';
import {Dictation, dictationSchema, recordEnglish} from '@/main/ipc/dictation';
import {registerFilesHandlers} from '@/main/ipc/files';
import {registerGitActions} from '@/main/ipc/git-actions';
import {IpcFailure} from '@/main/ipc/handle-request';
import {registerHandler, registerSenderHandler} from '@/main/ipc/register';
import {registerTerminalHandlers} from '@/main/ipc/terminal';
import {registerWorkspaceHandlers} from '@/main/ipc/workspace';
import type {WorkspaceServices} from '@/main/ipc/workspace-services';
import {getZoomPercent, resetZoom, zoomRequestSchema} from '@/main/ipc/zoom';
import {disposeDesktop} from '@/main/lifecycle';
import {untilAborted} from '@/main/nanocoder/abort';
import {NanocoderFailure} from '@/main/nanocoder/acp-client';
import {DiagnosticsExporter} from '@/main/nanocoder/diagnostics';
import {bundledRuntimePaths, resolveNanocoder} from '@/main/nanocoder/runtime';
import {createLookup} from '@/main/nanocoder/runtime-lookup';
import {ProjectSupervisor} from '@/main/nanocoder/supervisor';
import type {TrustRefusal} from '@/main/nanocoder/trust';
import {confirmProjectTrust} from '@/main/projects/project-consent';
import {
	createProjectService,
	registerProject,
} from '@/main/projects/project-service';
import {isAllowedOrigin} from '@/main/security';
import {AgentCommandObserver} from '@/main/terminal/agent-command';
import {TerminalService} from '@/main/terminal/terminal-service';
import {createUtilityPtyHost} from '@/main/terminal/utility-host';
import {deleteHistoryDialog} from '@/main/threads/delete-history-consent';
import {ProjectActivityTracker} from '@/main/threads/project-activity';
import {createThreadService} from '@/main/threads/thread-service';
import {APP_NAME} from '@/shared/app-info';
import {BROWSER_CHANNELS, type BrowserEvent} from '@/shared/browser';
import {type CheckpointResult, checkpointSchema} from '@/shared/checkpoints';
import {FILES_CHANNELS, type FilesEvent} from '@/shared/files';
import {
	type AppInfo,
	CHANNELS,
	type ConnectResult,
	type NanocoderRuntime,
	type ProjectEvent,
	type ProjectInfo,
} from '@/shared/ipc';
import {TERMINAL_CHANNELS, type TerminalEvent} from '@/shared/terminal';

const runtimeDiscovery = new AbortController();
// A packaged build runs the Node and Nanocoder it ships and never searches PATH (REL-02).
const bundledRuntime = () =>
	app.isPackaged
		? bundledRuntimePaths(process.resourcesPath, process.platform)
		: undefined;
const lookupRuntime = createLookup(() =>
	resolveNanocoder({
		env: process.env,
		platform: process.platform,
		bundled: bundledRuntime(),
		untrustedRoots:
			workspaceServices.store?.projects
				.list()
				.map(project => project.canonicalRoot) ?? [],
		signal: runtimeDiscovery.signal,
	}),
);
let supervisor: ProjectSupervisor | undefined;
let activeProjectId: string | undefined;
let rendererAttachment = new AbortController();
let connecting: Promise<void> | undefined;
let rendererCleanup: Promise<void> = Promise.resolve();
let threads: ReturnType<typeof createThreadService> | undefined;
let controlRuntime: ReturnType<typeof createWorkspaceControls> | undefined;
let filesRuntime: FilesRuntime | undefined;
let appOrigins: readonly string[] = [];
let workspaceServices: WorkspaceServices = {};
let unsubscribeProjectEvents: (() => void) | undefined;
let terminal: TerminalService | undefined;
let browser: BrowserTabs | undefined;
let browserServer: BrowserMcpServer | undefined;
let activity: ProjectActivityTracker | undefined;
let composerState: ComposerStateService | undefined;
const agentCommands = new AgentCommandObserver((projectId, command) =>
	terminal?.setAgentCommand(projectId, command),
);

function availableControls() {
	if (!controlRuntime)
		throw new IpcFailure('UNAVAILABLE', 'The project controls are unavailable');
	return controlRuntime;
}

function invalidateControls() {
	for (const project of workspaceServices.store?.projects.list() ?? [])
		controlRuntime?.invalidate(project.id);
}

function stopProject(projectId: string) {
	if (!supervisor)
		throw new IpcFailure('AGENT_UNAVAILABLE', 'The desktop cannot stop now');
	composerState?.holdProject(projectId);
	const stopping = supervisor.stop(projectId);
	controlRuntime?.invalidate(projectId, stopping);
	return stopping;
}

// Only windows showing the app get events; the renderer never sees the IPC event object.
function sendProjectEvent(event: ProjectEvent): void {
	agentCommands.observe(event);
	for (const window of BrowserWindow.getAllWindows()) {
		if (
			!window.webContents.isDestroyed() &&
			isAllowedOrigin(window.webContents.getURL(), appOrigins)
		) {
			window.webContents.send(CHANNELS.projectEvent, event);
		}
	}
	// After the send: the activity this event causes carries a later sequence, and the
	// renderer drops anything older than what it has seen, so it must not overtake it.
	activity?.observe(event);
}

function sendFilesEvent(event: FilesEvent): void {
	for (const window of BrowserWindow.getAllWindows()) {
		if (
			!window.webContents.isDestroyed() &&
			isAllowedOrigin(window.webContents.getURL(), appOrigins)
		) {
			window.webContents.send(FILES_CHANNELS.event, event);
		}
	}
}

function sendTerminalEvent(event: TerminalEvent): void {
	for (const window of BrowserWindow.getAllWindows()) {
		if (
			!window.webContents.isDestroyed() &&
			isAllowedOrigin(window.webContents.getURL(), appOrigins)
		) {
			window.webContents.send(TERMINAL_CHANNELS.event, event);
		}
	}
}

function appWindow(): BrowserWindow | undefined {
	return BrowserWindow.getAllWindows().find(
		window =>
			!window.isDestroyed() &&
			isAllowedOrigin(window.webContents.getURL(), appOrigins),
	);
}

function sendBrowserEvent(event: BrowserEvent): void {
	for (const window of BrowserWindow.getAllWindows()) {
		if (
			!window.webContents.isDestroyed() &&
			isAllowedOrigin(window.webContents.getURL(), appOrigins)
		) {
			window.webContents.send(BROWSER_CHANNELS.event, event);
		}
	}
}

async function nanocoderRuntime(): Promise<NanocoderRuntime> {
	const resolution = await lookupRuntime();
	if (!resolution.ok) {
		throw new IpcFailure(resolution.code, resolution.message);
	}
	return resolution.runtime;
}

async function chooseProjectRoot(): Promise<string | undefined> {
	const options: OpenDialogOptions = {
		title: 'Open a project folder',
		properties: ['openDirectory'],
	};
	const window = BrowserWindow.getFocusedWindow();
	const picked = window
		? await dialog.showOpenDialog(window, options)
		: await dialog.showOpenDialog(options);
	const [folder] = picked.filePaths;
	return picked.canceled || !folder ? undefined : folder;
}

// A native dialog in main, so the renderer can never grant trust on the user's behalf.
async function confirmTrust(
	refusal: TrustRefusal,
	root: string,
): Promise<boolean> {
	return confirmProjectTrust({
		root,
		refusal,
		signal: rendererAttachment.signal,
		ask: async options => {
			const window = BrowserWindow.getFocusedWindow();
			const {response} = window
				? await dialog.showMessageBox(window, options)
				: await dialog.showMessageBox(options);
			return response;
		},
	});
}

async function connect(): Promise<ConnectResult> {
	const {signal} = rendererAttachment;
	await untilAborted(rendererCleanup, signal);
	signal.throwIfAborted();
	const currentSupervisor = supervisor;
	const projects = workspaceServices.projects;
	if (
		runtimeDiscovery.signal.aborted ||
		!currentSupervisor ||
		!threads ||
		!projects
	) {
		throw new IpcFailure(
			'AGENT_UNAVAILABLE',
			'The desktop cannot start a project now',
		);
	}
	if (connecting) {
		throw new IpcFailure('BUSY', 'Already connecting to Nanocoder', true);
	}
	let settle!: () => void;
	const attempt = new Promise<void>(resolve => {
		settle = resolve;
	});
	connecting = attempt;
	try {
		const selected = await untilAborted(
			Promise.resolve(projects.addProject({})),
			signal,
		);
		if (selected.status === 'cancelled') return selected;
		signal.throwIfAborted();
		if (runtimeDiscovery.signal.aborted)
			throw new IpcFailure('AGENT_UNAVAILABLE', 'The desktop is shutting down');
		const opened = await untilAborted(
			Promise.resolve(projects.openProject({projectId: selected.project.id})),
			signal,
		);
		if (opened.status !== 'opened') return opened;
		return connectedProject(opened.project, signal);
	} catch (error) {
		if (error instanceof NanocoderFailure)
			throw new IpcFailure(error.code, error.message);
		throw error;
	} finally {
		if (connecting === attempt) connecting = undefined;
		settle();
	}
}

function connectedProject(
	project: ProjectInfo,
	signal: AbortSignal,
): ConnectResult {
	const currentSupervisor = supervisor;
	if (!currentSupervisor || !threads)
		throw new IpcFailure('AGENT_UNAVAILABLE', 'The desktop cannot connect now');
	const connection = currentSupervisor.getConnection(project.id);
	signal.throwIfAborted();
	if (
		activeProjectId !== project.id ||
		currentSupervisor.getConnection(project.id) !== connection
	)
		throw new IpcFailure(
			'AGENT_UNAVAILABLE',
			'The project process changed while connecting',
		);
	threads.attachProject(project.id);
	currentSupervisor.replayState(project.id);
	return {status: 'connected', agent: connection.agent};
}

// What the exit guard needs to know, without exposing the tracker (CHAT-22).
export const unfinishedWork = {
	projects: (): readonly string[] => activity?.unfinished() ?? [],
	unsentText: (quitting: boolean) => composerState?.unsentText(quitting),
	onChange: (listener: () => void): (() => void) =>
		activity?.onChange(() => listener()) ?? (() => undefined),
	name: (projectId: string): string | undefined =>
		workspaceServices.store?.projects.get(projectId)?.displayName,
};

export function notifyWindowFocused(): void {
	activity?.focusWindow();
}

function hasFocusedWindow(): boolean {
	return BrowserWindow.getAllWindows().some(
		window => window.isFocused() && !window.isMinimized(),
	);
}

export function closeNanocoder(): Promise<void> {
	runtimeDiscovery.abort();
	rendererAttachment.abort(
		new IpcFailure('AGENT_UNAVAILABLE', 'The desktop is shutting down'),
	);
	return disposeDesktop({
		unsubscribe: unsubscribeProjectEvents,
		cancelPermissions: async () => {
			try {
				await Promise.all([
					terminal?.close(),
					browser?.close(),
					browserServer?.close(),
					rendererCleanup,
					connecting,
					threads?.detach(workspaceServices.store?.projects.list() ?? []),
				]);
			} finally {
				composerState?.dispose();
				composerState = undefined;
				filesRuntime?.dispose();
				controlRuntime?.dispose();
				threads?.dispose();
			}
		},
		supervisor: workspaceServices.supervisor,
		store: workspaceServices.store,
	});
}

function watchRenderer(contents: WebContents): void {
	if (isBrowserSession(contents.session)) return;
	let attached = false;
	const detach = () => {
		if (!attached) return;
		const attempt = connecting;
		rendererAttachment.abort(
			new IpcFailure('AGENT_UNAVAILABLE', 'The app renderer detached'),
		);
		rendererAttachment = new AbortController();
		activeProjectId = undefined;
		agentCommands.reset(null);
		activity?.reset();
		composerState?.setDraftPresence({present: false});
		composerState?.holdAll();
		invalidateControls();
		rendererCleanup = Promise.allSettled([
			terminal?.activate(null),
			browser?.activate(null),
			rendererCleanup,
			threads?.detach(
				runtimeDiscovery.signal.aborted
					? []
					: (workspaceServices.store?.projects.list() ?? []),
			),
			attempt,
		]).then(() => {});
	};
	contents.on('did-finish-load', () => {
		attached = isAllowedOrigin(contents.getURL(), appOrigins);
	});
	contents.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
		if (isMainFrame && !isInPlace) {
			detach();
			attached = isAllowedOrigin(url, appOrigins);
		}
	});
	contents.on('render-process-gone', detach);
	contents.once('destroyed', detach);
}

export function registerIpcHandlers(
	allowedOrigins: readonly string[],
	services: WorkspaceServices = {},
	promptRecallKey?: Uint8Array,
): void {
	appOrigins = allowedOrigins;
	if (services.store) {
		const store = services.store;
		const sites = new SiteAccess({
			get: () => store.getSettings().browserAllowedSites,
			set: list => {
				store.updateSettings({browserAllowedSites: list});
			},
		});
		terminal = new TerminalService({
			project: id => store.projects.get(id),
			projects: () => store.projects.list(),
			createHost: createUtilityPtyHost,
			emit: sendTerminalEvent,
		});
		browser = new BrowserTabs({
			project: id => store.projects.get(id),
			emit: sendBrowserEvent,
			publicSites: () => store.getSettings().publicBrowsingEnabled,
			downloadsPath: () => app.getPath('downloads'),
			profiles: new BrowserProfiles({
				get: () => {
					const settings = store.getSettings();
					return {
						profiles: settings.browserProfiles,
						assignments: settings.browserAssignments,
					};
				},
				set: data => {
					store.updateSettings({
						browserProfiles: data.profiles,
						browserAssignments: data.assignments,
					});
				},
			}),
			clearData: clearBrowserPartition,
			openExternal: createSystemOpener(appWindow),
			createView: createElectronViewFactory(appWindow),
			sites,
			// Questions join the approval shelf of the chat whose turn asked; no turn, no answer (DEC-50).
			policy: createAgentPolicy({
				publicSites: () => store.getSettings().publicBrowsingEnabled,
				mode: context =>
					context.sessionId === null
						? undefined
						: supervisor?.sessionMode(context.projectId, context.sessionId),
				ask: async (context, question, signal) =>
					context.sessionId === null || !supervisor
						? null
						: supervisor.askDesktop(
								context.projectId,
								context.sessionId,
								question,
								signal,
							),
				sites,
			}),
		});
		const pages = browser;
		browserServer = createBrowserMcpServer({
			version: app.getVersion(),
			tools: [
				browserStatusTool(projectId => pages.pageFor(projectId)),
				...browserBrokerTools(pages),
			],
		});
		// Until it listens, sessions get no server and the gate says why (BRW-17).
		void browserServer.start().catch(() => undefined);
	}
	supervisor = services.supervisor
		? undefined
		: new ProjectSupervisor({
				resolveRuntime: (root, signal) =>
					resolveNanocoder({
						env: process.env,
						platform: process.platform,
						bundled: bundledRuntime(),
						untrustedRoots: [root],
						signal,
					}),
				clientInfo: {
					name: 'nanocoder-desktop',
					title: APP_NAME,
					version: app.getVersion(),
				},
				homeDir: homedir(),
				confirmTrust,
				mcpServers: projectId => browserServer?.forProject(projectId),
				// Without a store to say otherwise, Nanocoder's own browser stays off (DEC-48).
				disabledTools: () =>
					services.store?.getSettings().nanocoderBrowserEnabled === true
						? []
						: ['browser'],
				activity: projectId =>
					threads?.activity(projectId) ?? {
						runningTurn: false,
						openSessions: 0,
						preparing: false,
						lastActivityAt: 0,
					},
				recover: async (project, connection, signal) => {
					await threads?.restore(project, connection, signal);
				},
			});
	const ownedSupervisor = supervisor;
	activity = new ProjectActivityTracker({
		active: () => activeProjectId,
		windowFocused: hasFocusedWindow,
		publish: (projectId, status) =>
			ownedSupervisor?.publishProjectActivity(projectId, status),
	});
	const quiet = services.quiet === true;
	activity.onChange(
		createActivityNotifier({
			// Hidden test runs never raise real operating system notifications.
			supported: () => !quiet && Notification.isSupported(),
			windowFocused: hasFocusedWindow,
			projectName: id => services.store?.projects.get(id)?.displayName,
			show: ({title, body}, onClick) => {
				const notification = new Notification({title, body});
				notification.on('click', onClick);
				notification.show();
			},
			open: projectId => {
				const [window] = BrowserWindow.getAllWindows();
				if (!window) return;
				if (window.isMinimized()) window.restore();
				window.show();
				window.focus();
				if (projectId !== activeProjectId)
					ownedSupervisor?.publishProjectRequested(projectId);
			},
		}),
	);
	workspaceServices = {
		...services,
		supervisor: services.supervisor ?? supervisor,
		stopProject: services.stopProject ?? (supervisor ? stopProject : undefined),
		restartProject:
			services.restartProject ??
			(supervisor
				? async projectId => {
						const chosen = workspaceServices.store?.projects.get(projectId);
						if (!chosen || !supervisor)
							throw new IpcFailure('NOT_FOUND', 'Project not found');
						if (connecting)
							throw new IpcFailure(
								'BUSY',
								'Already connecting to Nanocoder',
								true,
							);
						if (threads?.projectOperations.isBusy(projectId))
							throw new IpcFailure(
								'BUSY',
								'Stop the current operation first',
								true,
							);
						composerState?.holdProject(projectId);
						controlRuntime?.invalidate(projectId);
						const {signal} = rendererAttachment;
						const state = await untilAborted(
							supervisor.restart(chosen),
							signal,
						);
						if (
							state.status === 'ready' &&
							activeProjectId === projectId &&
							workspaceServices.projects
						) {
							const opened = await untilAborted(
								Promise.resolve(
									workspaceServices.projects.openProject({projectId}),
								),
								signal,
							);
							if (opened.status === 'opened') {
								try {
									connectedProject(opened.project, signal);
								} catch (error) {
									if (error instanceof NanocoderFailure)
										throw new IpcFailure(error.code, error.message);
									throw error;
								}
							}
						}
						return supervisor.getState(projectId);
					}
				: undefined),
		diagnostics:
			services.diagnostics ??
			(supervisor
				? new DiagnosticsExporter({
						read: (projectId, snapshotId) => {
							if (!supervisor)
								throw new IpcFailure('NOT_FOUND', 'Project not found');
							return supervisor.getCapturedDiagnostics(projectId, snapshotId);
						},
						review: async snapshot => {
							const {response} = await dialog.showMessageBox({
								type: 'question',
								title: 'Review redacted diagnostics',
								message: 'Review these diagnostics before exporting',
								detail:
									snapshot.lines.join('\n') || 'No diagnostics were captured.',
								buttons: ['Choose destination', 'Cancel'],
								defaultId: 1,
								cancelId: 1,
								noLink: true,
							});
							return response === 0;
						},
						chooseDestination: async () => {
							const chosen = await dialog.showSaveDialog({
								title: 'Export redacted diagnostics',
								defaultPath: 'nanocoder-diagnostics.txt',
								filters: [{name: 'Text', extensions: ['txt']}],
							});
							return chosen.canceled ? undefined : chosen.filePath;
						},
						write: (destination, contents) =>
							writeFile(destination, contents, {mode: 0o600, flag: 'wx'}),
					})
				: undefined),
		projects:
			services.projects ??
			(services.store && ownedSupervisor
				? createProjectService({
						store: services.store,
						chooseRoot: chooseProjectRoot,
						supervisor: {
							probeProject: (...args) => ownedSupervisor.probeProject(...args),
							stop: stopProject,
						},
						signal: () => rendererAttachment.signal,
						readyActiveProject: projectId => {
							if (activeProjectId !== projectId) return;
							const state = ownedSupervisor.getState(projectId);
							if (state.status === 'ready') return state;
						},
						beforeOpenProject: async (project, signal) => {
							await untilAborted(rendererCleanup, signal);
							signal.throwIfAborted();
							if (activeProjectId && activeProjectId !== project.id)
								composerState?.holdProject(activeProjectId);
							await terminal?.activate(project.id);
							signal.throwIfAborted();
							agentCommands.reset(project.id);
							browser?.activate(project.id);
						},
						projectsChanged: projectId =>
							ownedSupervisor.publishProjectsChanged(projectId),
						announceProject: project => {
							activeProjectId = project.id;
							activity?.activate(project.id);
							threads?.attachProject(project.id);
							supervisor?.announceProject(project);
						},
					})
				: undefined),
	};
	const store = services.store;
	composerState = store
		? createComposerStateService({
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
					threads?.activeTurnId(projectId, threadId) ?? null,
				isProjectBusy: (projectId, excludeThreadId) =>
					threads?.isProjectBusy(projectId, excludeThreadId) ?? false,
			})
		: undefined;
	const snapshotSupervisor = supervisor;
	filesRuntime = store
		? createFilesRuntime({
				projects: () => store.projects.list(),
				project: projectId => store.projects.get(projectId),
				editor: () => store.getSettings().editor,
				send: sendFilesEvent,
				openPath: file => shell.openPath(file),
				showItemInFolder: file => shell.showItemInFolder(file),
				agentChanges: snapshotSupervisor
					? {
							gate: projectId => {
								try {
									return snapshotSupervisor.getCapabilityGates(projectId)
										.features.agentChanges;
								} catch {
									return {
										enabled: false,
										reason: 'Nanocoder is not connected for this project.',
									};
								}
							},
							snapshots: (projectId, threadId) => {
								const sessionId = store.threads.get(
									projectId,
									threadId,
								)?.nanocoderSessionId;
								if (!sessionId) return undefined;
								try {
									const connection =
										snapshotSupervisor.getConnection(projectId);
									return {
										list: () => connection.listTimeline(sessionId),
										read: (checkpointId, path) =>
											connection.readTimeline(sessionId, checkpointId, path),
									};
								} catch {
									return undefined;
								}
							},
						}
					: undefined,
			})
		: undefined;
	threads =
		!services.threads && services.store && snapshotSupervisor
			? createThreadService({
					store: services.store,
					supervisor: snapshotSupervisor,
					promptRecallKey,
					onUndoOffered: offer => snapshotSupervisor.publishThreadUndo(offer),
					onEvent: event => {
						sendProjectEvent(event);
						filesRuntime?.tracker.observe(event);
					},
					composer: composerState,
					resolveAttachments: (project, attachments) => {
						const runtime = filesRuntime;
						if (!runtime)
							throw new IpcFailure(
								'UNAVAILABLE',
								'Attachments are unavailable',
							);
						let embedded = false;
						try {
							embedded =
								supervisor?.getConnection(project.id).agent.capabilities.prompt
									.embeddedContext === true;
						} catch {
							embedded = false;
						}
						return resolveAttachments(
							runtime.files,
							project,
							attachments,
							embedded,
							{
								current: projectId => {
									try {
										return browser?.currentPage({projectId}) ?? null;
									} catch {
										return null;
									}
								},
							},
						);
					},
					onSessionPrepared: context =>
						availableControls().hooks.onSessionPrepared(context),
					onThreadSelected: (projectId, threadId) => {
						composerState?.holdOtherThreads(projectId, threadId);
						controlRuntime?.hooks.onThreadSelected(projectId, threadId);
					},
					beforeFirstPrompt: context =>
						availableControls().hooks.beforeFirstPrompt(context),
					validateBeforePrepare: (lease, thread, reason) =>
						availableControls().hooks.validateBeforePrepare(
							lease,
							thread,
							reason,
						),
					resolveLiveMode: (...args) =>
						availableControls().hooks.resolveLiveMode(...args),
					confirmDeleteHistory: async ({project, thread}) => {
						const options = deleteHistoryDialog({project, thread});
						const window = BrowserWindow.getFocusedWindow();
						const {response} = window
							? await dialog.showMessageBox(window, options)
							: await dialog.showMessageBox(options);
						return response === 0;
					},
				})
			: undefined;
	workspaceServices.threads = services.threads ?? threads;
	if (threads && services.store && ownedSupervisor) {
		controlRuntime = createWorkspaceControls({
			store: services.store,
			threads,
			getConnection: threads.getControlConnection,
			publishControls: controls => ownedSupervisor.publishControls(controls),
			publishThread: thread => ownedSupervisor.publishThread(thread),
			publishProject: project => ownedSupervisor.announceProject(project),
			confirmProvider: async input => {
				const request = 'request' in input ? input.request : null;
				if (request?.action === 'templates') return false;
				const discover = request?.action === 'discover';
				const name =
					'preset' in input ? input.preset : request?.answers.providerName;
				const models = 'model' in input ? input.model : request?.answers.model;
				const scope =
					request?.scope === 'project'
						? 'in this project'
						: request?.scope === 'session'
							? 'only until Nanocoder stops'
							: 'in your user settings for all projects';
				const endpoint = request?.answers.baseUrl || request?.template;
				const check =
					request?.action === 'save' && request.answers.apiKey
						? 'Test the API key with a short request to ' +
							models?.split(',')[0] +
							' before saving. This may count towards usage. '
						: '';
				const detail = discover
					? 'Request available models from ' +
						endpoint +
						' using the supplied credentials.'
					: check +
						'Save ' +
						models +
						' ' +
						scope +
						(endpoint ? ' (' + endpoint + ')' : '') +
						'. Existing conversations keep their current provider.';
				return (
					(
						await dialog.showMessageBox({
							type: 'question',
							message: discover
								? 'Find models for ' + name + '?'
								: 'Add ' + name + ' to Nanocoder?',
							detail,
							buttons: ['Cancel', discover ? 'Find models' : 'Add provider'],
							cancelId: 0,
							defaultId: 0,
						})
					).response === 1
				);
			},
			confirmYolo: snapshot =>
				confirmYolo({
					...snapshot,
					ask: async options => {
						const window = BrowserWindow.getFocusedWindow();
						const {response} = window
							? await dialog.showMessageBox(window, options)
							: await dialog.showMessageBox(options);
						return response;
					},
				}),
		});
		workspaceServices.controls = services.controls ?? controlRuntime.controls;
		const owned = threads;
		workspaceServices.threads = {
			...owned,
			setThreadMode: controlRuntime.setThreadMode,
			// Record HEAD around the turn and which files it edited (GIT-05, GIT-12).
			// None of it runs ahead of the prompt, so a cancel always finds the turn.
			promptThread: async request => {
				const tracker = filesRuntime?.tracker;
				const tracking = tracker?.begin(request.projectId, request.threadId);
				let succeeded = false;
				let preDispatch = false;
				try {
					const result = await owned.promptThread(request);
					succeeded = true;
					return result;
				} catch (error) {
					preDispatch = error instanceof IpcFailure && error.preDispatch;
					throw error;
				} finally {
					void tracking
						?.then(started =>
							started
								? tracker?.end(
										request.projectId,
										request.threadId,
										succeeded,
										preDispatch,
									)
								: undefined,
						)
						.catch(() => undefined);
				}
			},
		};
		if (workspaceServices.projects)
			workspaceServices.projects = {
				...workspaceServices.projects,
				setProjectDefaultMode: controlRuntime.setProjectDefaultMode,
			};
	}
	const commandThreads = workspaceServices.threads;
	if (commandThreads)
		workspaceServices.threads = {
			...commandThreads,
			answerThreadPermission: async request => {
				const accepted = agentCommands.capture(request);
				const result = await commandThreads.answerThreadPermission(request);
				accepted?.();
				return result;
			},
		};
	app.on('web-contents-created', (_event, contents) => watchRenderer(contents));
	for (const window of BrowserWindow.getAllWindows())
		watchRenderer(window.webContents);
	registerWorkspaceHandlers(registerHandler, allowedOrigins, workspaceServices);
	registerComposerHandlers(registerHandler, allowedOrigins, composerState);
	registerHandler(
		CHANNELS.checkpoint,
		checkpointSchema,
		async (request): Promise<CheckpointResult> => {
			const {projectId, threadId} = request;
			const files = filesRuntime?.files;
			const operations = threads?.projectOperations;
			const thread = store?.threads.get(projectId, threadId);
			const sessionId = thread?.nanocoderSessionId;
			if (
				!files ||
				!operations ||
				!sessionId ||
				!snapshotSupervisor ||
				activeProjectId !== projectId ||
				thread.archiveState !== 'active' ||
				thread.runState !== 'ready' ||
				!store?.projects.get(projectId)?.trusted ||
				!snapshotSupervisor.getCapabilityGates(projectId).features.agentChanges
					.enabled
			)
				throw new IpcFailure(
					'UNAVAILABLE',
					'Open a connected, idle thread with checkpoint support.',
				);
			return operations.runProjectOperation<CheckpointResult>(
				projectId,
				'checkpoint',
				async lease => {
					const connection = snapshotSupervisor.getConnection(projectId);
					operations.bindConnection(lease, connection);
					const entries = await operations.runOwnedStep(lease, () =>
						connection.listTimeline(sessionId),
					);
					if (request.action === 'list') return checkpointFiles(entries);
					const path = request.path;
					const result = await operations.runOwnedStep(lease, () =>
						resolveCheckpoint(
							request,
							entries,
							(id, name) => connection.readTimeline(sessionId, id, name),
							() => files.preview({projectId, path}),
						),
					);
					if (request.action === 'preview')
						return {
							kind: 'preview',
							current: result.current,
							before: result.before,
							digest: result.digest,
						};
					const window = appWindow();
					if (!window || activeProjectId !== projectId)
						throw new IpcFailure(
							'DENIED',
							'Select this project to restore files.',
						);
					const confirmation = await dialog.showMessageBox(window, {
						type: 'warning',
						buttons: ['Cancel', 'Restore file'],
						defaultId: 0,
						cancelId: 0,
						message: 'Replace this file with the previewed version?',
						detail:
							path +
							'\n' +
							lease.canonicalRoot +
							'\nAll later edits in this file, including your own, will be overwritten. The conversation stays unchanged.',
					});
					if (confirmation.response !== 1)
						return {kind: 'restore', saved: false};
					operations.assertCurrent(lease);
					if (activeProjectId !== projectId)
						throw new IpcFailure('DENIED', 'The project changed.');
					await operations.runOwnedStep(lease, async () => {
						const latest = await files.preview({projectId, path});
						if (latest.kind !== 'text' || latest.text !== result.current)
							throw new IpcFailure('DENIED', 'File changed. Preview again.');
						operations.assertCurrent(lease);
						return files.save({
							projectId,
							path,
							text: result.before,
							expected: result.expected,
						});
					});
					return {kind: 'restore', saved: true};
				},
				{threadId, signal: rendererAttachment.signal},
			);
		},
		allowedOrigins,
	);
	registerFilesHandlers(registerHandler, allowedOrigins, filesRuntime);
	registerGitActions(
		allowedOrigins,
		filesRuntime,
		id =>
			id === activeProjectId && !threads?.isProjectBusy(id, '')
				? store?.projects.get(id)
				: undefined,
		appWindow,
		projectId => sendFilesEvent({type: 'review-changed', projectId}),
		root => {
			if (store)
				registerProject(store, root, id =>
					ownedSupervisor?.publishProjectsChanged(id),
				);
		},
		(projectId, work) => {
			const operations = threads?.projectOperations;
			if (!operations)
				throw new IpcFailure(
					'UNAVAILABLE',
					'Project operations are unavailable.',
				);
			return operations.runProjectOperation(
				projectId,
				'git-write',
				lease =>
					operations.runOwnedStep(lease, () =>
						work(() => {
							operations.assertCurrent(lease);
							if (activeProjectId !== projectId)
								throw new IpcFailure('DENIED', 'The project changed.');
						}),
					),
				{signal: rendererAttachment.signal},
			);
		},
	);
	registerTerminalHandlers(registerHandler, allowedOrigins, terminal);
	registerBrowserHandlers(registerHandler, allowedOrigins, browser);
	unsubscribeProjectEvents = workspaceServices.supervisor?.subscribe(event => {
		if (event.type === 'supervisor' && event.state.status === 'untrusted') {
			const store = workspaceServices.store;
			const project = store?.projects.get(event.projectId);
			if (project?.trusted) store?.projects.save({...project, trusted: false});
		}
		if (event.type !== 'turn') sendProjectEvent(event);
		if (
			event.type === 'project-removed' ||
			(event.type === 'project' && !event.project.trusted)
		)
			filesRuntime?.closeProject(event.projectId);
		if (event.type === 'project-removed')
			composerState?.clearProject(event.projectId);
		else if (event.type === 'thread-removed')
			composerState?.clearThread(event.projectId, event.threadId);
		else if (
			(event.type === 'supervisor' &&
				event.state.status !== 'ready' &&
				event.state.status !== 'starting') ||
			(event.type === 'project' && !event.project.trusted)
		)
			composerState?.holdProject(event.projectId);
		if (
			(event.type === 'supervisor' &&
				event.state.status !== 'ready' &&
				event.state.status !== 'starting') ||
			event.type === 'project-removed' ||
			(event.type === 'project' && !event.project.trusted)
		)
			controlRuntime?.invalidate(event.projectId);
		else if (event.type === 'thread-removed')
			controlRuntime?.invalidateThread(event.projectId, event.threadId);
	});
	registerHandler(
		CHANNELS.getAppInfo,
		z.strictObject({}),
		(): AppInfo => ({
			name: APP_NAME,
			version: app.getVersion(),
			isPackaged: app.isPackaged,
			...(workspaceServices.store?.recoveredFrom
				? {recoveredDatabase: workspaceServices.store.recoveredFrom}
				: {}),
		}),
		allowedOrigins,
	);
	const voice = new Dictation();
	registerSenderHandler(
		CHANNELS.dictation,
		dictationSchema,
		async ({id, action}, sender) => {
			if (action === 'cancel') {
				voice.cancel(id);
				return null;
			}
			if (action === 'finish') return voice.finish(id);
			if (process.platform !== 'darwin' || Number.parseInt(release(), 10) < 25)
				throw new IpcFailure(
					'UNAVAILABLE',
					'Dictation requires macOS 26 or later.',
				);
			return voice.start(id, async signal => {
				const focused = () => !sender.isDestroyed() && sender.isFocused();
				if (!focused())
					throw new IpcFailure('DENIED', 'Focus the workspace to dictate.');
				const cancel = () => voice.cancel(id);
				sender.once('destroyed', cancel);
				sender.once('render-process-gone', cancel);
				sender.once('did-start-navigation', cancel);
				signal.addEventListener(
					'abort',
					() => {
						sender.off('destroyed', cancel);
						sender.off('render-process-gone', cancel);
						sender.off('did-start-navigation', cancel);
						sender.off('blur', cancel);
					},
					{once: true},
				);
				if (!(await systemPreferences.askForMediaAccess('microphone')))
					throw new IpcFailure(
						'DENIED',
						'Allow microphone access in System Settings under Privacy & Security.',
					);
				if (signal.aborted || !focused())
					throw new IpcFailure('DENIED', 'Focus the workspace and try again.');
				sender.once('blur', cancel);
				const binary = app.isPackaged
					? join(process.resourcesPath, 'dictation')
					: join(app.getAppPath(), '.cache', 'dictation');
				return recordEnglish(binary, signal, text => {
					if (!signal.aborted && focused())
						sender.send(CHANNELS.dictationPartial, {id, text});
				});
			});
		},
		allowedOrigins,
	);
	registerHandler(
		CHANNELS.writeClipboard,
		clipboardWriteSchema,
		request => writeClipboard(request, text => clipboard.writeText(text)),
		allowedOrigins,
	);
	registerSenderHandler(
		CHANNELS.getZoom,
		zoomRequestSchema,
		(_request, sender) => getZoomPercent(sender),
		allowedOrigins,
	);
	registerSenderHandler(
		CHANNELS.resetZoom,
		zoomRequestSchema,
		(_request, sender) => resetZoom(sender),
		allowedOrigins,
	);
	registerHandler(
		CHANNELS.getNanocoderRuntime,
		z.strictObject({}),
		nanocoderRuntime,
		allowedOrigins,
	);
	registerHandler(
		CHANNELS.connectNanocoder,
		z.strictObject({}),
		connect,
		allowedOrigins,
	);
}
