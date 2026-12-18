import {contextBridge, ipcRenderer} from 'electron';
import {
	BROWSER_CHANNELS,
	type BrowserEvent,
	type BrowserRegionFocus,
} from '@/shared/browser';
import {COMPOSER_CHANNELS} from '@/shared/composer';
import type {DesktopApi} from '@/shared/desktop-api';
import {FILES_CHANNELS, type FilesEvent} from '@/shared/files';
import {GIT_ACTION_CHANNEL} from '@/shared/git-actions';
import {CHANNELS} from '@/shared/ipc';
import {projectEventForListener} from '@/shared/project-events';
import {REVIEW_CHANNELS} from '@/shared/review';
import {TERMINAL_CHANNELS, type TerminalEvent} from '@/shared/terminal';

const api: DesktopApi = {
	gitAction: request => ipcRenderer.invoke(GIT_ACTION_CHANNEL, request),
	composer: {
		setDraftPresence: request =>
			ipcRenderer.invoke(COMPOSER_CHANNELS.setDraftPresence, request),
		get: request => ipcRenderer.invoke(COMPOSER_CHANNELS.get, request),
		queueFollowUp: request =>
			ipcRenderer.invoke(COMPOSER_CHANNELS.queueFollowUp, request),
		clearFollowUp: request =>
			ipcRenderer.invoke(COMPOSER_CHANNELS.clearFollowUp, request),
		holdFollowUp: request =>
			ipcRenderer.invoke(COMPOSER_CHANNELS.holdFollowUp, request),
		claimFollowUp: request =>
			ipcRenderer.invoke(COMPOSER_CHANNELS.claimFollowUp, request),
		stashDraft: request =>
			ipcRenderer.invoke(COMPOSER_CHANNELS.stashDraft, request),
		claimStash: request =>
			ipcRenderer.invoke(COMPOSER_CHANNELS.claimStash, request),
		consumeStash: request =>
			ipcRenderer.invoke(COMPOSER_CHANNELS.consumeStash, request),
		setCitations: request =>
			ipcRenderer.invoke(COMPOSER_CHANNELS.setCitations, request),
	},
	files: {
		list: request => ipcRenderer.invoke(FILES_CHANNELS.list, request),
		search: request => ipcRenderer.invoke(FILES_CHANNELS.search, request),
		preview: request => ipcRenderer.invoke(FILES_CHANNELS.preview, request),
		save: request => ipcRenderer.invoke(FILES_CHANNELS.save, request),
		openInEditor: request =>
			ipcRenderer.invoke(FILES_CHANNELS.openInEditor, request),
		reveal: request => ipcRenderer.invoke(FILES_CHANNELS.reveal, request),
		onEvent: listener => {
			const handler = (_event: unknown, event: FilesEvent) => listener(event);
			ipcRenderer.on(FILES_CHANNELS.event, handler);
			return () => ipcRenderer.removeListener(FILES_CHANNELS.event, handler);
		},
	},
	review: {
		status: request => ipcRenderer.invoke(REVIEW_CHANNELS.status, request),
		diff: request => ipcRenderer.invoke(REVIEW_CHANNELS.diff, request),
		agentDiff: request =>
			ipcRenderer.invoke(REVIEW_CHANNELS.agentDiff, request),
	},
	terminal: {
		get: request => ipcRenderer.invoke(TERMINAL_CHANNELS.get, request),
		start: request => ipcRenderer.invoke(TERMINAL_CHANNELS.start, request),
		stop: request => ipcRenderer.invoke(TERMINAL_CHANNELS.stop, request),
		restart: request => ipcRenderer.invoke(TERMINAL_CHANNELS.restart, request),
		resize: request => ipcRenderer.invoke(TERMINAL_CHANNELS.resize, request),
		write: request => ipcRenderer.invoke(TERMINAL_CHANNELS.write, request),
		clear: request => ipcRenderer.invoke(TERMINAL_CHANNELS.clear, request),
		onEvent: listener => {
			const handler = (_event: unknown, event: TerminalEvent) =>
				listener(event);
			ipcRenderer.on(TERMINAL_CHANNELS.event, handler);
			return () => ipcRenderer.removeListener(TERMINAL_CHANNELS.event, handler);
		},
	},
	browser: {
		get: request => ipcRenderer.invoke(BROWSER_CHANNELS.get, request),
		tab: request => ipcRenderer.invoke(BROWSER_CHANNELS.tab, request),
		open: request => ipcRenderer.invoke(BROWSER_CHANNELS.open, request),
		navigate: request => ipcRenderer.invoke(BROWSER_CHANNELS.navigate, request),
		setBounds: request =>
			ipcRenderer.invoke(BROWSER_CHANNELS.setBounds, request),
		still: request => ipcRenderer.invoke(BROWSER_CHANNELS.still, request),
		find: request => ipcRenderer.invoke(BROWSER_CHANNELS.find, request),
		close: request => ipcRenderer.invoke(BROWSER_CHANNELS.close, request),
		profiles: request => ipcRenderer.invoke(BROWSER_CHANNELS.profiles, request),
		setProfile: request =>
			ipcRenderer.invoke(BROWSER_CHANNELS.setProfile, request),
		createProfile: request =>
			ipcRenderer.invoke(BROWSER_CHANNELS.createProfile, request),
		deleteProfile: request =>
			ipcRenderer.invoke(BROWSER_CHANNELS.deleteProfile, request),
		clearData: request =>
			ipcRenderer.invoke(BROWSER_CHANNELS.clearData, request),
		openExternal: request =>
			ipcRenderer.invoke(BROWSER_CHANNELS.openExternal, request),
		setAgentPaused: request =>
			ipcRenderer.invoke(BROWSER_CHANNELS.setAgentPaused, request),
		interruptAgent: request =>
			ipcRenderer.invoke(BROWSER_CHANNELS.interruptAgent, request),
		forgetSite: request =>
			ipcRenderer.invoke(BROWSER_CHANNELS.forgetSite, request),
		onEvent: listener => {
			const handler = (_event: unknown, event: BrowserEvent) => listener(event);
			ipcRenderer.on(BROWSER_CHANNELS.event, handler);
			return () => ipcRenderer.removeListener(BROWSER_CHANNELS.event, handler);
		},
		onRegionFocus: listener => {
			const handler = (_event: unknown, focus: BrowserRegionFocus) =>
				listener(focus);
			ipcRenderer.on(BROWSER_CHANNELS.regionFocus, handler);
			return () =>
				ipcRenderer.removeListener(BROWSER_CHANNELS.regionFocus, handler);
		},
	},
	getSettings: request => ipcRenderer.invoke(CHANNELS.getSettings, request),
	updateSettings: request =>
		ipcRenderer.invoke(CHANNELS.updateSettings, request),
	getUiState: request => ipcRenderer.invoke(CHANNELS.getUiState, request),
	updateUiState: request => ipcRenderer.invoke(CHANNELS.updateUiState, request),
	listProjects: request => ipcRenderer.invoke(CHANNELS.listProjects, request),
	addProject: request => ipcRenderer.invoke(CHANNELS.addProject, request),
	openProject: request => ipcRenderer.invoke(CHANNELS.openProject, request),
	locateProject: request => ipcRenderer.invoke(CHANNELS.locateProject, request),
	removeProject: request => ipcRenderer.invoke(CHANNELS.removeProject, request),
	setProjectDefaultMode: request =>
		ipcRenderer.invoke(CHANNELS.setProjectDefaultMode, request),
	getProjectControls: request =>
		ipcRenderer.invoke(CHANNELS.getProjectControls, request),
	providerSetup: request => ipcRenderer.invoke(CHANNELS.providerSetup, request),
	addProvider: request => ipcRenderer.invoke(CHANNELS.addProvider, request),
	listStartModels: request =>
		ipcRenderer.invoke(CHANNELS.listStartModels, request),
	setProjectConfigOption: request =>
		ipcRenderer.invoke(CHANNELS.setProjectConfigOption, request),
	getSupervisorState: request =>
		ipcRenderer.invoke(CHANNELS.getSupervisorState, request),
	startProject: request => ipcRenderer.invoke(CHANNELS.startProject, request),
	stopProject: request => ipcRenderer.invoke(CHANNELS.stopProject, request),
	restartProject: request =>
		ipcRenderer.invoke(CHANNELS.restartProject, request),
	getCapabilityGates: request =>
		ipcRenderer.invoke(CHANNELS.getCapabilityGates, request),
	getDiagnostics: request =>
		ipcRenderer.invoke(CHANNELS.getDiagnostics, request),
	exportDiagnostics: request =>
		ipcRenderer.invoke(CHANNELS.exportDiagnostics, request),
	listThreads: request => ipcRenderer.invoke(CHANNELS.listThreads, request),
	getRetentionWarnings: request =>
		ipcRenderer.invoke(CHANNELS.getRetentionWarnings, request),
	createThread: request => ipcRenderer.invoke(CHANNELS.createThread, request),
	openThread: request => ipcRenderer.invoke(CHANNELS.openThread, request),
	getThreadSnapshot: request =>
		ipcRenderer.invoke(CHANNELS.getThreadSnapshot, request),
	renameThread: request => ipcRenderer.invoke(CHANNELS.renameThread, request),
	archiveThread: request => ipcRenderer.invoke(CHANNELS.archiveThread, request),
	removeThread: request => ipcRenderer.invoke(CHANNELS.removeThread, request),
	undoThreadChange: request =>
		ipcRenderer.invoke(CHANNELS.undoThreadChange, request),
	deleteThreadHistory: request =>
		ipcRenderer.invoke(CHANNELS.deleteThreadHistory, request),
	promptThread: request => ipcRenderer.invoke(CHANNELS.promptThread, request),
	cancelThread: request => ipcRenderer.invoke(CHANNELS.cancelThread, request),
	setThreadMode: request => ipcRenderer.invoke(CHANNELS.setThreadMode, request),
	answerThreadPermission: request =>
		ipcRenderer.invoke(CHANNELS.answerThreadPermission, request),
	discoverSessions: request =>
		ipcRenderer.invoke(CHANNELS.discoverSessions, request),
	importSession: request => ipcRenderer.invoke(CHANNELS.importSession, request),
	...(process.platform === 'darwin'
		? {
				onDictationPartial: (
					listener: (value: {id: string; text: string}) => void,
				) => {
					const handler = (
						_event: unknown,
						value: {id: string; text: string},
					) => listener(value);
					ipcRenderer.on(CHANNELS.dictationPartial, handler);
					return () =>
						ipcRenderer.removeListener(CHANNELS.dictationPartial, handler);
				},
				dictation: (
					request: Parameters<NonNullable<DesktopApi['dictation']>>[0],
				) => ipcRenderer.invoke(CHANNELS.dictation, request),
			}
		: {}),
	checkpoint: request => ipcRenderer.invoke(CHANNELS.checkpoint, request),
	getAppInfo: () => ipcRenderer.invoke(CHANNELS.getAppInfo, {}),
	writeClipboard: request =>
		ipcRenderer.invoke(CHANNELS.writeClipboard, request),
	getNanocoderRuntime: () =>
		ipcRenderer.invoke(CHANNELS.getNanocoderRuntime, {}),
	getZoom: () => ipcRenderer.invoke(CHANNELS.getZoom, {}),
	resetZoom: () => ipcRenderer.invoke(CHANNELS.resetZoom, {}),
	connectNanocoder: () => ipcRenderer.invoke(CHANNELS.connectNanocoder, {}),
	onProjectEvent: listener => {
		const handler = (_event: unknown, event: unknown) => {
			const parsed = projectEventForListener(event);
			if (parsed) listener(parsed);
		};
		ipcRenderer.on(CHANNELS.projectEvent, handler);
		return () => ipcRenderer.removeListener(CHANNELS.projectEvent, handler);
	},
};

contextBridge.exposeInMainWorld('desktop', api);
