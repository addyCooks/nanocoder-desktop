import {
	FileDiff,
	FileText,
	Folder,
	Globe,
	type LucideIcon,
	MessageSquarePlus,
	Plus,
	SquareTerminal,
	X,
} from 'lucide-react';
import * as React from 'react';
import type {BrowserController} from '@/renderer/browser-controller';
import {EditorTab} from '@/renderer/editor-tab';
import {useFileMenu} from '@/renderer/file-menu';
import {FilePreview, FilePreviewHeader} from '@/renderer/file-preview';
import {FileSearch} from '@/renderer/file-search';
import {FileTree} from '@/renderer/file-tree';
import {Icon} from '@/renderer/icons';
import {ReviewPanel, type ReviewPanelHandle} from '@/renderer/review-panel';
import {type ChatSettings, SideChat} from '@/renderer/side-chat';
import {TabLauncher} from '@/renderer/tab-launcher';
import {Button, Loading} from '@/renderer/ui';
import {useBrowserView} from '@/renderer/use-browser';
import {type useFiles, useFilesView} from '@/renderer/use-files';
import {type useReview, useReviewView} from '@/renderer/use-review';
import {
	isBrowserTab,
	isTool,
	nextBrowserTab,
	tabLimit,
	type WorkbenchTab,
} from '@/renderer/workbench-tabs';
import type {PromptAttachment} from '@/shared/ipc';
import {
	ariaKeyboardChord,
	formatKeyboardChord,
	type KeyboardBindings,
} from '@/shared/keyboard';
import {reviewedPageTitle} from '@/shared/page-title';

function BrowserTab({
	id,
	controller,
	projectId,
}: {
	id: string;
	controller: BrowserController | null;
	projectId: string | null;
}) {
	const {pages} = useBrowserView(controller, projectId);
	const snapshot = pages?.get(id);
	const current =
		snapshot?.projectId === projectId && snapshot.status !== 'failed'
			? snapshot
			: null;
	const host = URL.parse(current?.url ?? '')?.hostname;
	const title = reviewedPageTitle(current?.title ?? '').replace(
		/[\u202a-\u202e\u2066-\u2069]/g,
		'',
	);
	const label = (title === current?.url ? '' : title) || host || 'browser';
	return (
		<>
			{current?.favicon ? (
				<img src={current.favicon} width={15} height={15} alt="" />
			) : (
				<Globe size={15} aria-hidden />
			)}
			<span title={label} dir="auto">
				{label}
			</span>
		</>
	);
}
function describeTab(id: WorkbenchTab) {
	const tool = TABS.find(item => item.id === id);
	if (tool) return tool;
	if (isBrowserTab(id)) return {id, label: 'browser', icon: Globe};
	if (id === 'new') return {id, label: 'New tab', icon: Plus};
	if (id.startsWith('chat:'))
		return {id, label: 'Side chat ' + id.slice(5), icon: MessageSquarePlus};
	return {
		id,
		label:
			id
				.split('/')
				.at(-1)
				?.replace(/^file:/, '') ?? id,
		icon: FileText,
	};
}

const TABS: Array<{id: WorkbenchTab; label: string; icon: LucideIcon}> = [
	{id: 'files', label: 'files', icon: Folder},
	{id: 'review', label: 'review', icon: FileDiff},
	{id: 'browser', label: 'browser', icon: Globe},
	{id: 'terminal', label: 'terminal', icon: SquareTerminal},
];

export interface WorkbenchProps {
	chatSettings: ChatSettings;
	openTabs: WorkbenchTab[];
	parentId: string | null;
	onBranch(child: string, parent: string): void;
	onCloseTab(id: WorkbenchTab): void;
	onOpenUrl(url: string): void;
	projectRoot?: string;
	onCopy(text: string): void;
	tab: WorkbenchTab;
	bindings: KeyboardBindings;
	mac: boolean;
	searchProjectId: string | null;
	searchInput: React.RefObject<HTMLInputElement | null>;
	onSearchSelect(path: string): void;
	onSearchEscape(): void;
	searchOrigin: WorkbenchTab | null;
	onSearchBlur(): void;
	onTab(tab: WorkbenchTab): void;
	files: ReturnType<typeof useFiles>;
	review: ReturnType<typeof useReview>;
	// Why attaching to the chat is unavailable right now, or null.
	attachReason: string | null;
	onAttachFile(path: string): void;
	onComment(comment: Extract<PromptAttachment, {kind: 'review-comment'}>): void;
	// Resolve to a plain message when the editor or file manager could not be used.
	onOpenEditor(path: string, line?: number): Promise<string | null>;
	onReveal(path: string): Promise<string | null>;
	// Lets the host search the open diff.
	reviewRef?: React.Ref<ReviewPanelHandle>;
	browserController: BrowserController | null;
	browser: React.ReactNode;
	terminal: React.ReactNode;
}

