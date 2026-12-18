import {
	ExternalLink,
	GitBranch,
	Keyboard,
	RotateCw,
	Search,
} from 'lucide-react';
import * as React from 'react';
import {
	type DiffFindTarget,
	type DiffMatch,
	findDiffMatches,
	groupDiffMatches,
	sliceRowHighlights,
} from '@/renderer/diff-find';
import {
	type DiffRow,
	diffKey,
	diffRowForLine,
	parseDiff,
	selectLines,
} from '@/renderer/diff-parse';
import {
	DIFF_ROW_HEIGHT,
	diffRowKey,
	diffWindow,
	MAX_DIFF_ROWS,
	mountedDiffRows,
	scrollTopForRow,
} from '@/renderer/diff-virtual';
import {Dropdown} from '@/renderer/dropdown';
import {FileTypeIcon} from '@/renderer/file-type-icon';
import {FindBar} from '@/renderer/find-bar';
import {
	closeFind,
	diffScopeLabel,
	initialFindState,
	openFind,
	reconcileFindMatches,
	setFindQuery,
	stepFind,
} from '@/renderer/find-model';
import {GitActions, GitSelection} from '@/renderer/git-actions';
import {keyHint} from '@/renderer/overlay-model';
import {
	defaultSide,
	describeEntry,
	type ReviewFilter,
	type ReviewState,
	type ReviewView,
	visibleEntries,
} from '@/renderer/review-controller';
import {
	interactionFor,
	interactionKey,
	type ReviewInteraction,
	type ReviewInteractions,
	reviewSelectionReason,
} from '@/renderer/review-interaction';
import {Button, Loading} from '@/renderer/ui';
import type {ReviewScrollPositions} from '@/renderer/use-review';
import {displayName} from '@/shared/files';
import type {PromptAttachment} from '@/shared/ipc';
import type {ReviewDiff, ReviewEntry} from '@/shared/review';

const FILTERS: Array<{id: ReviewFilter; label: string}> = [
	{id: 'all', label: 'all changes'},
	{id: 'staged', label: 'staged'},
	{id: 'unstaged', label: 'unstaged'},
	{id: 'touched', label: 'touched this turn'},
];

const KIND_WORDS: Record<DiffRow['kind'], string> = {
	add: 'added',
	remove: 'removed',
	context: 'unchanged',
	file: 'header',
	hunk: 'section',
	note: 'note',
};

type CommentAttachment = Extract<PromptAttachment, {kind: 'review-comment'}>;

// Find state is memory-only and resets with the diff it searches.
const closedFind = initialFindState<DiffFindTarget>();

interface DiffFindHandle {
	open(opener: HTMLElement | null): void;
}

export interface ReviewPanelHandle {
	openFind(opener?: HTMLElement | null): void;
	hasOpenDiff(): boolean;
}

function focusInDiff(root: HTMLElement | null): boolean {
	const active = document.activeElement;
	return !active || active === document.body || Boolean(root?.contains(active));
}

function findHighlights(
	text: string,
	hits: readonly DiffMatch[],
	activeId: string | null,
): React.ReactNode[] {
	return sliceRowHighlights(text, hits, activeId).map((piece, index) => {
		if (piece.match === 'none') return piece.text;
		return (
			<mark
				key={index}
				className={
					piece.match === 'active' ? 'find-hit find-hit--active' : 'find-hit'
				}
			>
				{piece.text}
			</mark>
		);
	});
}

