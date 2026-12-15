import {FileDiff, Folder, Globe, type LucideIcon} from 'lucide-react';
import * as React from 'react';
import {FilePreview, FilePreviewHeader} from '@/renderer/file-preview';
import {FileSearch} from '@/renderer/file-search';
import {FileTree} from '@/renderer/file-tree';
import {Icon} from '@/renderer/icons';
import {keyHint} from '@/renderer/overlay-model';
import {ReviewPanel, type ReviewPanelHandle} from '@/renderer/review-panel';
import {Button, Loading} from '@/renderer/ui';
import {type useFiles, useFilesView} from '@/renderer/use-files';
import {type useReview, useReviewView} from '@/renderer/use-review';
import type {PromptAttachment} from '@/shared/ipc';
import {
	ariaKeyboardChord,
	formatKeyboardChord,
	type KeyboardBindings,
} from '@/shared/keyboard';

export type WorkbenchTab = 'files' | 'review' | 'browser';

const TABS: Array<{id: WorkbenchTab; label: string; icon: LucideIcon}> = [
	{id: 'files', label: 'files', icon: Folder},
	{id: 'review', label: 'review', icon: FileDiff},
	{id: 'browser', label: 'browser', icon: Globe},
];

export interface WorkbenchProps {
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
	browser: React.ReactNode;
}

export function Workbench({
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
	browser,
}: WorkbenchProps): React.ReactElement {
	const {state: filesState, rows} = useFilesView(files.controller);
	const reviewState = useReviewView(review.controller);
	const [message, setMessage] = React.useState<string | null>(null);
	const filesLayout = React.useRef<HTMLDivElement>(null);
	const tabs = React.useRef(new Map<WorkbenchTab, HTMLElement>());
	const availableTabs = searchProjectId
		? TABS
		: TABS.filter(item => item.id === 'browser');
	const moveTab = (event: React.KeyboardEvent, current: WorkbenchTab) => {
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
	const editor = async (path: string, line?: number) =>
		setMessage(await onOpenEditor(path, line));
	const reveal = async (path: string) => setMessage(await onReveal(path));
	return (
		<div className="workbench">
			<div className="workbench-bar">
				<div
					className="workbench-tabs"
					role="tablist"
					aria-label="project panels"
				>
					{availableTabs.map(item => (
						<button
							key={item.id}
							ref={node => {
								if (node) tabs.current.set(item.id, node);
								else tabs.current.delete(item.id);
							}}
							type="button"
							role="tab"
							id={`workbench-tab-${item.id}`}
							aria-selected={tab === item.id}
							aria-controls={`workbench-panel-${item.id}`}
							tabIndex={tab === item.id ? 0 : -1}
							data-region-focus-target={tab === item.id ? '' : undefined}
							className="workbench-tab"
							title={`Toggle ${item.label} (${formatKeyboardChord(bindings[item.id], mac)})`}
							aria-keyshortcuts={
								tab === item.id
									? undefined
									: ariaKeyboardChord(bindings[item.id], mac)
							}
							onClick={() => onTab(item.id)}
							onKeyDown={event => moveTab(event, item.id)}
						>
							<item.icon size={15} aria-hidden="true" />
							{item.label}
						</button>
					))}
				</div>
				{(tab === 'files' ||
					(tab === 'review' && !reviewState.value?.available)) && (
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
				)}
			</div>
			{filesState.watch === 'limited' && (
				<p className="files-hint" role="status">
					this system ran out of file watches, so changes outside the app do not
					appear on their own. use refresh to update.
				</p>
			)}
			{message && (
				<p className="files-hint" role="status">
					{message}
				</p>
			)}
			<div
				role="tabpanel"
				id="workbench-panel-files"
				aria-labelledby="workbench-tab-files"
				hidden={tab !== 'files'}
				className="workbench-panel"
			>
				{tab === 'files' && (
					<div
						ref={filesLayout}
						className="files-layout"
						data-preview={Boolean(filesState.preview)}
					>
						{filesState.preview && (
							<FilePreviewHeader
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
							<details className="files-shortcuts files-hint">
								<summary>tree shortcuts</summary>
								{keyHint(
									'↑↓ move · → expand · ← collapse · ↵ open · ⇧↵ attach to chat',
								)}
							</details>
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
								onFocus={files.focus}
								onAttach={onAttachFile}
							/>
						</FileSearch>
						{filesState.preview && (
							<FilePreview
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
				aria-labelledby="workbench-tab-browser"
				hidden={tab !== 'browser'}
				className="workbench-panel workbench-panel--browser"
			>
				{(tab === 'browser' || searchOrigin === 'browser') && browser}
			</div>
		</div>
	);
}