export function Workbench({
	chatSettings,
	parentId,
	onBranch,
	openTabs,
	onCloseTab,
	onOpenUrl,
	projectRoot,
	onCopy,
	tab,
	bindings,
	mac,
	searchProjectId,
	searchInput,
	onSearchSelect,
	onSearchEscape,
	searchOrigin,
	onSearchBlur,
	onTab,
	files,
	review,
	attachReason,
	onAttachFile,
	onComment,
	onOpenEditor,
	onReveal,
	reviewRef,
	terminal,
	browserController,
	browser,
}: WorkbenchProps): React.ReactElement {
	const {state: filesState, rows} = useFilesView(files.controller);
	const reviewState = useReviewView(review.controller);
	const [message, setMessage] = React.useState<string | null>(null);
	const fileMenu = useFileMenu(projectRoot, onCopy, path =>
		onTab(`file:${path}`),
	);
	const editorRef = React.useRef<{save(): void}>(null);
	const [wrap, setWrap] = React.useState(false);
	const filesLayout = React.useRef<HTMLDivElement>(null);
	const previewOpen = Boolean(filesState.preview);
	React.useLayoutEffect(() => {
		if (previewOpen) {
			filesLayout.current
				?.querySelector('[role="treeitem"][aria-selected="true"]')
				?.scrollIntoView({block: 'nearest', inline: 'nearest'});
		}
	}, [previewOpen]);
	const tabs = React.useRef(new Map<WorkbenchTab, HTMLElement>());
	const availableTabs = openTabs.map(describeTab);
	const guards = React.useRef(new Map<string, () => boolean>());
	const close = (id: WorkbenchTab) => {
		if (id.startsWith('file:') && guards.current.get(id.slice(5))?.() === false)
			return;
		const restoreFocus =
			id === tab &&
			tabs.current.get(id)?.parentElement?.contains(document.activeElement);
		onCloseTab(id);
		if (restoreFocus)
			requestAnimationFrame(() => {
				if (document.activeElement !== document.body) return;
				tabList.current
					?.querySelector<HTMLElement>('.workbench-tab[aria-selected="true"]')
					?.focus();
			});
	};
	const tabList = React.useRef<HTMLDivElement>(null);
	React.useLayoutEffect(() => {
		const strip = tabList.current;
		const selected = tabs.current.get(tab)?.parentElement;
		if (!strip || !selected) return;
		const revealTab = () =>
			selected.scrollIntoView({inline: 'nearest', block: 'nearest'});
		revealTab();
		const observer = new ResizeObserver(revealTab);
		observer.observe(strip);
		observer.observe(selected);
		return () => observer.disconnect();
	}, [tab]);
	React.useEffect(() => {
		const strip = tabList.current;
		if (!strip) return;
		const scrollTabs = (event: WheelEvent) => {
			if (
				event.ctrlKey ||
				event.shiftKey ||
				event.deltaX ||
				!event.deltaY ||
				strip.scrollWidth <= strip.clientWidth
			)
				return;
			event.preventDefault();
			const direction = getComputedStyle(strip).direction === 'rtl' ? -1 : 1;
			strip.scrollLeft += direction * event.deltaY;
		};
		strip.addEventListener('wheel', scrollTabs, {passive: false});
		return () => strip.removeEventListener('wheel', scrollTabs);
	}, []);
	const moveTab = (event: React.KeyboardEvent, current: WorkbenchTab) => {
		if (event.key === 'Delete') {
			event.preventDefault();
			close(current);
			return;
		}
		const at = availableTabs.findIndex(item => item.id === current);
		const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
		const next =
			event.key === (rtl ? 'ArrowLeft' : 'ArrowRight')
				? availableTabs[(at + 1) % availableTabs.length]
				: event.key === (rtl ? 'ArrowRight' : 'ArrowLeft')
					? availableTabs[
							(at + availableTabs.length - 1) % availableTabs.length
						]
					: event.key === 'Home'
						? availableTabs[0]
						: event.key === 'End'
							? availableTabs[availableTabs.length - 1]
							: undefined;
		if (!next) return;
		event.preventDefault();
		onTab(next.id);
		tabs.current.get(next.id)?.focus();
	};
	const fileAction = React.useRef(0);
	const activePath =
		tab === 'files'
			? filesState.preview?.path
			: tab === 'review'
				? reviewState.selected?.path
				: undefined;
	// biome-ignore lint/correctness/useExhaustiveDependencies: changing views invalidates outstanding file actions
	React.useLayoutEffect(() => {
		fileAction.current++;
		setMessage(null);
	}, [searchProjectId, tab, activePath]);
	const report = async (action: Promise<string | null>) => {
		const request = ++fileAction.current;
		setMessage(null);
		const result = await action;
		if (request === fileAction.current) setMessage(result);
	};
	const editor = (path: string, line?: number) =>
		report(onOpenEditor(path, line));
	const reveal = (path: string) => report(onReveal(path));
	const refresh = (
		<Button
			onClick={() => {
				files.refresh();
				review.refresh();
			}}
			aria-label="refresh"
			className="workbench-refresh"
			title="list the open folders and the changes again"
		>
			<Icon name="reload" size={15} />
		</Button>
	);
	return (
		<div
			className="workbench"
			onContextMenu={fileMenu.onContextMenu}
			onKeyDown={fileMenu.onKeyDown}
		>
			<div className="workbench-bar">
				<div
					ref={tabList}
					className="workbench-tabs"
					role="tablist"
					aria-label="project panels"
				>
					{availableTabs.map(item => (
						<div
							className="workbench-tab-wrap"
							key={item.id}
							data-active={tab === item.id}
							role="presentation"
						>
							<button
								ref={node => {
									if (node) tabs.current.set(item.id, node);
									else tabs.current.delete(item.id);
								}}
								type="button"
								role="tab"
								id={`workbench-tab-${encodeURIComponent(item.id)}`}
								aria-selected={tab === item.id}
								aria-controls={`workbench-panel-${isBrowserTab(item.id) ? 'browser' : encodeURIComponent(item.id)}`}
								tabIndex={tab === item.id ? 0 : -1}
								data-region-focus-target={tab === item.id ? '' : undefined}
								className="workbench-tab"
								aria-label={isBrowserTab(item.id) ? undefined : item.label}
								data-file-path={
									item.id.startsWith('file:') ? item.id.slice(5) : undefined
								}
								title={
									isTool(item.id)
										? `Toggle ${item.label} (${formatKeyboardChord(bindings[item.id], mac)})`
										: item.id.startsWith('file:')
											? item.id.slice(5)
											: item.label
								}
								aria-keyshortcuts={
									tab === item.id || !isTool(item.id)
										? undefined
										: ariaKeyboardChord(bindings[item.id], mac)
								}
								onAuxClick={event => {
									if (event.button === 1) close(item.id);
								}}
								onClick={() => onTab(item.id)}
								onKeyDown={event => moveTab(event, item.id)}
							>
								{isBrowserTab(item.id) ? (
									<BrowserTab
										id={item.id}
										controller={browserController}
										projectId={searchProjectId}
									/>
								) : (
									<>
										<item.icon size={15} aria-hidden="true" />
										<span>{item.label}</span>
									</>
								)}
							</button>
							<button
								type="button"
								className="tab-close"
								tabIndex={-1}
								aria-label={`Close ${item.label} tab`}
								onClick={() => close(item.id)}
							>
								<X size={13} />
							</button>
						</div>
					))}
				</div>
				{tab !== 'new' && (
					<button
						type="button"
						className="tab-add"
						aria-label="New tab"
						title="New tab"
						disabled={openTabs.length >= tabLimit}
						onClick={() => onTab('new')}
					>
						<Plus size={17} />
					</button>
				)}
				{tab === 'review' && !reviewState.value?.available && refresh}
			</div>
			{fileMenu.menu}
			{tab === 'new' && (
				<div
					className="workbench-panel launcher-panel"
					id="workbench-panel-new"
					role="tabpanel"
					aria-labelledby="workbench-tab-new"
				>
					<TabLauncher
						projectId={searchProjectId}
						onTab={id =>
							onTab(id === 'browser' ? nextBrowserTab(openTabs) : id)
						}
						onOpenUrl={onOpenUrl}
						chatNumber={
							1 +
							Math.max(
								0,
								...openTabs
									.filter(id => id.startsWith('chat:'))
									.map(id => Number(id.slice(5))),
							)
						}
					/>
				</div>
			)}
			{searchProjectId &&
				openTabs
					.filter(id => id.startsWith('file:') || id.startsWith('chat:'))
					.map(id => (
						<div
							key={id}
							className="workbench-panel extra-panel"
							id={`workbench-panel-${encodeURIComponent(id)}`}
							role="tabpanel"
							aria-labelledby={`workbench-tab-${encodeURIComponent(id)}`}
							hidden={tab !== id}
						>
							{id.startsWith('chat:') ? (
								<SideChat
									settings={chatSettings}
									parentId={parentId}
									onBranch={onBranch}
									projectId={searchProjectId}
									active={tab === id}
									onCopy={onCopy}
								/>
							) : (
								<EditorTab
									projectId={searchProjectId}
									path={id.slice(5)}
									guards={guards.current}
									attachReason={attachReason}
									onAttach={onAttachFile}
									onOpenEditor={editor}
									onReveal={reveal}
									onClose={() => close(id)}
								/>
							)}
						</div>
					))}
			{tab === 'files' && filesState.watch === 'limited' && (
				<div className="file-action-message">
					<p className="files-hint" role="status">
						Automatic updates paused. The system file watch limit was reached.
					</p>
					{refresh}
				</div>
			)}
			{message && (
				<div className="file-action-message">
					<p className="files-hint" role="status">
						{message}
					</p>
					<Button
						aria-label="Dismiss file message"
						onClick={() => setMessage(null)}
					>
						<X size={14} aria-hidden="true" />
					</Button>
				</div>
			)}
			<div
				role="tabpanel"
				id="workbench-panel-files"
				aria-labelledby="workbench-tab-files"
				hidden={tab !== 'files'}
				className="workbench-panel"
			>
				{openTabs.includes('files') && (
					<div
						ref={filesLayout}
						className="files-layout"
						data-preview={previewOpen}
					>
						{filesState.preview && (
							<FilePreviewHeader
								wrap={wrap}
								onWrap={() => setWrap(value => !value)}
								onSave={() => editorRef.current?.save()}
								preview={filesState.preview}
								attachReason={attachReason}
								onAttach={onAttachFile}
								onOpenEditor={(path, line) => void editor(path, line)}
								onReveal={path => void reveal(path)}
								onClose={() => {
									const row = filesLayout.current?.querySelector<HTMLElement>(
										'[role="treeitem"][aria-selected="true"]',
									);
									const target = row?.checkVisibility()
										? row
										: searchInput.current;
									target?.focus();
									files.closePreview();
								}}
							/>
						)}

						<FileSearch
							key={searchProjectId}
							projectId={searchProjectId}
							inputRef={searchInput}
							onSelect={onSearchSelect}
							onEscape={onSearchEscape}
							onBlur={onSearchBlur}
						>
							{filesState.directories['']?.status === 'loading' &&
								!filesState.directories[''].listing && (
									<Loading>reading the project…</Loading>
								)}
							{filesState.directories['']?.status === 'error' &&
								!filesState.directories[''].listing && (
									<p role="alert">{filesState.directories[''].error}</p>
								)}
							<FileTree
								rows={rows}
								selected={filesState.selected}
								attachable={attachReason === null}
								onToggle={files.toggle}
								onOpen={files.open}
								onNewTab={path => onTab(`file:${path}`)}
								onFocus={files.focus}
								onAttach={onAttachFile}
							/>
						</FileSearch>
						{filesState.preview && (
							<FilePreview
								editorRef={editorRef}
								wrap={wrap}
								preview={filesState.preview}
								attachReason={attachReason}
								onDirty={files.edit}
								onSave={text => void files.save(text)}
							/>
						)}
					</div>
				)}
			</div>
			<div
				role="tabpanel"
				id="workbench-panel-review"
				aria-labelledby="workbench-tab-review"
				hidden={tab !== 'review'}
				className="workbench-panel workbench-panel--review"
			>
				{(tab === 'review' || searchOrigin === 'review') && (
					<ReviewPanel
						ref={reviewRef}
						state={reviewState}
						scrollPositions={review.scrollPositions}
						interactions={review.interactions}
						onInteraction={review.setInteraction}
						commentReason={attachReason}
						onFilter={review.setFilter}
						onView={review.setView}
						onShow={review.show}
						onClear={review.clear}
						onRefresh={review.refresh}
						onComment={onComment}
						onOpenEditor={(path, line) => void editor(path, line)}
					/>
				)}
			</div>
			<div
				role="tabpanel"
				id="workbench-panel-browser"
				aria-label="browser"
				hidden={!isBrowserTab(tab)}
				className="workbench-panel workbench-panel--browser"
			>
				{(isBrowserTab(tab) || isBrowserTab(searchOrigin)) && browser}
			</div>
			<div
				role="tabpanel"
				id="workbench-panel-terminal"
				aria-labelledby="workbench-tab-terminal"
				hidden={tab !== 'terminal'}
				className="workbench-panel workbench-panel--terminal"
			>
				{terminal}
			</div>
		</div>
	);
}