function DiffView({
	diff,
	projectId,
	running,
	loading,
	agent,
	commentReason,
	scrollPositions,
	scrollKey,
	interaction,
	onInteraction,
	onComment,
	onOpenEditor,
	findRef,
	targetLine,
}: {
	diff: Extract<ReviewDiff, {kind: 'text'}>;
	projectId: string | null;
	running: boolean;
	loading: boolean;
	agent: boolean;
	commentReason: string | null;
	scrollPositions: ReviewScrollPositions;
	scrollKey: string;
	interaction: ReviewInteraction;
	onInteraction(next: ReviewInteraction): void;
	onComment(comment: CommentAttachment): void;
	onOpenEditor(path: string, line?: number): void;
	findRef: React.Ref<DiffFindHandle>;
	targetLine?: {line: number; revision: number} | null;
}): React.ReactElement {
	const rows = React.useMemo(() => parseDiff(diff.diff), [diff.diff]);
	const shown = React.useMemo(() => rows.slice(0, MAX_DIFF_ROWS), [rows]);
	const fingerprint = diff.selectionId ?? diff.diff;
	const {cursor, comment} = interaction;
	const diffRoot = React.useRef<HTMLDivElement | null>(null);
	const scroller = React.useRef<HTMLDivElement | null>(null);
	const [window, setWindow] = React.useState(() =>
		diffWindow(shown.length, 0, 0),
	);
	const [viewportHeight, setViewportHeight] = React.useState(0);
	const [contentWidth, setContentWidth] = React.useState<{
		fingerprint: string;
		width: number;
	}>({fingerprint: '', width: 0});
	const nodes = React.useRef(new Map<number, HTMLElement>());
	const pending = React.useRef<number | null>(null);
	const findInput = React.useRef<HTMLInputElement | null>(null);
	const findOpener = React.useRef<HTMLElement | null>(null);
	const pendingHorizontalReveal = React.useRef<string | null>(null);
	const [findFocusRequest, setFindFocusRequest] = React.useState(0);
	const [findFingerprint, setFindFingerprint] = React.useState(fingerprint);
	const [find, setFind] = React.useState(closedFind);
	const [showKeys, setShowKeys] = React.useState(false);
	const keysId = React.useId();
	if (findFingerprint !== fingerprint) {
		setFindFingerprint(fingerprint);
		// A refresh of the same file keeps an open find bar and searches the new rows.
		setFind(current =>
			current.open
				? reconcileFindMatches(
						current,
						findDiffMatches(rows, current.query).matches,
					)
				: closedFind,
		);
	}
	const hitsByRow = React.useMemo(
		() => groupDiffMatches(find.matches),
		[find.matches],
	);
	const activeMatch =
		find.activeIndex >= 0 ? find.matches[find.activeIndex] : undefined;
	const activeRow = activeMatch?.target.rowIndex;
	// Keep Git's row indices for selection, Find and the truncation boundary.
	// Header-only changes (for example a mode change) are content in their own right.
	const firstBody = React.useMemo(
		() => shown.findIndex(row => row.kind !== 'file' && row.kind !== 'hunk'),
		[shown],
	);
	const headerCount = Math.max(0, firstBody);
	const source = React.useRef<HTMLDetailsElement | null>(null);
	const openedForFind = React.useRef(false);
	const sourceRows = React.useMemo(
		() => shown.slice(0, headerCount),
		[shown, headerCount],
	);
	const scopeLabel = diffScopeLabel(rows.length, MAX_DIFF_ROWS);
	const hiddenRowCount = rows.length - shown.length;
	const updateWindow = React.useCallback(
		(top: number, height: number) => {
			const next = diffWindow(
				shown.length,
				top + headerCount * DIFF_ROW_HEIGHT,
				height,
			);
			setWindow(current =>
				next.start === current.start &&
				next.end === current.end &&
				next.totalHeight === current.totalHeight
					? current
					: next,
			);
		},
		[shown.length, headerCount],
	);
	React.useLayoutEffect(() => {
		const element = scroller.current;
		if (!element) return;
		const measure = () => {
			setViewportHeight(current =>
				current === element.clientHeight ? current : element.clientHeight,
			);
			updateWindow(element.scrollTop, element.clientHeight);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [updateWindow]);
	React.useLayoutEffect(() => {
		const element = scroller.current;
		if (!element) return;
		let disposed = false;
		const measure = () => {
			if (disposed) return;
			const style = getComputedStyle(element);
			const context = document.createElement('canvas').getContext('2d');
			if (!context) {
				setContentWidth(current =>
					current.fingerprint === fingerprint && current.width === 0
						? current
						: {fingerprint, width: 0},
				);
				return;
			}
			context.font = `${style.fontSize} ${style.fontFamily}`;
			const gutter = context.measureText('0'.repeat(12)).width + 36;
			let width = 0;
			for (const row of shown)
				width = Math.max(
					width,
					context.measureText(row.text.replace(/\t/gu, '        ')).width,
				);
			const nextWidth = Math.ceil(width + gutter);
			setContentWidth(current =>
				current.fingerprint === fingerprint && current.width === nextWidth
					? current
					: {fingerprint, width: nextWidth},
			);
		};
		measure();
		void document.fonts.ready.then(measure);
		return () => {
			disposed = true;
		};
	}, [shown, fingerprint]);
	const activeCursor =
		cursor && interaction.cursorFingerprint === fingerprint ? cursor : null;
	const [focused, setFocused] = React.useState<{
		fingerprint: string;
		index: number | null;
	}>({fingerprint, index: null});
	const focusedIndex =
		focused.fingerprint === fingerprint ? focused.index : null;
	const setFocusedIndex = React.useCallback(
		(index: number | null) => setFocused({fingerprint, index}),
		[fingerprint],
	);
	React.useLayoutEffect(() => {
		if (pending.current === null) return;
		nodes.current.get(pending.current)?.focus();
		pending.current = null;
	});
	const anchor = activeCursor?.anchor;
	const cursorIndex = activeCursor?.cursor;
	const selection = React.useMemo(
		() =>
			anchor !== undefined && cursorIndex !== undefined
				? selectLines(shown, anchor, cursorIndex)
				: null,
		[shown, anchor, cursorIndex],
	);
	const selectionReason = selection ? reviewSelectionReason(selection) : null;
	const low = activeCursor
		? Math.min(activeCursor.anchor, activeCursor.cursor)
		: -1;
	const high = activeCursor
		? Math.max(activeCursor.anchor, activeCursor.cursor)
		: -1;
	const selectedRows = React.useMemo(
		() => (low >= 0 ? shown.slice(low, high + 1) : []),
		[shown, low, high],
	);
	const changedLines = selectedRows.some(
		row => row.kind === 'add' || row.kind === 'remove',
	);
	const multipleHunks = selectedRows.some(row => row.kind === 'hunk');
	const first = shown.findIndex(row => row.selectable);
	const tabbable = activeCursor?.cursor ?? focusedIndex ?? first;
	const side = diff.staged ? 'staged' : 'unstaged';
	const label = agent ? 'agent changes' : side;
	const described = agent ? 'agent changes' : `${side} changes`;
	const scrollToRow = React.useCallback(
		(index: number, alignment: 'nearest' | 'center' = 'nearest') => {
			const element = scroller.current;
			if (!element) return;
			const top = scrollTopForRow(
				index - headerCount,
				element.scrollTop,
				element.clientHeight,
				shown.length - headerCount,
				alignment,
			);
			if (top !== element.scrollTop) element.scrollTop = top;
			updateWindow(top, element.clientHeight);
		},
		[shown.length, headerCount, updateWindow],
	);
	const focusRow = (index: number) => {
		pending.current = index;
		scrollToRow(index);
	};
	const targetRow =
		targetLine && !loading ? diffRowForLine(shown, targetLine.line) : -1;
	const missingTargetLine =
		targetLine && !loading && targetRow < 0 ? targetLine.line : null;
	const navigatedRevision = React.useRef<number | null>(null);
	React.useLayoutEffect(() => {
		const element = scroller.current;
		if (!element || contentWidth.fingerprint !== fingerprint) return;
		const saved = scrollPositions.get(scrollKey);
		const matches = saved?.fingerprint === fingerprint;
		element.scrollTop = matches ? saved.top : 0;
		element.scrollLeft = matches ? saved.left : 0;
		navigatedRevision.current = matches ? saved.targetRevision : null;
		updateWindow(element.scrollTop, element.clientHeight);
		return () => {
			scrollPositions.delete(scrollKey);
			scrollPositions.set(scrollKey, {
				fingerprint,
				top: element.scrollTop,
				left: element.scrollLeft,
				targetRevision: navigatedRevision.current,
			});
			// Bound the number of exact diff texts retained for stale-position checks.
			const oldest = scrollPositions.keys().next();
			if (scrollPositions.size > 12 && !oldest.done)
				scrollPositions.delete(oldest.value);
		};
	}, [
		contentWidth.fingerprint,
		fingerprint,
		scrollPositions,
		scrollKey,
		updateWindow,
	]);

	const showFind = React.useCallback(
		(opener: HTMLElement | null) => {
			if (!find.open) {
				findOpener.current = opener;
				setFind(current =>
					reconcileFindMatches(
						openFind(current),
						findDiffMatches(rows, current.query).matches,
					),
				);
			}
			setFindFocusRequest(count => count + 1);
		},
		[find.open, rows],
	);
	const hideFind = React.useCallback(() => {
		if (!find.open) return;
		setFind(current => closeFind(current));
		const fallback = nodes.current.get(tabbable) ?? scroller.current;
		const opener = findOpener.current;
		if (focusInDiff(diffRoot.current)) {
			const target =
				opener?.isConnected && !opener.matches(':disabled') ? opener : fallback;
			if (target?.matches('.diff-row')) {
				target.scrollIntoView({block: 'nearest', inline: 'nearest'});
			}
			target?.focus({preventScroll: true});
		}
	}, [find.open, tabbable]);
	const changeFindQuery = React.useCallback(
		(query: string) => {
			setFind(current =>
				query === current.query
					? current
					: reconcileFindMatches(
							setFindQuery(current, query),
							findDiffMatches(rows, query).matches,
						),
			);
		},
		[rows],
	);
	const moveFind = React.useCallback((delta: 1 | -1) => {
		setFind(current => stepFind(current, delta));
	}, []);
	React.useImperativeHandle(
		findRef,
		() => ({
			open: showFind,
		}),
		[showFind],
	);
	React.useLayoutEffect(() => {
		if (findFocusRequest === 0) return;
		findInput.current?.focus();
		findInput.current?.select();
	}, [findFocusRequest]);
	React.useLayoutEffect(() => {
		const disclosure = source.current;
		if (
			activeMatch &&
			activeMatch.target.rowIndex < headerCount &&
			disclosure
		) {
			pendingHorizontalReveal.current = null;
			if (!disclosure.open) {
				openedForFind.current = true;
				disclosure.open = true;
			}
			disclosure.querySelector('.find-hit--active')?.scrollIntoView({
				block: 'nearest',
				inline: 'nearest',
			});
			return;
		}
		if (openedForFind.current) {
			if (disclosure) disclosure.open = false;
			openedForFind.current = false;
		}
		if (!activeMatch) {
			pendingHorizontalReveal.current = null;
			return;
		}
		pendingHorizontalReveal.current = activeMatch.id;
		scrollToRow(activeMatch.target.rowIndex);
	}, [activeMatch, headerCount, scrollToRow]);
	// Runs once per active-match navigation after the target row mounts, so
	// manual horizontal panning is never undone by vertical scrolling.
	// biome-ignore lint/correctness/useExhaustiveDependencies: window changes mount the target row
	React.useLayoutEffect(() => {
		if (!activeMatch || pendingHorizontalReveal.current !== activeMatch.id)
			return;
		const element = scroller.current;
		if (!element) return;
		const mark = element.querySelector<HTMLElement>(
			'[data-find-active="true"] mark.find-hit--active',
		);
		if (!mark) return;
		pendingHorizontalReveal.current = null;
		const markRect = mark.getBoundingClientRect();
		const viewRect = element.getBoundingClientRect();
		if (
			markRect.width > 0 &&
			(markRect.left < viewRect.left || markRect.right > viewRect.right)
		) {
			const delta =
				markRect.left - viewRect.left - (viewRect.width - markRect.width) / 2;
			element.scrollLeft = Math.max(0, element.scrollLeft + delta);
		}
	}, [activeMatch, window.start, window.end]);
	// Runs after Find scrolling and width measurement so an explicit transcript
	// jump is not overridden by an open Find match or clipped by a new scrollbar.
	React.useLayoutEffect(() => {
		if (
			!targetLine ||
			loading ||
			targetLine.revision === navigatedRevision.current
		)
			return;
		if (targetRow < 0) {
			navigatedRevision.current = targetLine.revision;
			return;
		}
		const element = scroller.current;
		if (
			!element ||
			viewportHeight <= 0 ||
			element.clientHeight <= 0 ||
			contentWidth.fingerprint !== fingerprint
		)
			return;
		navigatedRevision.current = targetLine.revision;
		pendingHorizontalReveal.current = null;
		setFocusedIndex(targetRow);
		scrollToRow(targetRow, 'center');
	}, [
		targetLine,
		loading,
		targetRow,
		viewportHeight,
		contentWidth.fingerprint,
		fingerprint,
		scrollToRow,
		setFocusedIndex,
	]);
	const orderedMounted = mountedDiffRows(
		window,
		activeCursor?.cursor,
		focusedIndex,
		tabbable,
		activeRow,
	);
	return (
		<div ref={diffRoot} className="diff-view">
			<FindBar
				open={find.open}
				query={find.query}
				activeIndex={find.activeIndex}
				total={find.matches.length}
				scopeLabel={scopeLabel}
				hostLabel={`find in ${described} in ${displayName(diff.path)}`}
				inputRef={findInput}
				onQueryChange={changeFindQuery}
				onNext={() => moveFind(1)}
				onPrevious={() => moveFind(-1)}
				onClose={hideFind}
			/>
			<header className="diff-header">
				{headerCount > 0 ? (
					<details ref={source} className="diff-source">
						<summary
							onClick={() => {
								openedForFind.current = false;
							}}
						>
							{label} source
						</summary>
						<pre>
							{sourceRows.map((row, index) => {
								const hits = hitsByRow.get(index);
								return (
									<React.Fragment key={diffRowKey(index)}>
										{index > 0 && '\n'}
										{hits
											? findHighlights(row.text, hits, find.activeId)
											: row.text}
									</React.Fragment>
								);
							})}
						</pre>
					</details>
				) : (
					<span className="diff-side">{label}</span>
				)}
				<Button
					className="find-open review-tool"
					aria-label="find"
					onClick={event => showFind(event.currentTarget)}
					title="find in this diff"
				>
					<Search size={15} aria-hidden="true" />
				</Button>
				<Button
					className="review-tool"
					aria-label="diff shortcuts"
					title="diff shortcuts"
					aria-controls={keysId}
					aria-expanded={showKeys}
					onClick={() => setShowKeys(open => !open)}
				>
					<Keyboard size={15} aria-hidden="true" />
				</Button>
				<Button
					onClick={() =>
						onOpenEditor(diff.path, selection?.startLine ?? targetLine?.line)
					}
					className="review-tool"
					aria-label="open in editor"
					title="open this file in your editor"
				>
					<ExternalLink size={15} aria-hidden="true" />
				</Button>
			</header>
			{missingTargetLine !== null && (
				<p className="files-hint" role="status">
					line {missingTargetLine} is outside the displayed diff.
				</p>
			)}
			<p id={keysId} className="files-hint" hidden={!showKeys}>
				{keyHint(
					'↑↓ move · ⇧↑↓ extend · click and shift-click select · esc clears',
				)}
			</p>
			<div
				ref={scroller}
				className="diff-lines"
				role="listbox"
				aria-label={`${described} in ${displayName(diff.path)}. select lines to comment on them${diff.selectionId ? ' or ' + (diff.staged ? 'unstage' : 'stage') + ' them' : ''}`}
				aria-multiselectable="true"
				onScroll={event =>
					updateWindow(
						event.currentTarget.scrollTop,
						event.currentTarget.clientHeight,
					)
				}
				onKeyDown={event => {
					if (event.altKey || event.ctrlKey || event.metaKey) return;
					if (event.key === 'Escape' && activeCursor) {
						event.preventDefault();
						event.stopPropagation();
						onInteraction({
							...interaction,
							cursor: null,
							cursorFingerprint: null,
						});
						return;
					}
					const next = diffKey(
						shown,
						activeCursor ??
							(tabbable >= 0 ? {anchor: tabbable, cursor: tabbable} : null),
						event.key,
						event.shiftKey,
					);
					if (!next) return;
					event.preventDefault();
					focusRow(next.cursor);
					onInteraction({
						...interaction,
						cursor: next,
						cursorFingerprint: fingerprint,
					});
				}}
			>
				<div
					className="diff-spacer"
					style={{
						height: (shown.length - headerCount) * DIFF_ROW_HEIGHT,
						minWidth: contentWidth.width,
					}}
				>
					{orderedMounted.map(index => {
						const row = shown[index];
						if (!row || index < headerCount) return null;
						const hits = hitsByRow.get(index);
						return (
							<div
								key={diffRowKey(index)}
								ref={node => {
									if (node) nodes.current.set(index, node);
									else nodes.current.delete(index);
								}}
								onFocus={() => setFocusedIndex(index)}
								role="option"
								aria-selected={
									row.selectable ? index >= low && index <= high : undefined
								}
								aria-disabled={row.selectable ? undefined : true}
								aria-posinset={index - headerCount + 1}
								aria-setsize={shown.length - headerCount}
								tabIndex={index === tabbable ? 0 : -1}
								data-find-active={activeRow === index ? 'true' : undefined}
								className={`diff-row diff-row--${row.kind}${
									row.selectable && index >= low && index <= high
										? ' diff-row--selected'
										: ''
								}`}
								style={{
									transform: `translateY(${(index - headerCount) * DIFF_ROW_HEIGHT}px)`,
									height: DIFF_ROW_HEIGHT,
									lineHeight: `${DIFF_ROW_HEIGHT}px`,
								}}
								onClick={event => {
									if (!row.selectable) return;
									onInteraction({
										...interaction,
										cursor:
											event.shiftKey && activeCursor
												? {anchor: activeCursor.anchor, cursor: index}
												: {anchor: index, cursor: index},
										cursorFingerprint: fingerprint,
									});
								}}
							>
								<span className="diff-no" aria-hidden="true">
									{row.oldLine ?? ''}
								</span>
								<span className="diff-no" aria-hidden="true">
									{row.newLine ?? ''}
								</span>
								<span className="diff-sign" aria-hidden="true">
									{row.kind === 'add' ? '+' : row.kind === 'remove' ? '−' : ''}
								</span>
								<span className="sr-only">
									{KIND_WORDS[row.kind]}
									{row.selectable ? ` line ${row.newLine ?? row.oldLine}` : ''}:{' '}
								</span>
								<span className="diff-text">
									{hits
										? findHighlights(row.text, hits, find.activeId)
										: row.text}
								</span>
							</div>
						);
					})}
				</div>
			</div>
			{hiddenRowCount > 0 && (
				<p className="diff-more" role="status">
					{hiddenRowCount.toLocaleString('en')} more{' '}
					{hiddenRowCount === 1 ? 'line' : 'lines'} not shown. open the file in
					an editor to see more.
				</p>
			)}
			{selection && (
				<form
					className="review-comment"
					aria-label="review comment"
					onSubmit={event => {
						event.preventDefault();
						const text = comment.trim();
						if (!text || commentReason || selectionReason) return;
						onComment({
							kind: 'review-comment',
							path: diff.path,
							startLine: selection.startLine,
							endLine: selection.endLine,
							side,
							comment: text,
							excerpt: selection.excerpt,
						});
						onInteraction({
							comment: '',
							cursor: null,
							cursorFingerprint: null,
						});
					}}
				>
					<label>
						<span className="review-comment-label">
							comment on {displayName(diff.path)}, line
							{selection.startLine === selection.endLine
								? ` ${selection.startLine}`
								: `s ${selection.startLine} to ${selection.endLine}`}
						</span>
						<textarea
							value={comment}
							rows={3}
							maxLength={4000}
							onChange={event =>
								onInteraction({...interaction, comment: event.target.value})
							}
						/>
					</label>
					{commentReason && <p className="files-hint">{commentReason}</p>}
					{selectionReason && (
						<p className="files-hint" role="alert">
							{selectionReason}
						</p>
					)}
					{changedLines && agent && (
						<p className="files-hint">
							Choose <strong>every change</strong> to stage lines from the Git
							diff.
						</p>
					)}
					{changedLines && diff.selectionId && multipleHunks && (
						<p className="files-hint">
							Select lines in a single hunk to stage or unstage them.
						</p>
					)}
					<div className="review-comment-actions">
						<Button
							type="submit"
							disabled={
								!comment.trim() ||
								commentReason !== null ||
								selectionReason !== null
							}
						>
							add to next message
						</Button>
						{projectId &&
							!agent &&
							diff.selectionId &&
							changedLines &&
							!multipleHunks && (
								<GitSelection
									key={`${diff.selectionId}:${low}:${high}`}
									disabled={loading || running}
									request={{
										projectId,
										path: diff.path,
										action: diff.staged ? 'unstageSelection' : 'stageSelection',
										selectionId: diff.selectionId,
										first: low,
										last: high,
									}}
								/>
							)}
						<Button
							onClick={() =>
								onInteraction({
									...interaction,
									cursor: null,
									cursorFingerprint: null,
								})
							}
						>
							clear selection
						</Button>
					</div>
				</form>
			)}
		</div>
	);
}

export function ReviewPanel({
	ref,
	state,
	commentReason,
	onFilter,
	onView,
	onShow,
	onClear,
	onRefresh,
	onComment,
	onOpenEditor,
	scrollPositions,
	interactions,
	onInteraction,
}: {
	ref?: React.Ref<ReviewPanelHandle>;
	state: ReviewState;
	commentReason: string | null;
	onFilter(filter: ReviewFilter): void;
	onView(view: ReviewView): void;
	onShow(path: string, staged: boolean): void;
	onClear(): void;
	onRefresh(): void;
	onComment(comment: CommentAttachment): void;
	onOpenEditor(path: string, line?: number): void;
	scrollPositions: ReviewScrollPositions;
	interactions: ReviewInteractions;
	onInteraction(
		identity: Parameters<typeof interactionKey>[0],
		next: ReviewInteraction,
	): void;
}): React.ReactElement {
	const diffFind = React.useRef<DiffFindHandle | null>(null);
	React.useImperativeHandle(
		ref,
		() => ({
			openFind: (opener?: HTMLElement | null) =>
				diffFind.current?.open(opener ?? null),
			hasOpenDiff: () => diffFind.current !== null,
		}),
		[],
	);
	const {value} = state;
	if (!value)
		return state.status === 'error' ? (
			<p role="alert">{state.error}</p>
		) : (
			<Loading>reading the repository…</Loading>
		);
	if (!value.available)
		return (
			<div className="review-unavailable" role="status">
				<GitBranch aria-hidden="true" size={22} />
				<strong>Review unavailable</strong>
				<p className="files-hint">{value.reason}</p>
			</div>
		);
	const entries = visibleEntries(value, state.filter);
	const totals = {added: 0, removed: 0};
	for (const entry of entries) {
		const counts =
			state.filter === 'staged'
				? entry.stagedCounts
				: state.filter === 'unstaged'
					? entry.unstagedCounts
					: entry.staged !== 'none' && entry.unstaged !== 'none'
						? entry.netCounts
						: (entry.stagedCounts ?? entry.unstagedCounts);
		if (counts) {
			totals.added += counts.added;
			totals.removed += counts.removed;
		}
	}
	const selected = state.selected;
	const current: ReviewEntry | undefined = selected
		? visibleEntries(value, 'all').find(entry => entry.path === selected.path)
		: undefined;
	const agentView = state.diff?.source === 'agent';
	const interactionIdentity =
		state.diff?.value?.kind === 'text'
			? {
					projectId: state.projectId,
					path: state.diff.value.path,
					staged: state.diff.value.staged,
					agent: agentView,
				}
			: null;
	const offerView =
		!selected?.staged &&
		current?.touched === true &&
		value.agentChanges.enabled;
	const both =
		!agentView &&
		state.filter !== 'staged' &&
		state.filter !== 'unstaged' &&
		current !== undefined &&
		current.staged !== 'none' &&
		(current.unstaged !== 'none' || current.untracked);
	const turn = value.turn;
	const selectedDiff = selected && (
		<section id="selected-file-diff" className="review-diff" aria-label="diff">
			{offerView && (
				<div
					className="review-sides"
					role="group"
					aria-label="how much of this file to show"
				>
					<Button
						aria-pressed={state.view === 'agent'}
						onClick={() => onView('agent')}
					>
						agent changes
					</Button>
					<Button
						aria-pressed={state.view === 'all'}
						onClick={() => onView('all')}
					>
						every change
					</Button>
				</div>
			)}
			{state.view === 'agent' && state.diff?.note && (
				<p className="files-hint" role="status">
					{state.diff.note}
				</p>
			)}
			{both && (
				<div
					className="review-sides"
					role="group"
					aria-label="which changes to show"
				>
					<Button
						aria-pressed={!selected.staged}
						onClick={() => onShow(selected.path, false)}
					>
						unstaged
					</Button>
					<Button
						aria-pressed={selected.staged}
						onClick={() => onShow(selected.path, true)}
					>
						staged
					</Button>
				</div>
			)}
			{state.diff?.status === 'loading' && !state.diff.value && (
				<Loading>reading the diff…</Loading>
			)}
			{state.diff?.status === 'error' && <p role="alert">{state.diff.error}</p>}
			{state.diff?.value?.kind === 'text' && interactionIdentity && (
				<DiffView
					projectId={state.projectId}
					running={!!turn?.running}
					key={interactionKey(interactionIdentity)}
					scrollPositions={scrollPositions}
					scrollKey={interactionKey(interactionIdentity)}
					findRef={diffFind}
					diff={state.diff.value}
					loading={state.diff.status === 'loading'}
					agent={agentView}
					commentReason={commentReason}
					interaction={interactionFor(
						interactions,
						interactionIdentity,
						state.diff.value.selectionId ?? state.diff.value.diff,
					)}
					onInteraction={next => onInteraction(interactionIdentity, next)}
					onComment={onComment}
					onOpenEditor={onOpenEditor}
					targetLine={state.targetLine}
				/>
			)}
			{state.diff?.value && state.diff.value.kind !== 'text' && (
				<div className="preview-metadata" role="status">
					<p>{state.diff.value.reason}</p>
					{state.diff.status === 'ready' && state.targetLine && (
						<p className="files-hint">
							line {state.targetLine.line} is outside the displayed diff.
						</p>
					)}
					{state.diff.value.kind === 'too-large' && (
						<Button
							onClick={() =>
								onOpenEditor(
									state.diff?.value?.path ?? '',
									state.targetLine?.line,
								)
							}
						>
							open in editor
						</Button>
					)}
				</div>
			)}
			<Button onClick={onClear}>close diff</Button>
		</section>
	);
	return (
		<div className="review-panel">
			{state.status === 'error' && <p role="alert">{state.error}</p>}
			<div className="review-filters" role="group" aria-label="filter changes">
				<Dropdown
					aria-label="filter changes"
					value={state.filter}
					options={FILTERS.map(filter => ({
						value: filter.id,
						label: filter.label,
					}))}
					placement="down"
					onChange={value => onFilter(value as ReviewFilter)}
				/>
				<Button
					className="review-tool"
					onClick={onRefresh}
					aria-label="refresh"
					title="refresh changes"
				>
					<RotateCw size={15} aria-hidden="true" />
				</Button>
				<span
					className="diff-counts review-totals"
					title="Line changes in listed, tracked text files"
				>
					<span className="diff-count--add">+{totals.added}</span>{' '}
					<span className="diff-count--remove">−{totals.removed}</span>
				</span>
				{state.projectId && (
					<GitActions
						key={state.projectId}
						projectId={state.projectId}
						status={value}
						selected={current}
					/>
				)}
				<details className="review-source">
					<summary>review source</summary>
					<div className="review-source-body">
						<p className="review-meta">
							{value.branch ?? 'detached HEAD'}
							{value.head
								? ` · ${value.head.slice(0, 7)}`
								: ' · no commits yet'}{' '}
							· Git {value.git.version}
						</p>
						{turn && (
							<p className="files-hint review-turn">
								{turn.running
									? 'a turn is running. files it edits are labelled when it finishes editing them.'
									: turn.touched.length
										? `the last turn edited ${turn.touched.length} file${turn.touched.length === 1 ? '' : 's'}. changes made by shell commands are shown by Git but not labelled.`
										: 'the last turn did not edit files through a tool call. changes made by shell commands are shown by Git but not labelled.'}
							</p>
						)}
						{turn && turn.commits.length > 0 && (
							<section
								className="review-commits"
								aria-label="commits made during the last turn"
							>
								<h3>commits made during the last turn</h3>
								<ul>
									{turn.commits.map(commit => (
										<li key={commit.hash}>
											<code>{commit.hash.slice(0, 7)}</code>{' '}
											{displayName(commit.subject)}
										</li>
									))}
								</ul>
							</section>
						)}
					</div>
				</details>
			</div>
			{entries.length === 0 ? (
				<p role="status" className="files-hint">
					{value.entries.length === 0
						? 'the work tree is clean.'
						: 'no files match this filter.'}
				</p>
			) : (
				<ul className="review-list" aria-label="changed files">
					{entries.map((entry, index) => {
						const expanded = selected?.path === entry.path;
						const side = expanded
							? selected.staged
							: defaultSide(entry, state.filter);
						const rowCounts = side ? entry.stagedCounts : entry.unstagedCounts;
						const loaded = expanded ? state.diff?.value : null;
						const counts = loaded
							? loaded.kind === 'text'
								? loaded
								: null
							: rowCounts;
						return (
							<li key={entry.path}>
								<button
									type="button"
									className="review-entry"
									aria-expanded={expanded}
									aria-controls={expanded ? 'selected-file-diff' : undefined}
									tabIndex={
										selected
											? selected.path === entry.path
												? 0
												: -1
											: index === 0
												? 0
												: -1
									}
									onKeyDown={event => {
										if (event.altKey || event.ctrlKey || event.metaKey) return;
										const next =
											event.key === 'ArrowDown'
												? Math.min(entries.length - 1, index + 1)
												: event.key === 'ArrowUp'
													? Math.max(0, index - 1)
													: event.key === 'Home'
														? 0
														: event.key === 'End'
															? entries.length - 1
															: -1;
										if (next < 0) return;
										event.preventDefault();
										if (next === index) return;
										const target = entries[next];
										const buttons =
											event.currentTarget.parentElement?.parentElement?.querySelectorAll<HTMLButtonElement>(
												'.review-entry',
											);
										buttons?.[next]?.focus();
										onShow(target.path, defaultSide(target, state.filter));
									}}
									onClick={() =>
										onShow(entry.path, defaultSide(entry, state.filter))
									}
								>
									<FileTypeIcon path={entry.path} />
									<span className="review-path" title={displayName(entry.path)}>
										<bdi>{displayName(entry.path)}</bdi>
									</span>
									<span className="review-state">{describeEntry(entry)}</span>
									{counts && (
										<span className="diff-counts">
											<span className="diff-count--add">+{counts.added}</span>{' '}
											<span className="diff-count--remove">
												−{counts.removed}
											</span>
										</span>
									)}
								</button>
							</li>
						);
					})}
				</ul>
			)}
			{selectedDiff}
			{value.notShown > 0 && (
				<p className="files-hint" role="status">
					{value.notShown.toLocaleString('en')} more changed{' '}
					{value.notShown === 1 ? 'file' : 'files'} not shown.
				</p>
			)}
		</div>
	);
}
