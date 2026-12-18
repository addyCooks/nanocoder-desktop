import {
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import {AppShell} from '@/renderer/app-shell';
import {ApprovalRequests} from '@/renderer/approval-requests';
import {ArchivedThreads} from '@/renderer/archives-dialog';
import logoUrl from '@/renderer/assets/nano-collective-avatar.png';
import {
	type AttachmentStore,
	addAttachment,
	attachmentKey,
	chips,
	citationAttachments,
	citationsAfterSend,
	citeRefusal,
	clearAttachments,
	forgetProjectAttachments,
	labelFor,
	MAX_ATTACHMENTS,
	type PendingAttachment,
	promptAttachments,
	removeAttachment,
	replaceImage,
} from '@/renderer/attachments';
import {BackgroundProjects} from '@/renderer/background-projects';
import {ConnectedBrowserPanel} from '@/renderer/browser-panel';
import {CompareRuns, useComparison} from '@/renderer/compare-runs';
import {ConnectedComposer} from '@/renderer/composer';
import {ConnectedConversationStream} from '@/renderer/conversation-stream';
import {copyContent} from '@/renderer/copy-content';
import {
	createDraftActionGuard,
	routeStashShortcut,
	startDraftAction,
	stashOverLimitMessage,
} from '@/renderer/draft-stash';
import {canTriggerFilePicker} from '@/renderer/file-picker-controller';
import {FindBar} from '@/renderer/find-bar';
import {
	closeFind,
	detectFindFocusContext,
	initialFindState,
	openFind,
	reconcileFindMatches,
	routeFindShortcut,
	setFindQuery,
	stepFind,
	transcriptScopeLabel,
} from '@/renderer/find-model';
import {Icon} from '@/renderer/icons';
import {ImageMarkup, type ImageSource} from '@/renderer/image-markup';
import {inspectorPersistence} from '@/renderer/inspector-persistence';

import {
	focusReturn,
	notifyImported,
	type OverlayRequest,
	type WorkspaceDialog,
} from '@/renderer/overlay-model';
import {
	type OverlayHandle,
	OverlayProvider,
	PaletteButton,
} from '@/renderer/overlays';
import {backgroundItems} from '@/renderer/project-activity';
import {controlsForThread} from '@/renderer/project-controls';
import {projectPalette} from '@/renderer/project-palette';
import {extractPromptHistory} from '@/renderer/prompt-history';
import {ProjectSwitch} from '@/renderer/recent-projects';
import {
	FAILED_STATUSES,
	RecoveryTools,
	TurnFailureNotice,
} from '@/renderer/recovery-tools';
import {
	retentionAnnouncement,
	retentionHint,
} from '@/renderer/retention-notice';
import {stepRetryFocus} from '@/renderer/retry-focus';
import {defaultSide, visibleEntries} from '@/renderer/review-controller';
import {type ReviewPanelHandle} from '@/renderer/review-panel';
import {SessionImportList} from '@/renderer/session-import-list';
import {shouldOpenBrowserDefault} from '@/renderer/settings-controller';
import {SidebarFooter} from '@/renderer/sidebar-footer';
import {SidebarRecents} from '@/renderer/sidebar-recents';
import {
	acpBadge,
	observeSupervisor,
	type SupervisorIndex,
} from '@/renderer/supervisor-state';
import {TaskCentre} from '@/renderer/task-centre';
import {TaskContext} from '@/renderer/task-context';
import {LiveTerminalPanel} from '@/renderer/terminal-panel';
import {threadComposerState} from '@/renderer/thread-composer-state';
import {ThreadDetails} from '@/renderer/thread-details';
import {type ThreadDialogData, ThreadDialogs} from '@/renderer/thread-dialogs';
import {
	importPalette,
	threadPalette,
	threadSearchPalette,
} from '@/renderer/thread-palette';
import {ThreadRail} from '@/renderer/thread-rail';
import {untouchedThread} from '@/renderer/thread-rail-model';
import {ThreadRecoveryNotice} from '@/renderer/thread-recovery-notice';
import type {Transcript, TranscriptItem} from '@/renderer/transcript';
import {
	findTranscriptMatches,
	type TranscriptFindTarget,
} from '@/renderer/transcript-find';
import {TrustFeedback} from '@/renderer/trust-feedback';
import {TurnRail} from '@/renderer/turn-rail';
import {Button, Card, StatusBadge} from '@/renderer/ui';
import {useBrowser} from '@/renderer/use-browser';
import {useDiagnosticReview} from '@/renderer/use-diagnostic-review';
import {useFiles, useFilesPreviewOpen} from '@/renderer/use-files';
import {useFollowUp} from '@/renderer/use-follow-up';
import {useLocalTasks} from '@/renderer/use-local-tasks';
import {useModalOpen} from '@/renderer/use-modal-open';
import {
	useBackgroundAnnouncements,
	useProjectActivity,
} from '@/renderer/use-project-activity';
import {useProjectControls} from '@/renderer/use-project-controls';
import {useProjects} from '@/renderer/use-projects';
import {useRegionFocus} from '@/renderer/use-region-focus';
import {useRetentionWarnings} from '@/renderer/use-retention-warnings';
import {useReview, useReviewTextDiff} from '@/renderer/use-review';
import {useSessionImports} from '@/renderer/use-session-imports';
import {useOncePerOpen, useSettings} from '@/renderer/use-settings';
import {useStartModels} from '@/renderer/use-start-models';
import {useTerminal} from '@/renderer/use-terminal';
import {useEffectiveTheme} from '@/renderer/use-theme';
import {useThreadBranches} from '@/renderer/use-thread-branches';
import {useThreads, useTranscriptView} from '@/renderer/use-threads';
import {WelcomePage} from '@/renderer/welcome-page';
import {Workbench} from '@/renderer/workbench';
import {
	closeTab,
	isBrowserTab,
	isTool,
	nextBrowserTab,
	openTab,
	type TabState,
	type WorkbenchTab,
} from '@/renderer/workbench-tabs';
import {
	WorkspaceDialogs,
	type WorkspaceDialogsProps,
} from '@/renderer/workspace-dialogs';
import {type Citation, MAX_STASH_LENGTH} from '@/shared/composer';
import {CONFIG_UNCERTAINTY_REASON} from '@/shared/control-reasons';
import type {
	AppInfo,
	CapabilityGates,
	ConnectedAgent,
	ConnectResult,
	IpcResult,
	NanocoderRuntime,
	ProjectFileLocation,
	ThreadInfo,
} from '@/shared/ipc';
import {MAX_PROMPT_IMAGES} from '@/shared/ipc';
import {ariaKeyboardChord, formatKeyboardChord} from '@/shared/keyboard';
import {reviewedPageTitle} from '@/shared/page-title';
import {REPLAY_FAILURE_REASON, REPLAY_REASON} from '@/shared/thread-replay';

// A dialog only needs the current element; the opener is kept across replacements.
function focusedElement(): HTMLElement | null {
	const active = document.activeElement;
	return active instanceof HTMLElement && active !== document.body
		? active
		: null;
}

// What the app reads from the transcript. It follows only these, so a streamed
// reply re-renders the stream and the other transcript readers, not the app.
const summarizeTranscript = ({
	items,
	permissions,
	commands,
	context,
}: Transcript) => ({
	permissions,
	commands,
	context,
	empty: items.length === 0,
	failed: items.some(item => item.kind === 'failure'),
	userMessages: items.filter(item => item.kind === 'user'),
	promptHistory: extractPromptHistory(items),
});
const itemsOf = ({items}: Transcript) => items;
const noItems = (): TranscriptItem[] => [];

export function App() {
	const [info, setInfo] = useState<AppInfo | null>(null);
	const [runtime, setRuntime] = useState<IpcResult<NanocoderRuntime> | null>(
		null,
	);
	const [connecting, setConnecting] = useState(false);
	const [opened, setOpened] = useState<IpcResult<ConnectResult> | null>(null);
	const fileOpenToken = useRef(0);
	const projectControls = useProjects(() => {
		setOpened(null);
		++fileOpenToken.current;
	});
	const [agents, setAgents] = useState<Record<string, ConnectedAgent>>({});
	const [gates, setGates] = useState<Record<string, CapabilityGates>>({});
	const [supervisors, setSupervisors] = useState<SupervisorIndex>({});
	const supervisorIndex = useRef<SupervisorIndex>({});
	const [attemptedProjectId, setAttemptedProjectId] = useState<string | null>(
		null,
	);
	const selectedProject = useRef<string | null>(null);
	const projectId = attemptedProjectId ?? projectControls.activeProjectId;
	const activeProjectRef = useRef<string | null>(projectId);
	activeProjectRef.current = projectId;
	const workspaceSettings = useSettings();
	const mac = navigator.platform.startsWith('Mac');
	const {keyboardBindings} = workspaceSettings.settings;
	const {effectiveTheme, applyChoice} = useEffectiveTheme(
		workspaceSettings.settings.theme,
		workspaceSettings.loaded,
	);
	const terminal = useTerminal(projectId);
	const branches = useThreadBranches(projectId);

	const selected = supervisors[projectId ?? ''];
	const processState = selected?.state ?? null;
	const controls = useThreads(projectId, processState?.status === 'ready');
	const undoThreadAction = controls.undo;
	const {workspace, conversation} = controls;
	const sessionImports = useSessionImports(
		projectId,
		processState?.status === 'ready' &&
			processState.gates?.features.list.enabled === true,
		workspace.threads,
	);
	const [importFor, setImportFor] = useState<string | null>(null);
	const importOpen =
		sessionImports.ready && importFor !== null && importFor === projectId;
	const [archiveFor, setArchiveFor] = useState<string | null>(null);
	const archivesOpen = projectId !== null && archiveFor === projectId;
	const readingChat = !importOpen && !archivesOpen;
	const archiveOpener = useRef<HTMLElement | null>(null);
	const [collapsedProject, setCollapsedProject] = useState<string | null>(null);
	const paletteTrigger = useRef<HTMLButtonElement>(null);
	const importOpener = useRef<HTMLElement | null>(null);
	const [importFocus, setImportFocus] = useState(0);
	const thread =
		workspace.threads.find(row => row.id === workspace.activeThreadId) ?? null;
	const {turn, cancellation} = conversation;
	const transcript = useTranscriptView(controls, summarizeTranscript);
	const followContent = useMemo(
		() => ({
			subscribe: controls.subscribeTranscript,
			getSnapshot: () => controls.getTranscript().items,
		}),
		[controls.subscribeTranscript, controls.getTranscript],
	);
	const agent = agents[projectId ?? ''];
	const outcome =
		opened?.ok && opened.value.status !== 'cancelled'
			? opened.value
			: agent
				? {status: 'connected' as const, agent}
				: null;
	const accepting =
		processState?.status === 'ready' &&
		processState.agent?.root === agent?.root &&
		!connecting &&
		!projectControls.pending;
	const rootBusy =
		workspace.promptingThreadId !== null ||
		workspace.cancellingThreadIds.length > 0 ||
		(processState?.activeThreadId ?? null) !== null;
	const sending =
		thread !== null &&
		(workspace.promptingThreadId === thread.id ||
			(thread.nanocoderSessionId !== null &&
				thread.nanocoderSessionId === processState?.activeThreadId));
	const stopping =
		thread !== null && workspace.cancellingThreadIds.includes(thread.id);
	const activeReplay = workspace.replay?.[thread?.id ?? ''];
	const replayReason =
		activeReplay === 'failed'
			? (thread?.viewOnlyReason ?? REPLAY_FAILURE_REASON)
			: Object.values(workspace.replay ?? {}).includes('replaying')
				? processState?.status === 'failed'
					? REPLAY_FAILURE_REASON
					: REPLAY_REASON
				: null;
	const loadingConversation =
		readingChat &&
		(workspace.opening === true ||
			(activeReplay === 'replaying' && replayReason === REPLAY_REASON));
	const composerState = threadComposerState({
		thread,
		accepting,
		replay: activeReplay,
		pending: workspace.loading || workspace.pending,
	});
	const renderComposer = readingChat && composerState.visible;
	const approvalThread =
		readingChat && transcript.permissions.length > 0 ? thread?.id : undefined;
	const [expandedDraftThread, setExpandedDraftThread] = useState<string>();
	if (expandedDraftThread && expandedDraftThread !== approvalThread)
		setExpandedDraftThread(undefined);
	const showSavedDraft =
		!!approvalThread && expandedDraftThread === approvalThread;
	const editable = composerState.editable;
	const centredComposer =
		!loadingConversation &&
		composerState.visible &&
		activeReplay === undefined &&
		transcript.empty &&
		!sending;
	const rootControlReason =
		replayReason ??
		(rootBusy
			? 'model + mode locked until the project turn stops'
			: !accepting
				? 'Nanocoder is not ready'
				: workspace.loading || workspace.pending
					? 'another thread request is pending'
					: null);
	const modelControls = useProjectControls(
		projectId,
		rootControlReason,
		processState?.status === 'ready',
		workspace.activeThreadId ?? undefined,
	);
	const startModels = useStartModels(
		projectId,
		workspace.activeThreadId,
		processState?.status === 'ready' &&
			processState.gates?.features.startModels.enabled === true &&
			thread?.nanocoderSessionId === null,
	);
	const currentProject = projectControls.projects.find(
		project => project.id === projectId,
	);
	const configUncertain =
		modelControls.controls?.modelGate.reason === CONFIG_UNCERTAINTY_REASON;
	const [tabs, setTabs] = useState<TabState>({tabs: [], active: null});
	const inspector = tabs.active;
	const currentTabs = useRef(tabs);
	currentTabs.current = tabs;
	const setInspector = useCallback((tab: WorkbenchTab | null) => {
		const state = currentTabs.current;
		if (tab && state.active !== tab && openTab(state, tab) === state) {
			overlays.current?.notify('Close a tab to open another.');
			return false;
		}
		setTabs(state => openTab(state, tab));
		return true;
	}, []);
	const previousProject = useRef(projectId);
	const inspectorSaved = useRef<ReturnType<
		typeof inspectorPersistence<WorkbenchTab>
	> | null>(null);
	const inspectorSeen = useRef<WorkbenchTab | null>(null);
	const workbenchTrigger = useRef<HTMLButtonElement>(null);
	const lastWorkbenchTab = useRef<WorkbenchTab>('new');
	if (previousProject.current !== projectId) {
		previousProject.current = projectId;
		const active = inspector && isTool(inspector) ? inspector : null;
		lastWorkbenchTab.current = active ?? 'new';
		setTabs({tabs: active ? [active] : [], active});
	}
	const browserTabOpen = isBrowserTab(inspector) && projectId !== null;
	const filesTabOpen =
		(inspector === 'files' || inspector === 'review') &&
		projectId !== null &&
		!projectControls.pending &&
		currentProject?.trusted === true;
	const terminalOpen = inspector === 'terminal' && projectId !== null;
	const keepTerminal =
		terminal.snapshot?.status === 'running' && currentProject?.trusted === true;
	const extraOpen =
		inspector !== null &&
		!isTool(inspector) &&
		!!projectId &&
		(inspector === 'new' || !!currentProject?.trusted);
	const inspectorOpen =
		browserTabOpen || filesTabOpen || terminalOpen || extraOpen;
	const files = useFiles(
		projectId,
		filesTabOpen ||
			(!!currentProject?.trusted &&
				tabs.tabs.includes('files') &&
				inspectorOpen),
	);
	const filesPreviewOpen = useFilesPreviewOpen(files.controller);
	const reviewPanel = useReview(
		projectId,
		filesTabOpen,
		inspector === 'review',
	);
	const editorOpen =
		reviewPanel.expanded ||
		(filesTabOpen && inspector === 'files' && filesPreviewOpen);
	const closeEditor = () =>
		reviewPanel.expanded ? reviewPanel.collapse() : files.closePreview();
	const [takeover, setTakeover] = useState(false);
	const [panelFullRequested, setPanelFull] = useState(false);
	const panelFull = panelFullRequested && inspectorOpen;
	const chatCovered = (takeover || editorOpen || panelFull) && inspectorOpen;

	const revealChat = () => {
		if (editorOpen) closeEditor();
		else if (panelFull) setPanelFull(false);
		else if (chatCovered) setInspector(null);
	};
	const browser = useBrowser(projectId, {
		settings: workspaceSettings.settings,
		updateSettings: workspaceSettings.update,
	});
	useLayoutEffect(() => {
		if (
			isBrowserTab(inspector) &&
			browser.controller?.getState().projectId === projectId
		)
			browser.controller.selectTab(inspector);
	}, [inspector, browser.controller, projectId]);
	const modalOpen = useModalOpen();
	const onRegionFocus = useRegionFocus({projectId, modalOpen});
	const [attachments, setAttachments] = useState<AttachmentStore>({});
	const attachKey =
		projectId && thread ? attachmentKey(projectId, thread.id) : null;
	const attached: PendingAttachment[] = attachKey
		? (attachments[attachKey] ?? [])
		: [];
	const editReason = !currentProject?.trusted
		? 'open a trusted project first'
		: !thread
			? 'open or create a thread first'
			: thread.archiveState === 'archived'
				? 'this thread is archived'
				: thread.runState === 'view-only'
					? 'this thread is view-only'
					: null;
	const attachReason =
		editReason ??
		(attached.length >= MAX_ATTACHMENTS
			? 'remove an attachment before adding another (20 maximum)'
			: null);
	const [picture, setPicture] = useState<{
		key: string;
		source: ImageSource;
	} | null>(null);
	useEffect(() => {
		if (picture && picture.key !== attachKey) setPicture(null);
	}, [attachKey, picture]);
	const reviewPicture = (source: File | string) => {
		if (!attachKey || attachReason) return;
		if (
			attached.filter(item => item.kind === 'image').length >= MAX_PROMPT_IMAGES
		) {
			overlays.current?.notify(
				'Attach up to four images per message.',
				attachKey,
			);
			return;
		}
		setPicture({key: attachKey, source});
	};
	const failed =
		thread?.runState === 'failed' ||
		(turn !== null && !turn.ok && thread?.runState !== 'ready');
	const processBadge = acpBadge(supervisors, selected?.root ?? '');
	const turnStatus = transcript.permissions.length
		? 'approval'
		: sending
			? 'running'
			: failed || (opened && !opened.ok)
				? 'failed'
				: thread?.runState === 'interrupted'
					? 'interrupted'
					: thread?.runState === 'view-only'
						? 'view-only'
						: null;
	const composerInput = useRef<HTMLTextAreaElement>(null);
	// Send, queue, stash and restore all take the same per-thread draft guard, one at a time.
	const [draftGuard] = useState(createDraftActionGuard);
	const [pageAttachmentFocus, setPageAttachmentFocus] = useState(0);
	useLayoutEffect(() => {
		if (pageAttachmentFocus > 0) composerInput.current?.focus();
	}, [pageAttachmentFocus]);
	const retryFocus = useRef(false);
	const retryScope = useRef<string | null>(null);
	const retrying = useRef(false);
	const [overlayOpen, setOverlayOpen] = useState(false);
	const paletteFocus = useRef<object | null>(null);
	// Keep the settled target in the render that observes the new selection.
	const [settledPaletteFocus, setSettledPaletteFocus] = useState<{
		request: object;
		projectId: string | null;
		threadId: string;
	} | null>(null);
	const overlays = useRef<OverlayHandle>(null);
	// A find belongs to the thread it started in, and its query is kept for the next one.
	const threadScope = `${projectId ?? ''}\n${thread?.id ?? ''}`;
	// The stash menu and its error belong to the thread they were opened in.
	const [stashMenu, setStashMenu] = useState<{
		scope: string;
		open: boolean;
		error: string | null;
	}>({scope: threadScope, open: false, error: null});
	const stashMenuOpen = stashMenu.scope === threadScope && stashMenu.open;
	const stashError = stashMenu.scope === threadScope ? stashMenu.error : null;
	const latestScope = useRef(threadScope);
	latestScope.current = threadScope;
	const [findScope, setFindScope] = useState(threadScope);
	const [transcriptFind, setTranscriptFind] = useState(() =>
		initialFindState<TranscriptFindTarget>(),
	);
	const [findReveal, setFindReveal] = useState(0);
	const [findFocus, setFindFocus] = useState(0);
	const findInput = useRef<HTMLInputElement>(null);
	const findOpener = useRef<HTMLElement | null>(null);
	const paletteFind = useRef<'conversation' | 'diff' | null>(null);
	const reviewPanelRef = useRef<ReviewPanelHandle>(null);
	if (findScope !== threadScope) {
		setFindScope(threadScope);
		setTranscriptFind(current => closeFind(current));
	}
	const findShown = transcriptFind.open && thread !== null && readingChat;
	const findItems = useTranscriptView(controls, findShown ? itemsOf : noItems);
	const transcriptMatches = useMemo(
		() =>
			findShown ? findTranscriptMatches(findItems, transcriptFind.query) : [],
		[findShown, findItems, transcriptFind.query],
	);
	const liveFind = useMemo(
		() => reconcileFindMatches(transcriptFind, transcriptMatches),
		[transcriptFind, transcriptMatches],
	);
	const activeFindMatch =
		liveFind.activeIndex >= 0
			? liveFind.matches[liveFind.activeIndex]
			: undefined;
	const reviewTextDiff = useReviewTextDiff(reviewPanel.controller);
	const reviewDiffOpen =
		inspectorOpen && inspector === 'review' && reviewTextDiff;
	useLayoutEffect(() => {
		if (!findFocus) return;
		findInput.current?.focus();
		findInput.current?.select();
	}, [findFocus]);
	const openTranscriptFind = (opener: HTMLElement | null) => {
		if (!thread || !readingChat) return;
		// Return to the conversation when the workbench occupies the canvas.
		revealChat();
		if (!transcriptFind.open) findOpener.current = opener;
		setTranscriptFind(openFind(liveFind));
		setFindReveal(revision => revision + 1);
		setFindFocus(count => count + 1);
	};
	const closeTranscriptFind = () => {
		setTranscriptFind(closeFind(liveFind));
		focusReturn(
			findOpener.current,
			document.querySelector<HTMLElement>('.shell-stream-scroll') ??
				document.body,
		)();
		findOpener.current = null;
	};
	const stepTranscriptFind = (delta: 1 | -1) => {
		setTranscriptFind(stepFind(liveFind, delta));
		setFindReveal(revision => revision + 1);
	};
	const changeTranscriptQuery = (query: string) => {
		setTranscriptFind(setFindQuery(liveFind, query));
		setFindReveal(revision => revision + 1);
	};
	// A palette action runs while its dialog is open, so its find waits until the dialog closes.
	useEffect(() => {
		const target = paletteFind.current;
		if (!target || overlayOpen || document.querySelector('dialog:modal'))
			return;
		paletteFind.current = null;
		if (target === 'diff') reviewPanelRef.current?.openFind(null);
		else openTranscriptFind(null);
	});
	const onFind = (event: KeyboardEvent, dialogOpen: boolean) => {
		const route = routeFindShortcut({
			modalOpen: modalOpen || dialogOpen,
			...detectFindFocusContext(event.target),
			hasDiff:
				inspector === 'review' &&
				(reviewPanelRef.current?.hasOpenDiff() ?? false),
			hasTranscript: !!thread && readingChat,
		});
		if (route === 'browser')
			return (
				inspectorOpen &&
				isBrowserTab(inspector) &&
				(browser.controller?.openFind(projectId) ?? false)
			);
		if (route === 'diff') reviewPanelRef.current?.openFind(focusedElement());
		if (route === 'transcript') openTranscriptFind(focusedElement());
		return route !== 'ignore';
	};
	const searchInput = useRef<HTMLInputElement>(null);
	const [searchReturn, setSearchReturn] = useState<{
		panel: WorkbenchTab | null;
		opener: HTMLElement | null;
	} | null>(null);
	const openFileSearch = () => {
		if (document.activeElement !== searchInput.current)
			setSearchReturn({panel: inspector, opener: focusedElement()});
		setInspector('files');
		requestAnimationFrame(() => searchInput.current?.focus());
	};
	const leaveFileSearch = () => {
		const origin = searchReturn;
		setSearchReturn(null);
		if (!origin) {
			document.getElementById('workbench-tab-files')?.focus();
			return;
		}
		setInspector(origin.panel);
		requestAnimationFrame(() =>
			focusReturn(origin.opener, workbenchTrigger.current ?? document.body)(),
		);
	};
	const onQuickOpen = (event: KeyboardEvent, dialogOpen: boolean) => {
		const allowed = canTriggerFilePicker({
			modalOpen: modalOpen || dialogOpen,
			inTerminal: detectFindFocusContext(event.target).inTerminal,
			hasTrustedProject: Boolean(projectId && currentProject?.trusted),
		});
		if (!allowed) return false;
		openFileSearch();
		return true;
	};
	useEffect(() => {
		void projectId;
		++fileOpenToken.current;
		setSearchReturn(null);
	}, [projectId]);
	// What is happening in other projects, kept apart from the one in view (CHAT-22).
	const activity = useProjectActivity(id => {
		if (id !== selectedProject.current) projectControls.onOpen(id);
	});
	const turnMarks = useRef(new Set<string>());
	const comparison = useComparison();
	const localTasks = useLocalTasks(projectControls.projects, activity);
	const background = useMemo(
		() => backgroundItems(activity, projectControls.projects, projectId),
		[activity, projectControls.projects, projectId],
	);
	useBackgroundAnnouncements(background, message =>
		overlays.current?.notify(message),
	);
	const retention = useRetentionWarnings(
		`${projectId ?? ''}:${workspace.activeThreadId ?? ''}`,
	);
	const retentionView = useMemo(
		() =>
			retention && retention.threads.length > 0
				? {
						hint: retentionHint(retention),
						byThread: new Map(
							retention.threads.map(item => [item.threadId, item]),
						),
					}
				: undefined,
		[retention],
	);
	const announcedRetention = useRef('');
	useEffect(() => {
		const next = retentionAnnouncement(retention, announcedRetention.current);
		announcedRetention.current = next.key;
		if (next.message) overlays.current?.notify(next.message);
	}, [retention]);
	const review = useDiagnosticReview(projectId, {
		capture: id => window.desktop.getDiagnostics({projectId: id}),
		exportSnapshot: request => window.desktop.exportDiagnostics(request),
	});
	// The shared overlay keeps the first opener as the return target across replacements.
	const openDialog = (kind: WorkspaceDialog, opener = focusedElement()) =>
		overlays.current?.open(kind, opener);
	const captureDiagnostics = () => {
		const opener = focusedElement();
		void review.capture().then(captured => {
			if (captured) openDialog('diagnostics', opener);
		});
	};
	useEffect(() => {
		if (!review.snapshot) overlays.current?.closeIf('diagnostics');
	}, [review.snapshot]);

	const openOverlay = (request: OverlayRequest, opener?: HTMLElement | null) =>
		overlays.current?.open(request, opener);

	useEffect(() => {
		if (
			!sending &&
			cancellation?.ok &&
			(document.activeElement === document.body ||
				document.activeElement?.matches('.subagent-run-card'))
		)
			composerInput.current?.focus();
	}, [sending, cancellation]);

	const scopeKey = `${projectId ?? ''}\n${workspace.activeThreadId ?? ''}`;
	useEffect(() => {
		const focus = settledPaletteFocus;
		if (!focus || paletteFocus.current !== focus.request) return;
		if (focus.projectId !== projectId) {
			paletteFocus.current = null;
			return;
		}
		if (overlayOpen || document.querySelector('dialog:modal')) return;
		if (
			focus.threadId !== workspace.activeThreadId ||
			transcript.permissions.length
		) {
			paletteFocus.current = null;
			return;
		}
		if (workspace.pending || workspace.loading) return;
		const target = editable
			? composerInput.current
			: document.querySelector<HTMLElement>('.shell-stream-scroll');
		if (
			!target ||
			!target.getClientRects().length ||
			(target instanceof HTMLTextAreaElement && target.disabled)
		)
			return;
		target.focus();
		if (document.activeElement === target) paletteFocus.current = null;
	});
	useEffect(() => {
		const cancel = () => {
			paletteFocus.current = null;
		};
		document.addEventListener('pointerdown', cancel, true);
		document.addEventListener('keydown', cancel, true);
		return () => {
			document.removeEventListener('pointerdown', cancel, true);
			document.removeEventListener('keydown', cancel, true);
		};
	}, []);
	useEffect(() => {
		if (!retryFocus.current) return;
		const composer = composerInput.current;
		const active = document.activeElement;
		const step = stepRetryFocus({
			intent: retryFocus.current,
			retrying: retrying.current,
			sameScope: retryScope.current === scopeKey,
			dialogOpen: document.querySelector('dialog[open]') !== null,
			composer: !composer
				? 'missing'
				: composer.disabled
					? 'disabled'
					: 'enabled',
			active:
				active === null || active === document.body
					? 'body'
					: active === composer
						? 'composer'
						: 'other',
		});
		retryFocus.current = step.intent;
		if (step.focus) composer?.focus();
	});

	useEffect(() => {
		const endRetryFocus = () => {
			retryFocus.current = false;
		};
		document.addEventListener('pointerdown', endRetryFocus, true);
		return () =>
			document.removeEventListener('pointerdown', endRetryFocus, true);
	}, []);

	// Removal drops the row before its Undo offer arrives. Keep its display name
	// in this window only. The other changes publish the updated row first.
	const removalTarget = useRef<Pick<
		ThreadInfo,
		'id' | 'projectId' | 'title'
	> | null>(null);
	useEffect(() => {
		let updated: Pick<ThreadInfo, 'id' | 'title'> | null = null;
		return window.desktop.onProjectEvent(event => {
			if (
				event.projectId !== projectId ||
				activeProjectRef.current !== projectId
			)
				return;
			if (event.type === 'thread') {
				updated = {id: event.thread.id, title: event.thread.title};
				return;
			}
			if (event.type !== 'thread-undo') return;
			const target = event.kind === 'remove' ? removalTarget.current : updated;
			const name = target?.id === event.threadId ? target.title : null;
			if (event.kind === 'remove') removalTarget.current = null;
			const message = {
				archive: 'thread archived',
				unarchive: 'thread unarchived',
				remove: 'thread removed from desktop',
				rename: 'thread renamed',
			}[event.kind];
			overlays.current?.notifyUndo({
				message: name ? `${message} · ${name}` : message,
				expiresAt: event.expiresAt,
				threadId: event.threadId,
				undo: () => undoThreadAction(event),
			});
		});
	}, [projectId, undoThreadAction]);

	useEffect(() => {
		return window.desktop.onProjectEvent(event => {
			// Attachment cleanup runs regardless of supervisor state or active project,
			// so a background deletion after switching projects never leaks attachments.
			if (event.type === 'thread-removed') {
				setAttachments(current =>
					clearAttachments(
						current,
						attachmentKey(event.projectId, event.threadId),
					),
				);
			} else if (event.type === 'project-removed') {
				setAttachments(current =>
					forgetProjectAttachments(current, event.projectId),
				);
			}
			const previous = supervisorIndex.current;
			const next = observeSupervisor(previous, event);
			if (next === previous) return;
			// Invalidate any in-flight file open synchronously after event acceptance, before React renders.
			if (event.type === 'project') {
				if (activeProjectRef.current !== event.projectId) {
					activeProjectRef.current = event.projectId;
					++fileOpenToken.current;
				}
			} else if (event.type === 'project-removed') {
				if (
					selectedProject.current === event.projectId ||
					activeProjectRef.current === event.projectId
				) {
					activeProjectRef.current = null;
					++fileOpenToken.current;
				}
			}
			supervisorIndex.current = next;
			setSupervisors(next);
			if (event.type === 'project') {
				selectedProject.current = event.projectId;
				setAttemptedProjectId(event.projectId);
			} else if (event.type === 'project-removed') {
				if (selectedProject.current === event.projectId) {
					selectedProject.current = null;
					setAttemptedProjectId(null);
					setOpened(null);
				}
				void projectControls.refresh();
			} else if (event.type === 'supervisor') {
				const {agent, gates} = event.state;
				if (agent)
					setAgents(current => ({...current, [event.projectId]: agent}));
				if (gates)
					setGates(current => ({...current, [event.projectId]: gates}));
				if (
					event.state.status === 'ready' &&
					previous[event.projectId]?.state?.status === 'starting'
				)
					void controls.reload(event.projectId);
			}
		});
	}, [controls.reload, projectControls.refresh]);

	const checkRuntime = useCallback(() => {
		void window.desktop.getNanocoderRuntime().then(setRuntime);
	}, []);
	useEffect(() => {
		void window.desktop.getAppInfo().then(result => {
			if (result.ok) setInfo(result.value);
		});
		checkRuntime();
	}, [checkRuntime]);
	const connect = async () => {
		setConnecting(true);
		setOpened(null);
		try {
			const result = await window.desktop.connectNanocoder();
			if (!result.ok || result.value.status !== 'cancelled') setOpened(result);
		} finally {
			setConnecting(false);
			void projectControls.refresh();
		}
	};
	const send = () => {
		if (draftGuard.isBusy(threadScope)) return;
		if (
			accepting &&
			editable &&
			!replayReason &&
			!rootBusy &&
			!modelControls.pending &&
			!configUncertain &&
			controls.getDraft().trim()
		) {
			if (startModels.loading) return;
			const key = attachKey;
			const cited = liveCitations();
			const target = citationTarget;
			const items = [
				...promptAttachments(attached),
				...citationAttachments(cited),
			];
			void controls
				.send(
					items.length ? items : undefined,
					undefined,
					undefined,
					startModels.controls && workspace.activeThreadId
						? startModels.startFor(workspace.activeThreadId)
						: undefined,
				)
				.then(result => {
					if (result?.ok && workspace.activeThreadId)
						startModels.forget(workspace.activeThreadId);
					// Attached context goes with one message only, then it is forgotten.
					if (result?.ok && key)
						setAttachments(current => clearAttachments(current, key));
					if (result?.ok && target && cited.length) {
						for (const {id} of cited) delete citationComments.current[id];
						const held = heldCitations.current;
						void followUp.setCitations(
							target,
							held.threadId === target.threadId
								? citationsAfterSend(held.read(), cited)
								: [],
						);
					}
				});
		}
	};
	const attach = (item: PendingAttachment) => {
		if (!attachKey || attachReason) return;
		setAttachments(current => addAttachment(current, attachKey, item));
		overlays.current?.notify(
			`attached ${labelFor(item)} to your next message`,
			attachKey,
		);
	};
	const copy = useCallback((text: string) => {
		void copyContent(
			text,
			async value => {
				const result = await window.desktop.writeClipboard({text: value});
				if (!result.ok) throw new Error('clipboard unavailable');
			},
			message => overlays.current?.notify(message),
		);
	}, []);
	const terminalDisabledReason =
		!currentProject?.trusted || currentProject.availability !== 'available'
			? 'trust and open the project before starting its terminal'
			: null;
	const browserOpen = useOncePerOpen({
		open: browserTabOpen,
		ready: workspaceSettings.loaded && browser.ready,
		run: () => {
			const targetUrl = workspaceSettings.settings.browserDefaultUrl;
			const state = browser.controller?.getState();
			if (
				targetUrl &&
				state?.projectId === projectId &&
				shouldOpenBrowserDefault({
					browserTabOpen,
					projectId,
					defaultUrl: targetUrl,
					snapshot: state.snapshot,
					pending: state.pending,
					loading: state.loading,
				})
			)
				void browser.open(targetUrl);
		},
	});

	const onBrowserSetProfile = (profile: string) => {
		browserOpen.consume();
		browser.setProfile(profile);
	};
	const onBrowserDeleteProfile = (id: string) => {
		browserOpen.consume();
		return browser.deleteProfile(id);
	};
	const onBrowserClearData = (profile: string) => {
		browserOpen.consume();
		return browser.clearData(profile);
	};
	const showPanel = useCallback(
		(tab: WorkbenchTab) => {
			setSearchReturn(null);
			return setInspector(tab);
		},
		[setInspector],
	);
	const {open: openBrowserAddress} = browser;
	const {openInProject: openReviewFile} = reviewPanel;
	const {openInProject: openFilePreview} = files;
	const projectTrusted = currentProject?.trusted === true;
	const openInBrowser = useCallback(
		(url: string) => {
			const state = currentTabs.current;
			const target =
				state.active === 'new'
					? nextBrowserTab(state.tabs)
					: isBrowserTab(state.active)
						? state.active
						: (state.tabs.find(isBrowserTab) ?? 'browser');
			if (!showPanel(target)) return;
			browser.controller?.selectTab(target);
			browserOpen.consumeNextOpen();
			requestAnimationFrame(() =>
				document.querySelector<HTMLInputElement>('.browser-address')?.focus(),
			);
			void openBrowserAddress(url);
		},
		[browserOpen, browser.controller, openBrowserAddress, showPanel],
	);
	const openProjectFile = useCallback(
		(location: ProjectFileLocation) => {
			if (!projectId || !projectTrusted) return;
			const targetProject = projectId;
			const token = ++fileOpenToken.current;
			void window.desktop.review
				.status({projectId: targetProject})
				.catch(() => null)
				.then(result => {
					if (
						activeProjectRef.current !== targetProject ||
						fileOpenToken.current !== token
					)
						return;
					const changed =
						result?.ok && result.value.available
							? visibleEntries(result.value, 'all').find(
									entry => entry.path === location.path,
								)
							: undefined;
					if (changed) {
						if (!showPanel('review')) return;
						openReviewFile(
							targetProject,
							changed.path,
							defaultSide(changed, 'all'),
							location.line,
						);
						return;
					}
					if (showPanel('files'))
						openFilePreview(targetProject, location.path, location.line);
				});
		},
		[projectId, projectTrusted, openReviewFile, openFilePreview, showPanel],
	);
	const openFromFilePicker = (filePath: string) => {
		setSearchReturn(null);
		if (!projectId || !currentProject?.trusted) return;
		++fileOpenToken.current;
		files.openInProject(projectId, filePath);
		requestAnimationFrame(() =>
			document
				.querySelector<HTMLElement>('#workbench-panel-files .file-preview')
				?.focus(),
		);
		showPanel('files');
	};
	const editorFailure = async (
		work: Promise<{ok: boolean; error?: {message: string}}>,
	): Promise<string | null> => {
		const result = await work.catch(() => null);
		if (!result) return 'the request could not finish';
		return result.ok ? null : (result.error?.message ?? 'the request failed');
	};
	const openInEditor = (path: string, line?: number) =>
		projectId
			? editorFailure(
					window.desktop.files.openInEditor({
						projectId,
						path,
						...(line ? {line} : {}),
					}),
				)
			: Promise.resolve('open a project first');
	const reveal = (path: string) =>
		projectId
			? editorFailure(window.desktop.files.reveal({projectId, path}))
			: Promise.resolve('open a project first');
	const showChat = () => {
		if (closeEditor() === false) return;
		setPanelFull(false);
		requestAnimationFrame(() => composerInput.current?.focus());
	};
	const hidePanel = () => {
		if (files.controller?.getState().preview?.dirty && !files.closePreview())
			return;
		setSearchReturn(null);
		setInspector(null);
		workbenchTrigger.current?.focus();
		setPanelFull(false);
	};
	const togglePanel = (tab: WorkbenchTab) => {
		if (tab === 'browser')
			tab = isBrowserTab(inspector)
				? inspector
				: (tabs.tabs.find(isBrowserTab) ?? tab);
		if (inspectorOpen && inspector === tab) hidePanel();
		else showPanel(tab);
	};
	const toggleTerminal = () => togglePanel('terminal');
	const workbenchToggleTab =
		(inspectorOpen && inspector) ||
		(projectTrusted ? lastWorkbenchTab.current : 'browser');
	const workbenchBinding = isTool(workbenchToggleTab)
		? keyboardBindings[workbenchToggleTab]
		: undefined;
	const workbenchShortcut = workbenchBinding
		? formatKeyboardChord(workbenchBinding, mac)
		: undefined;
	const terminalShortcut = formatKeyboardChord(keyboardBindings.terminal, mac);
	useEffect(() => {
		let live = true;
		inspectorSaved.current = inspectorPersistence<WorkbenchTab>({
			load: async () => {
				const result = await window.desktop.getUiState({});
				return result.ok ? result.value.inspector : null;
			},
			save: value =>
				void window.desktop
					.updateUiState({
						patch: {
							inspector: isBrowserTab(value)
								? 'browser'
								: value === 'files' || value === 'review'
									? value
									: null,
						},
					})
					.catch(() => {}),
			restore: value => live && setInspector(value === 'files' ? 'new' : value),
		});
		return () => {
			live = false;
		};
	}, [setInspector]);
	useEffect(() => {
		if (inspector) lastWorkbenchTab.current = inspector;
		if (inspector === inspectorSeen.current) return;
		inspectorSeen.current = inspector;
		inspectorSaved.current?.changed(inspector);
	}, [inspector]);
	const cancel = async () => {
		if (thread) await controls.cancel(thread.id);
	};
	const runningThreadId =
		workspace.promptingThreadId ??
		workspace.cancellingThreadIds[0] ??
		workspace.threads.find(
			row =>
				row.nanocoderSessionId !== null &&
				row.nanocoderSessionId === processState?.activeThreadId,
		)?.id ??
		null;
	const newShortcut = formatKeyboardChord(keyboardBindings.newThread, mac);
	const openThread = (id: string) => {
		revealChat();
		if (
			runningThreadId &&
			id !== runningThreadId &&
			id !== workspace.activeThreadId
		)
			openOverlay({kind: 'other-thread', threadId: runningThreadId});
		setArchiveFor(null);
		setImportFor(null);
		return controls.open(id);
	};
	const openPaletteThread = (id: string) => {
		const target = workspace.threads.find(row => row.id === id);
		if (!target) return;
		const request = {};
		paletteFocus.current = request;
		void openThread(id).then(opened => {
			if (paletteFocus.current !== request) return;
			if (!opened) paletteFocus.current = null;
			else setSettledPaletteFocus({request, projectId, threadId: id});
		});
	};
	const onNew = () => {
		setCollapsedProject(null);
		setArchiveFor(null);
		setImportFor(null);
		if (!projectId || workspace.pending || workspace.loading) return;
		revealChat();
		const reuse =
			thread?.runState === 'new' &&
			thread.archiveState === 'active' &&
			!controls.getDraft() &&
			!attached.length &&
			followUp.loaded &&
			followUp.stashes.length === 0 &&
			followUp.citations.length === 0 &&
			transcript.empty;
		if (
			reuse &&
			thread.nanocoderSessionId &&
			thread.title === 'new thread' &&
			thread.mode === currentProject?.defaultMode
		) {
			composerInput.current?.focus();
			return;
		}
		const reuseId = reuse
			? thread.id
			: workspace.threads.find(
					row =>
						row.projectId === projectId &&
						row.id !== thread?.id &&
						untouchedThread(row, currentProject?.defaultMode) &&
						!controls.readDraft(projectId, row.id).text,
				)?.id;
		const request = {};
		paletteFocus.current = request;
		void controls.create(reuseId).then(id => {
			if (paletteFocus.current !== request) return;
			if (!id) paletteFocus.current = null;
			else setSettledPaletteFocus({request, projectId, threadId: id});
		});
	};
	const [destination, setDestination] = useState<{
		projectId: string;
		action: string;
	} | null>(null);
	const goToChat = useEffectEvent((action: string) => {
		if (action === 'new') onNew();
		else if (action === 'archives') {
			archiveOpener.current = document.querySelector<HTMLButtonElement>(
				'.project-switch ~ .project-actions',
			);
			setImportFor(null);
			setArchiveFor(projectId);
			revealChat();
		} else if (workspace.threads.some(row => row.id === action))
			openPaletteThread(action);
	});
	useEffect(() => {
		if (
			!destination ||
			projectControls.pending ||
			workspace.loading ||
			workspace.pending
		)
			return;
		setDestination(null);
		if (destination.projectId === projectId && !workspace.error)
			goToChat(destination.action);
	}, [
		destination,
		projectId,
		projectControls.pending,
		workspace.loading,
		workspace.pending,
		workspace.error,
	]);
	const onRename = (threadId: string) =>
		openOverlay({kind: 'rename', threadId});
	const onArchive = (threadId: string, archived: boolean) => {
		if (archived) openOverlay({kind: 'archive', threadId});
		else void controls.archive(threadId, false);
	};
	const onRemove = (threadId: string) =>
		openOverlay({kind: 'remove', threadId});
	const importSession = notifyImported(sessionImports.importSession, message =>
		overlays.current?.notify(message),
	);
	const openImportPage = (opener: HTMLElement | null) => {
		revealChat();
		setArchiveFor(null);
		importOpener.current = opener;
		setImportFocus(request => request + 1);
		setImportFor(projectId);
	};
	const renameGate = gates[projectId ?? '']?.features.rename;
	const deleteGate = gates[projectId ?? '']?.features.delete;
	const renameDisabledReason = renameGate?.enabled
		? undefined
		: renameGate
			? 'Nanocoder cannot rename this saved thread'
			: 'connect Nanocoder to rename this saved thread';
	const deleteHistoryDisabledReason = deleteGate?.enabled
		? undefined
		: (deleteGate?.reason ?? 'Nanocoder is not ready');
	const pending =
		workspace.loading ||
		workspace.pending ||
		connecting ||
		projectControls.pending ||
		modelControls.pending;
	const waitingForDecision = transcript.permissions.length > 0;
	const processFailed =
		processState !== null && FAILED_STATUSES.includes(processState.status);
	const reconnect =
		projectId &&
		!projectControls.pending &&
		!connecting &&
		(!processState || processState.status === 'stopped')
			? () => projectControls.onOpen(projectId)
			: undefined;
	const notReadyReason = processFailed
		? 'retry this thread before sending'
		: reconnect
			? 'Nanocoder is disconnected.'
			: 'Connecting to Nanocoder…';
	const sendReason =
		replayReason ??
		(!accepting
			? notReadyReason
			: thread?.archiveState === 'archived'
				? 'this thread is archived; unarchive it before sending'
				: !sending && rootBusy
					? 'another thread is running'
					: modelControls.pending
						? 'a project control change is pending'
						: configUncertain
							? CONFIG_UNCERTAINTY_REASON
							: null);
	const followUp = useFollowUp(projectId, thread?.id ?? null);
	// A comment is saved in main when its field loses focus; until then the
	// latest text typed lives here, and the next send uses it.
	const citationComments = useRef<Record<string, string>>({});
	const liveCitations = (): Citation[] =>
		followUp.citations.map(item => ({
			...item,
			comment: citationComments.current[item.id] ?? item.comment,
		}));
	// The send above resolves later, so it reads the list as it is by then.
	const heldCitations = useRef({
		threadId: thread?.id ?? null,
		read: liveCitations,
	});
	heldCitations.current = {threadId: thread?.id ?? null, read: liveCitations};
	const citationTarget =
		projectId && thread ? {projectId, threadId: thread.id} : null;
	const saveCitations = (list: Citation[]) =>
		citationTarget
			? followUp.setCitations(citationTarget, list)
			: Promise.resolve(false);
	const cite = (quote: string) => {
		const refusal = citeRefusal(followUp.citations, quote);
		if (refusal) {
			overlays.current?.notify(refusal, attachKey ?? undefined);
			return;
		}
		void saveCitations([
			...liveCitations(),
			{id: crypto.randomUUID(), quote, comment: ''},
		]).then(saved => {
			if (saved)
				overlays.current?.notify(
					'cited passage added to your next message',
					attachKey ?? undefined,
				);
		});
	};
	const {promptHistory, userMessages} = transcript;
	const userMessageCount = userMessages.length;
	const followUpScopeRef = useRef({
		projectId,
		threadId: thread?.id ?? null,
		scope: threadScope,
	});
	if (followUpScopeRef.current.scope !== threadScope)
		followUpScopeRef.current = {
			projectId,
			threadId: thread?.id ?? null,
			scope: threadScope,
		};
	const pendingFollowUpReleaseRef = useRef<{
		scope: string;
		userCount: number;
	} | null>(null);
	const releasingFollowUpRef = useRef<typeof followUpScopeRef.current | null>(
		null,
	);
	const lastUserCountRef = useRef<{scope: string; count: number}>({
		scope: threadScope,
		count: userMessageCount,
	});
	useEffect(() => {
		const previous = lastUserCountRef.current;
		lastUserCountRef.current = {scope: threadScope, count: userMessageCount};
		if (previous.scope !== threadScope) {
			pendingFollowUpReleaseRef.current = null;
			releasingFollowUpRef.current = null;
			return;
		}
		if (userMessageCount > previous.count && followUp.followUp !== null)
			void followUp.refresh();
	}, [followUp.followUp, followUp.refresh, threadScope, userMessageCount]);
	const latestUser = userMessages.at(-1);
	const observedTurnId =
		latestUser?.kind === 'user' ? latestUser.composerTurnToken : undefined;
	const queueFollowUp = () => {
		if (draftGuard.isBusy(threadScope)) return;
		if (!sending || !editable || sendReason !== null || !observedTurnId) return;
		const queuedScope = followUpScopeRef.current;
		const queuedProjectId = queuedScope.projectId;
		const queuedThreadId = queuedScope.threadId;
		if (!queuedProjectId || !queuedThreadId) return;
		const draftSnapshot = controls.readDraft(queuedProjectId, queuedThreadId);
		const queuedDraft = draftSnapshot.text;
		if (!queuedDraft.trim()) return;
		// The terminal event can arrive before the queue IPC reply.
		pendingFollowUpReleaseRef.current = {
			scope: threadScope,
			userCount: userMessageCount,
		};
		void draftGuard.run(threadScope, async () => {
			if (await followUp.queue(queuedDraft, observedTurnId))
				controls.clearDraftIfMatch(
					queuedProjectId,
					queuedThreadId,
					draftSnapshot.revision,
				);
		});
	};
	// Stash and restore change the draft that send and queue read, so they share the draft guard.
	const composerShown =
		renderComposer && !chatCovered && (!approvalThread || showSavedDraft);
	const reportStash = (scope: string, message: string) => {
		if (latestScope.current === scope)
			setStashMenu({scope, open: false, error: message});
	};
	const runDraftAction = (scope: string, work: () => Promise<void>) => {
		setStashMenu(menu => startDraftAction(menu, scope));
		void draftGuard
			.run(scope, work)
			?.catch(() => reportStash(scope, 'the draft action could not finish'));
	};
	const stashDraftNow = () => {
		if (!projectId || !thread) return;
		const scope = threadScope;
		const target = {projectId, threadId: thread.id};
		const snapshot = controls.readDraft(target.projectId, target.threadId);
		runDraftAction(scope, async () => {
			const stashed = await followUp.stashDraft(target, snapshot.text);
			if (!stashed) return;
			// Only the stashed text is cleared, so edits typed meanwhile stay in the composer.
			const cleared = controls.clearDraftIfMatch(
				target.projectId,
				target.threadId,
				snapshot.revision,
			);
			overlays.current?.notify(
				cleared ? 'draft stashed' : 'draft stashed · newer edits kept',
			);
		});
	};
	const restoreStash = (stashId: string) => {
		if (!projectId || !thread) return;
		const scope = threadScope;
		const target = {projectId, threadId: thread.id};
		const snapshot = controls.readDraft(target.projectId, target.threadId);
		if (snapshot.text !== '') {
			reportStash(
				scope,
				'stash or clear your current draft before restoring a stashed draft',
			);
			return;
		}
		const focus = document.activeElement;
		runDraftAction(scope, async () => {
			const claim = await followUp.claimStash(target, stashId);
			if (claim.status !== 'claimed' || latestScope.current !== scope) return;
			// The restore lands only while the composer still holds the empty draft that was read.
			if (
				!controls.setDraftIfMatch(
					target.projectId,
					target.threadId,
					snapshot.revision,
					claim.text,
				)
			) {
				reportStash(
					scope,
					'the draft changed while restoring · the stash is kept',
				);
				return;
			}
			setStashMenu({scope, open: false, error: null});
			overlays.current?.notify('stashed draft restored');
			if (focus === document.activeElement) composerInput.current?.focus();
			await followUp.consumeStash(target, claim.stashId, claim.claimToken);
		});
	};
	// Closing the list keeps a refusal that the same choice just reported.
	const onStashMenuOpenChange = (open: boolean) =>
		setStashMenu(menu => ({
			scope: threadScope,
			open,
			error: open || menu.scope !== threadScope ? null : menu.error,
		}));
	const onStashDraft = (event: KeyboardEvent, dialogOpen: boolean) => {
		const draftText =
			projectId && thread ? controls.readDraft(projectId, thread.id).text : '';
		const action = routeStashShortcut({
			modalOpen: modalOpen || dialogOpen || overlayOpen,
			editable: composerShown && editable,
			inComposer: event.target === composerInput.current,
			draft: draftText,
			stashCount: followUp.stashes.length,
			maxStashLength: MAX_STASH_LENGTH,
		});
		if (action === 'ignore') return false;
		if (draftGuard.isBusy(threadScope)) return true;
		if (action === 'stash') stashDraftNow();
		if (action === 'refuse-limit')
			reportStash(threadScope, stashOverLimitMessage(MAX_STASH_LENGTH));
		if (action === 'open-menu')
			setStashMenu({scope: threadScope, open: true, error: null});
		const [only] = followUp.stashes;
		if (action === 'restore-single' && only) restoreStash(only.id);
		return true;
	};
	const sendFollowUp = () => {
		if (sending || !editable || sendReason !== null || rootBusy) return;
		const selected = followUpScopeRef.current;
		void followUp.claimManual().then(claimed => {
			if (claimed.status === 'claimed' && followUpScopeRef.current === selected)
				void controls
					.send(undefined, claimed.text, {
						token: claimed.claimToken,
						mode: claimed.mode,
					})
					.finally(() => {
						if (followUpScopeRef.current === selected) void followUp.refresh();
					});
		});
	};
	const removeFollowUp = () => {
		void followUp.clear();
	};
	useEffect(() => {
		const selected = followUpScopeRef.current;
		if (sending) {
			if (pendingFollowUpReleaseRef.current?.scope === threadScope)
				pendingFollowUpReleaseRef.current = {
					scope: threadScope,
					userCount: userMessageCount,
				};
			return;
		}
		if (followUp.pending) return;
		const armed = pendingFollowUpReleaseRef.current;
		if (
			armed === null ||
			armed.scope !== threadScope ||
			armed.userCount !== userMessageCount
		) {
			if (
				releasingFollowUpRef.current !== selected &&
				thread?.runState !== 'running' &&
				followUp.followUp?.status === 'armed'
			) {
				pendingFollowUpReleaseRef.current = null;
				void followUp.hold();
			}
			return;
		}
		const settled =
			turn !== null ||
			thread?.runState === 'failed' ||
			thread?.runState === 'interrupted' ||
			processState?.status !== 'ready';
		if (!settled) return;
		pendingFollowUpReleaseRef.current = null;
		if (
			turn?.ok === true &&
			turn.value.stopReason === 'end_turn' &&
			followUp.followUp?.status === 'armed' &&
			editable &&
			sendReason === null &&
			!rootBusy
		) {
			releasingFollowUpRef.current = selected;
			void followUp.claimAuto().then(claimed => {
				if (followUpScopeRef.current !== selected) return;
				if (claimed.status !== 'claimed') {
					releasingFollowUpRef.current = null;
					void followUp.hold();
					return;
				}
				void controls
					.send(undefined, claimed.text, {
						token: claimed.claimToken,
						mode: claimed.mode,
					})
					.then(result => {
						if (releasingFollowUpRef.current === selected)
							releasingFollowUpRef.current = null;
						if (followUpScopeRef.current !== selected) return;
						if (result === null || !result.ok)
							void followUp.hold(claimed.claimToken);
						else void followUp.refresh();
					});
			});
			return;
		}
		if (followUp.followUp?.status === 'armed') void followUp.hold();
		else if (followUp.followUp) void followUp.refresh();
	}, [
		controls.send,
		editable,
		followUp.claimAuto,
		followUp.followUp,
		followUp.hold,
		followUp.pending,
		followUp.refresh,
		processState?.status,
		rootBusy,
		sendReason,
		sending,
		thread?.runState,
		threadScope,
		turn,
		userMessageCount,
	]);
	useEffect(() => {
		if (
			followUp.followUp?.status === 'armed' &&
			processState?.status !== 'ready'
		)
			void followUp.refresh();
	}, [followUp.followUp?.status, followUp.refresh, processState?.status]);

	const turnFailure = turn && !turn.ok && failed ? turn.error.message : null;
	// The failed turn's row carries the recovery card, below the user message.
	const recoveryInFailure =
		readingChat &&
		processState?.status !== 'ready' &&
		turnFailure !== null &&
		transcript.failed;
	const startingAtInput =
		processState?.status === 'starting' &&
		renderComposer &&
		!!thread &&
		!recoveryInFailure;
	const recoveryTools = (
		<RecoveryTools
			state={processState}
			turnFailure={processState?.status === 'ready' ? null : turnFailure}
			onRetry={async id => {
				retryFocus.current = true;
				retryScope.current = scopeKey;
				retrying.current = true;
				const result = await window.desktop
					.restartProject({projectId: id})
					.finally(() => {
						retrying.current = false;
					});
				if (!result.ok || result.value.status !== 'ready')
					retryFocus.current = false;
				if (
					selectedProject.current === id &&
					result.ok &&
					result.value.status === 'ready' &&
					result.value.agent
				) {
					setOpened(null);
					projectControls.clearFeedback();
					void projectControls.refresh();
					await controls.reload(id);
				}
				return result;
			}}
			onDiagnostics={captureDiagnostics}
			diagnosticsBusy={review.busy}
			diagnosticsMessage={overlayOpen ? '' : review.message}
			onNew={onNew}
			newPending={workspace.pending}
		/>
	);

	// Built only when a dialog is open, not on every render.
	const threadDialogData = (): ThreadDialogData => ({
		threads: workspace.threads,
		projectName: currentProject?.displayName ?? 'selected project',
		pending,
		projectBusy: rootBusy,
		renameDisabledReason,
		deleteHistoryDisabledReason,
		actions: {
			open: controls.open,
			rename: controls.rename,
			archive: controls.archive,
			remove: async id => {
				const target = workspace.threads.find(row => row.id === id);
				const removal = target
					? {id, projectId: target.projectId, title: target.title}
					: null;
				removalTarget.current = removal;
				const done = await controls.remove(id);
				if (!done && removalTarget.current === removal)
					removalTarget.current = null;
				return done;
			},
			deleteHistory: controls.deleteHistory,
		},
	});
	const workspaceDialogData = (): Omit<
		WorkspaceDialogsProps,
		'kind' | 'onClose'
	> => ({
		usage: thread ? {title: thread.title, transcripts: controls} : null,
		projects: {
			projects: projectControls.projects,
			activeProjectId: projectId,
			pending: connecting || projectControls.pending,
			onAdd: () => {
				overlays.current?.closeIf('projects');
				projectControls.onAdd();
			},
			onOpen: id => {
				overlays.current?.closeIf('projects');
				projectControls.onOpen(id);
			},
			onLocate: id => {
				overlays.current?.closeIf('projects');
				projectControls.onLocate(id);
			},
		},
		runtime: {
			desktopBuild: info ?? undefined,
			acp: processBadge,
			runtime,
			processState,
			projectRoot: currentProject?.canonicalRoot ?? null,
			gates: gates[projectId ?? ''] ?? null,
			diagnosticsBusy: review.busy,
			diagnosticsMessage: review.message,
			onCheckAgain: checkRuntime,
			onCapabilities: () => openDialog('capabilities'),
			onDiagnostics: captureDiagnostics,
		},
		capabilities: {
			gates: gates[projectId ?? ''] ?? null,
			modelGate: modelControls.controls?.modelGate ?? null,
			agent: agent ?? null,
			thread,
		},
		diagnostics: review.snapshot
			? {
					snapshot: review.snapshot,
					busy: review.busy,
					message: review.message,
					onExport: review.exportSnapshot,
				}
			: null,
		settings: {
			logoSrc: logoUrl,
			settings: workspaceSettings.settings,
			saving: workspaceSettings.saving,
			error: workspaceSettings.error,
			effectiveTheme,
			onChangeTheme: theme => {
				void overlays.current?.selectTheme(theme);
			},
			onUpdateSettings: async patch =>
				(await workspaceSettings.update(patch)).ok,
			browser: {
				projectId,
				setProfile: onBrowserSetProfile,
				createProfile: browser.createProfile,
				deleteProfile: onBrowserDeleteProfile,
				clearData: onBrowserClearData,
				setAgentPaused: browser.setAgentPaused,
				interruptAgent: browser.interruptAgent,
				forgetSite: browser.forgetSite,
			},
			gates: gates[projectId ?? ''] ?? null,
			retention,
			mac,
		},
		browserController: browser.controller,
	});

	return (
		<OverlayProvider
			ref={overlays}
			undoProjectId={projectId}
			attachmentScope={attachKey}
			composerVisible={composerShown}
			pendingApprovalCount={transcript.permissions.length}
			bindings={keyboardBindings}
			themeChoice={workspaceSettings.settings.theme}
			effectiveTheme={effectiveTheme}
			onSelectTheme={async theme => {
				const result = await workspaceSettings.update({theme});
				if (!result.ok) return null;
				return applyChoice(workspaceSettings.current().theme);
			}}
			canClose={request => request !== 'diagnostics' || !review.busy}
			onClosed={request => {
				if (request === 'diagnostics') review.close();
			}}
			onOpenChange={setOverlayOpen}
			onFind={onFind}
			onQuickOpen={onQuickOpen}
			onStashDraft={onStashDraft}
			onRegionFocus={onRegionFocus}
			renderDialog={(request, api) =>
				typeof request === 'string' ? (
					<WorkspaceDialogs
						kind={request}
						onClose={api.close}
						{...workspaceDialogData()}
					/>
				) : (
					<ThreadDialogs
						request={request}
						data={threadDialogData()}
						api={api}
					/>
				)
			}
			threads={threadSearchPalette({
				projectId,
				threads: workspace.threads,
				activeThreadId: workspace.activeThreadId,
				pending,
				onOpen: openPaletteThread,
			})}
			actions={[
				...threadPalette({
					projectId,
					projectName: currentProject?.displayName,
					newShortcut,
					thread,
					pending,
					projectBusy: rootBusy,
					renameDisabledReason: thread?.nanocoderSessionId
						? renameDisabledReason
						: undefined,
					onNew,
					onRename,
					onArchive,
				}),
				...importPalette({
					ready: sessionImports.ready,
					onImport: () => openImportPage(paletteTrigger.current),
				}),
				{
					id: 'file-picker',
					label: 'go to file',
					icon: 'file',
					shortcut: formatKeyboardChord('Mod+P', mac),
					keywords: 'open quick file search path preview',
					disabledReason:
						projectId && currentProject?.trusted
							? undefined
							: 'open a trusted project first',
					run: openFileSearch,
				},
				...(['files', 'review'] as const).map(tab => ({
					id: `panel-${tab}`,
					label:
						inspectorOpen && inspector === tab
							? `hide ${tab === 'files' ? 'project files' : 'review of changes'}`
							: `show ${tab === 'files' ? 'project files' : 'review of changes'}`,
					icon: tab,
					shortcut: formatKeyboardChord(keyboardBindings[tab], mac),
					keywords:
						tab === 'files'
							? 'browse tree folder preview'
							: 'git diff changes staged unstaged comment',
					disabledReason:
						projectId && currentProject?.trusted
							? undefined
							: 'open a trusted project first',
					run: () => togglePanel(tab),
				})),
				{
					id: 'panel-browser',
					label: browserTabOpen
						? 'hide the in-app browser'
						: 'show the in-app browser',
					icon: 'browser',
					shortcut: formatKeyboardChord(keyboardBindings.browser, mac),
					keywords: 'preview localhost web page url address',
					disabledReason: projectId ? undefined : 'open a project first',
					run: () => togglePanel('browser'),
				},
				{
					id: 'find-conversation',
					label: 'find in conversation',
					icon: 'search',
					shortcut: formatKeyboardChord('Mod+F', mac),
					keywords: 'search text transcript messages tools output',
					disabledReason:
						thread && readingChat ? undefined : 'open a thread first',
					run: () => {
						paletteFind.current = 'conversation';
					},
				},
				{
					id: 'find-diff',
					label: 'find in open diff',
					icon: 'search',
					keywords: 'search review changes text git',
					disabledReason: reviewDiffOpen
						? undefined
						: 'open a text diff in review first',
					run: () => {
						paletteFind.current = 'diff';
					},
				},
				...projectPalette({
					...projectControls,
					pending: connecting || projectControls.pending,
				}),
				{
					id: 'panel-terminal',
					label: terminalOpen
						? 'hide your project terminal'
						: 'open your project terminal',
					icon: 'terminal',
					shortcut: terminalShortcut,
					keywords: 'shell pty',
					disabledReason: projectId ? undefined : 'open a project first',
					run: toggleTerminal,
				},
				{
					id: 'open-folder',
					label: 'open a project folder',
					icon: 'folder',
					keywords: 'add directory',
					disabledReason:
						connecting || projectControls.pending
							? 'another project request or native dialog is pending'
							: !runtime?.ok
								? 'Nanocoder runtime is not available'
								: undefined,
					run: () => {
						void connect();
					},
				},
				{
					id: 'open-settings',
					label: 'settings',
					icon: 'settings',
					keywords: 'preferences workspace browser terminal sessions',
					opensDialog: true,
					run: () => openDialog('settings'),
				},
			]}
		>
			<AppShell
				loadingConversation={loadingConversation}
				onTakeoverChange={setTakeover}
				logoSrc={logoUrl}
				title="Nanocoder Desktop"
				threadTitle={
					archivesOpen
						? 'archived threads'
						: importOpen
							? 'saved sessions'
							: thread?.title
				}
				onOpenThreadMenu={
					readingChat && thread
						? () => openOverlay({kind: 'thread-menu', threadId: thread.id})
						: undefined
				}
				sidebarFooter={
					<SidebarFooter
						runtimeError={
							runtime && !runtime.ok ? runtime.error.message : undefined
						}
						onCheckRuntime={checkRuntime}
						onOpenUsage={opener => openDialog('usage', opener)}
						onOpenSettings={opener => openDialog('settings', opener)}
					/>
				}
				palette={
					<>
						{readingChat &&
							thread &&
							currentProject &&
							thread.projectId === currentProject.id && (
								<ThreadDetails
									key={thread.id}
									project={currentProject}
									thread={thread}
									onHistoryOpen={openPaletteThread}
									onBranch={
										pending || sending || activeReplay === 'replaying'
											? undefined
											: text => {
													const parent = thread.id;
													const project = thread.projectId;
													setCollapsedProject(null);
													revealChat();
													void controls.create().then(child => {
														if (!child || child === parent) return;
														const previous = controls.readDraft(project, child);
														if (
															previous.text ||
															!controls.setDraftIfMatch(
																project,
																child,
																previous.revision,
																text,
															)
														)
															return;
														branches.link(child, parent);
														requestAnimationFrame(() =>
															composerInput.current?.focus(),
														);
													});
												}
									}
									transcripts={controls}
									onOpenReview={() => {
										showPanel('review');
										requestAnimationFrame(() =>
											document.getElementById('workbench-tab-review')?.focus(),
										);
									}}
								/>
							)}
						{projectId && (
							<Button
								ref={workbenchTrigger}
								className="workspace-tool-button"
								title={
									workbenchShortcut
										? `Toggle ${workbenchToggleTab} (${workbenchShortcut})`
										: 'Toggle workbench'
								}
								keyHint={workbenchShortcut}
								aria-label="Toggle workbench"
								aria-keyshortcuts={
									workbenchBinding && ariaKeyboardChord(workbenchBinding, mac)
								}
								aria-expanded={inspectorOpen}
								aria-controls={
									inspectorOpen ? 'workspace-workbench' : undefined
								}
								onClick={() => togglePanel(workbenchToggleTab)}
							>
								<Icon name="workbench" />
							</Button>
						)}
						<PaletteButton ref={paletteTrigger} />
					</>
				}
				workbench={
					inspectorOpen ||
					keepTerminal ||
					(projectId &&
						currentProject?.trusted &&
						tabs.tabs.some(
							id => id.startsWith('chat:') || id.startsWith('file:'),
						))
						? {
								hidden: !inspectorOpen,
								title: terminalOpen
									? 'terminal'
									: isBrowserTab(inspector)
										? 'browser'
										: 'files and review',
								terminal: terminalOpen,
								onClose: hidePanel,
								expanded: editorOpen || panelFull,
								onToggleFullscreen: editorOpen
									? showChat
									: () => setPanelFull(!panelFull),
								children: (
									<Workbench
										key={projectId}
										openTabs={tabs.tabs}
										chatSettings={{
											projectName:
												currentProject?.displayName ?? 'selected project',
											onDefault: mode => {
												void modelControls.setDefault(mode).then(result => {
													if (result) void projectControls.refresh();
												});
											},
											defaultMode: currentProject?.defaultMode ?? 'normal',
											locked: !!rootControlReason,
											projectTurnRunning: rootBusy,
											start:
												processState?.gates?.features.startModels.enabled ===
												true,
										}}
										parentId={workspace.activeThreadId}
										onBranch={branches.link}
										onCloseTab={id => {
											if (id === 'files' && !files.closePreview()) return;
											const next = closeTab(tabs, id);
											if (isBrowserTab(id)) browser.controller?.closeTab(id);
											if (!next.active) {
												lastWorkbenchTab.current = 'new';
												hidePanel();
											}
											setTabs(next);
										}}
										onOpenUrl={openInBrowser}
										projectRoot={currentProject?.canonicalRoot}
										onCopy={copy}
										terminal={
											(terminalOpen || keepTerminal) &&
											projectId && (
												<LiveTerminalPanel
													active={terminalOpen}
													key={projectId}
													controller={terminal.controller}
													projectId={projectId}
													projectName={
														currentProject?.displayName ?? 'selected project'
													}
													disabledReason={terminalDisabledReason}
													autoStart={
														workspaceSettings.loaded
															? workspaceSettings.settings.terminalAutoStart
															: undefined
													}
													onAction={terminal.action}
													onData={terminal.write}
													onResize={terminal.resize}
													onOpenUrl={openInBrowser}
												/>
											)
										}
										tab={inspector ?? lastWorkbenchTab.current}
										bindings={keyboardBindings}
										mac={mac}
										searchProjectId={currentProject?.trusted ? projectId : null}
										searchInput={searchInput}
										searchOrigin={searchReturn?.panel ?? null}
										onSearchBlur={() => setSearchReturn(null)}
										onSearchSelect={openFromFilePicker}
										onSearchEscape={leaveFileSearch}
										onTab={showPanel}
										reviewRef={reviewPanelRef}
										files={files}
										review={reviewPanel}
										attachReason={attachReason}
										onAttachFile={path => {
											attach({kind: 'file', path});
											// The open editor covers the composer the attachment goes into.
											if (editorOpen) showChat();
										}}
										onComment={attach}
										onOpenEditor={openInEditor}
										onReveal={reveal}
										browserController={browser.controller}
										browser={
											<ConnectedBrowserPanel
												key={
													isBrowserTab(inspector)
														? inspector
														: searchReturn?.panel
												}
												onAnnotate={reviewPicture}
												projectId={projectId}
												browser={browser}
												projectName={
													currentProject?.displayName ?? 'selected project'
												}
												suspended={modalOpen || !isBrowserTab(inspector)}
												onProfile={onBrowserSetProfile}
												onDeleteProfile={onBrowserDeleteProfile}
												onClearData={onBrowserClearData}
												attachReason={attachReason}
												pageAttached={snapshot =>
													attached.some(
														item =>
															item.kind === 'browser-page' &&
															item.url === snapshot?.url &&
															'displayTitle' in item &&
															item.displayTitle ===
																reviewedPageTitle(snapshot.title ?? ''),
													)
												}
												onSendToChat={(url, title) => {
													attach({
														kind: 'browser-page',
														url,
														displayTitle: reviewedPageTitle(title),
													});
													setArchiveFor(null);
													setImportFor(null);
													revealChat();
													setPageAttachmentFocus(request => request + 1);
												}}
											/>
										}
									/>
								),
							}
						: undefined
				}
				threadRail={
					<>
						<ProjectSwitch
							tasks={
								currentProject && (
									<TaskCentre
										key={currentProject.id + currentProject.canonicalRoot}
										state={localTasks}
										children={
											<CompareRuns
												project={currentProject}
												projects={projectControls.projects}
												state={comparison}
											/>
										}
										contextPanel={close => (
											<TaskContext
												projectId={currentProject.id}
												context={transcript.context}
												attachments={chips(attached)}
												commands={transcript.commands ?? []}
												editable={editable && renderComposer && !sending}
												empty={!controls.getDraft()}
												onFile={path => {
													close();
													openFromFilePicker(path);
												}}
												onInsert={command => {
													if (!controls.getDraft()) {
														controls.setDraft(command);
														close();
														composerInput.current?.focus();
													}
												}}
												onRemove={id => {
													if (attachKey)
														setAttachments(current =>
															removeAttachment(current, attachKey, id),
														);
												}}
											/>
										)}
										project={currentProject}
										projects={projectControls.projects}
										onProject={id => {
											if (id !== currentProject.id) projectControls.onOpen(id);
										}}
										onThread={id => void openThread(id)}
									/>
								)
							}
							hidden={projectControls.hidden}
							onHide={projectControls.hide}
							projects={projectControls.projects}
							onChoose={(project, action) => {
								if (project.availability === 'missing') {
									projectControls.onLocate(project.id);
									return;
								}
								setCollapsedProject(null);
								projectControls.onOpen(project.id, () => {
									if (action) setDestination({projectId: project.id, action});
								});
							}}
							selected={currentProject}
							expanded={collapsedProject !== projectId}
							pending={pending}
							importReady={sessionImports.ready}
							shortcut={newShortcut}
							ariaShortcut={ariaKeyboardChord(keyboardBindings.newThread, mac)}
							onToggle={() =>
								setCollapsedProject(
									collapsedProject === projectId ? null : projectId,
								)
							}
							onNew={onNew}
							onFiles={() => showPanel('files')}
							onArchives={opener => {
								archiveOpener.current = opener;
								setImportFor(null);
								setArchiveFor(projectId);
								revealChat();
							}}
							onImport={openImportPage}
							onOpen={opener => openDialog('projects', opener)}
						>
							<ThreadRail
								parents={branches.parents}
								onActions={(threadId, opener) =>
									openOverlay({kind: 'thread-menu', threadId}, opener)
								}
								key={`threads:${projectId}`}
								projectId={projectId}
								threads={workspace.threads}
								activeThreadId={workspace.activeThreadId}
								pending={pending}
								now={new Date()}
								retention={retentionView}
								onOpen={id => {
									void openThread(id);
								}}
							/>
						</ProjectSwitch>
						{projectId && (
							<BackgroundProjects
								items={background.filter(
									item => !projectControls.hidden.includes(item.projectId),
								)}
								pending={connecting || projectControls.pending}
								onOpen={projectControls.onOpen}
							/>
						)}
						{!projectId && (
							<SidebarRecents
								projects={projectControls.projects}
								pending={connecting || projectControls.pending}
								now={new Date()}
								onOpen={projectControls.onOpen}
								onLocate={projectControls.onLocate}
							/>
						)}
					</>
				}
				statusBadges={
					readingChat &&
					thread &&
					turnStatus && <StatusBadge status={turnStatus} />
				}
				timeline={
					readingChat &&
					thread && (
						<TurnRail
							key={thread.id}
							scope={thread.id}
							marks={turnMarks.current}
							subscribe={controls.subscribeTranscript}
							read={controls.getTranscript}
						/>
					)
				}
				streamTools={
					<>
						<TrustFeedback
							feedback={projectControls.feedback}
							announceReadyOnly={!centredComposer || !readingChat}
							onDismiss={projectControls.clearFeedback}
						/>
						{processState?.status !== 'ready' &&
							!recoveryInFailure &&
							!startingAtInput &&
							recoveryTools}
						{!thread && readingChat && (
							<WelcomePage
								logoSrc={logoUrl}
								projects={projectControls.projects}
								busy={connecting || projectControls.pending}
								connecting={connecting}
								runtime={runtime}
								recoveredFrom={info?.recoveredDatabase}
								onConnect={() => {
									void connect();
								}}
								onOpen={projectControls.onOpen}
								onLocate={projectControls.onLocate}
								onRuntime={() => openDialog('runtime')}
							/>
						)}
						{workspace.error && <p role="alert">{workspace.error}</p>}
					</>
				}
				composerPlacement={
					centredComposer && readingChat ? 'centred' : 'bottom'
				}
				followKey={
					thread && readingChat ? `${projectId ?? ''}:${thread.id}` : undefined
				}
				findBar={
					findShown ? (
						<FindBar
							open
							query={transcriptFind.query}
							activeIndex={liveFind.activeIndex}
							total={liveFind.matches.length}
							scopeLabel={transcriptScopeLabel}
							hostLabel="find in conversation"
							inputRef={findInput}
							onQueryChange={changeTranscriptQuery}
							onNext={() => stepTranscriptFind(1)}
							onPrevious={() => stepTranscriptFind(-1)}
							onClose={closeTranscriptFind}
						/>
					) : undefined
				}
				followContent={followContent}
				approvalShelf={
					readingChat &&
					thread && (
						<ApprovalRequests
							key={`${projectId}:${thread.id}`}
							requests={transcript.permissions}
							mode={thread.mode}
							busy={sending}
							fallbackFocus={composerInput}
							showDraft={showSavedDraft}
							onToggleDraft={() =>
								setExpandedDraftThread(showSavedDraft ? undefined : thread.id)
							}
							stopping={stopping}
							onCancel={() => void cancel()}
							onAnswer={(id, optionId) =>
								controls.answer(thread.id, id, optionId)
							}
						/>
					)
				}
				composer={
					renderComposer &&
					thread && (
						<ConnectedComposer
							startupStatus={startingAtInput ? recoveryTools : undefined}
							loadingConversation={loadingConversation}
							onEditImage={
								attachKey && !editReason && !sending
									? source => setPicture({key: attachKey, source})
									: undefined
							}
							onPicture={!attachReason && !sending ? reviewPicture : undefined}
							emptyThread={centredComposer}
							onOpenFiles={() => showPanel('files')}
							filesDisabledReason={
								projectId && currentProject?.trusted
									? undefined
									: 'open a trusted project first'
							}
							subscribeDraft={controls.subscribeDraft}
							getDraft={controls.getDraft}
							editable={editable}
							sendReason={
								sendReason ?? (startModels.loading ? 'Loading models…' : null)
							}
							onProviderAdded={startModels.reload}
							onPrepareModels={
								projectId &&
								!thread.nanocoderSessionId &&
								!rootControlReason &&
								!startModels.loading
									? async () => {
											const result = await window.desktop.openThread({
												projectId,
												threadId: thread.id,
												prepareModels: true,
											});
											if (!result.ok) {
												overlays.current?.notify(result.error.message);
												return;
											}
											await modelControls.reload();
										}
									: undefined
							}
							onReconnect={
								sendReason === notReadyReason ? reconnect : undefined
							}
							controlReason={
								rootControlReason ??
								(startModels.loading ? 'Loading models…' : null) ??
								(modelControls.pending
									? 'a project control change is pending'
									: null)
							}
							projectName={currentProject?.displayName ?? 'selected project'}
							projectControls={
								startModels.controls ??
								controlsForThread(
									modelControls.controls,
									workspace.activeThreadId,
								)
							}
							mode={thread.mode}
							defaultMode={currentProject?.defaultMode ?? 'normal'}
							modePending={thread.nanocoderSessionId === null}
							running={sending}
							waitingForDecision={waitingForDecision}
							stopping={connecting || stopping}
							error={
								stashError ??
								followUp.error ??
								modelControls.error ??
								startModels.error ??
								(cancellation && !cancellation.ok
									? cancellation.error.message
									: null)
							}
							commands={transcript.commands ?? []}
							context={transcript.context}
							attachments={chips(attached)}
							onRemoveAttachment={id => {
								if (attachKey)
									setAttachments(current =>
										removeAttachment(current, attachKey, id),
									);
								composerInput.current?.focus();
							}}
							citations={followUp.citations}
							onCitationComment={(id, comment) => {
								citationComments.current[id] = comment;
							}}
							onCitationCommit={() => void saveCitations(liveCitations())}
							onRemoveCitation={id => {
								delete citationComments.current[id];
								void saveCitations(
									liveCitations().filter(item => item.id !== id),
								);
								composerInput.current?.focus();
							}}
							followUp={followUp.followUp}
							followUpPending={followUp.pending}
							stashes={followUp.stashes}
							stashMenuOpen={stashMenuOpen}
							onStashMenuOpenChange={onStashMenuOpenChange}
							onRestoreStash={restoreStash}
							promptHistory={promptHistory}
							historyScope={threadScope}
							inputRef={composerInput}
							onDraft={controls.setDraft}
							onSend={send}
							onQueueFollowUp={observedTurnId ? queueFollowUp : undefined}
							onSendFollowUp={sendFollowUp}
							onRemoveFollowUp={removeFollowUp}
							onCancel={() => {
								void cancel();
							}}
							onMode={mode => {
								void controls.setMode(thread.id, mode);
							}}
							onDefault={mode => {
								void modelControls.setDefault(mode).then(result => {
									if (result) void projectControls.refresh();
								});
							}}
							onConfig={(id, value) => {
								if (startModels.controls) void startModels.setConfig(id, value);
								else void modelControls.setConfig(id, value);
							}}
						/>
					)
				}
			>
				{archivesOpen && (
					<ArchivedThreads
						threads={workspace.threads.filter(
							row => row.archiveState === 'archived',
						)}
						now={new Date()}
						pending={pending}
						onUnarchive={id => void controls.archive(id, false)}
						onBack={() => {
							setArchiveFor(null);
							archiveOpener.current?.focus();
						}}
					/>
				)}
				{importOpen && (
					<SessionImportList
						key={projectId}
						{...sessionImports}
						active
						focusRequest={importFocus}
						disabledReason={
							rootBusy
								? 'stop the project turn before importing'
								: (replayReason ??
									(!accepting
										? 'Nanocoder is not ready'
										: pending
											? 'another thread request is pending'
											: undefined))
						}
						backLabel={thread ? 'back to selected thread' : 'back to start'}
						onBack={() => {
							setImportFor(null);
							if (importOpener.current?.isConnected)
								importOpener.current.focus();
						}}
						onRefresh={sessionImports.refresh}
						onImport={importSession}
					/>
				)}
				{readingChat && thread && (
					<ConnectedConversationStream
						key={`${projectId}:${thread.id}`}
						subscribeTranscript={controls.subscribeTranscript}
						getTranscript={controls.getTranscript}
						failureNotice={
							recoveryInFailure ? (
								recoveryTools
							) : processState?.status === 'ready' && turnFailure ? (
								<TurnFailureNotice reason={turnFailure} />
							) : undefined
						}
						running={sending}
						onOpenLocalUrl={openInBrowser}
						onOpenFile={
							projectId && currentProject?.trusted ? openProjectFile : undefined
						}
						onCopy={copy}
						onCite={
							currentProject?.trusted && composerState.editable
								? cite
								: undefined
						}
						showTokenUsage={workspaceSettings.settings.showTokenUsage}
						find={
							findShown
								? {
										query: transcriptFind.query,
										activeId: liveFind.activeId,
										activeTarget: activeFindMatch?.target ?? null,
										revision: findReveal,
									}
								: undefined
						}
						onStopTurn={cancel}
						stopping={stopping}
						stopReason={turn?.ok ? turn.value.stopReason : undefined}
						outcome={
							turn?.ok
								? turn.value.stopReason === 'cancelled'
									? 'cancelled'
									: 'completed'
								: turn
									? 'failed'
									: undefined
						}
					/>
				)}
				{readingChat && thread && (
					<ThreadRecoveryNotice
						thread={thread}
						projectName={currentProject?.displayName}
						pending={workspace.pending}
						onRetry={() => openPaletteThread(thread.id)}
						onNew={onNew}
						onRemove={() => onRemove(thread.id)}
					/>
				)}
				{outcome?.status === 'untrusted' && (
					<Card variant="failure" role="alert">
						<span>not opened. {outcome.message}</span>
					</Card>
				)}
				{opened && !opened.ok && (
					<Card variant="failure" role="alert">
						<span>{opened.error.message}</span>
					</Card>
				)}
			</AppShell>
			{picture && picture.key === attachKey && !editReason && (
				<ImageMarkup
					source={picture.source}
					projectId={projectId}
					onCancel={() => setPicture(null)}
					onConfirm={(item, original) => {
						if (original)
							setAttachments(current =>
								replaceImage(current, picture.key, original, item),
							);
						else attach(item);
						setPicture(null);
						revealChat();
						setPageAttachmentFocus(request => request + 1);
					}}
				/>
			)}
		</OverlayProvider>
	);
}
