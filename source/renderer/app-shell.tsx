import {ChevronLeft, ChevronRight, Maximize2, Minimize2} from 'lucide-react';
import * as React from 'react';
import {Icon} from '@/renderer/icons';
import {WorkspaceNotifications} from '@/renderer/overlays';
import {clampSize, ResizeHandle, usePanelSizes} from '@/renderer/resize-handle';
import {initialFollowState, reduceFollow} from '@/renderer/transcript-follow';
import {Button} from '@/renderer/ui';

const defaults = {bottom: 360};
const paneGutter = 5;

const readViewport = () => ({
	width: globalThis.innerWidth ?? 1280,
	height: globalThis.innerHeight ?? 800,
});

function useViewport() {
	const [size, setSize] = React.useState(readViewport);
	React.useEffect(() => {
		const update = () => setSize(readViewport());
		globalThis.addEventListener('resize', update);
		return () => globalThis.removeEventListener('resize', update);
	}, []);
	return size;
}

const ignoreUpdates = () => () => {};
const readNothing = () => undefined;

export function AppShell({
	title,
	logoSrc,
	threadTitle,
	statusBadges,
	projectRail,
	threadRail,
	sidebarFooter,
	onOpenThreadMenu,
	streamTools,
	findBar,
	composer,
	composerPlacement = 'bottom',
	approvalShelf,
	palette,
	workbench,
	bottomPanel,
	onTakeoverChange,
	followKey,
	followContent,
	children,
}: {
	title: React.ReactNode;
	logoSrc?: string;
	// Undefined on the welcome page, which shows the local workspace eyebrow.
	threadTitle?: string;
	// Header turn status slot.
	statusBadges?: React.ReactNode;
	projectRail?: React.ReactNode;
	threadRail?: React.ReactNode;
	// Sidebar footer slot. Its rows are styled by the sidebar.
	sidebarFooter?: React.ReactNode;
	// Shows the thread actions button after the title when set.
	onOpenThreadMenu?: () => void;
	streamTools?: React.ReactNode;
	findBar?: React.ReactNode;
	composer?: React.ReactNode;
	composerPlacement?: 'centred' | 'bottom';
	approvalShelf?: React.ReactNode;
	palette?: React.ReactNode;
	workbench?: {
		title: string;
		children: React.ReactNode;
		onClose(): void;
		// Covers the chat at any width, with a way back that ends the expansion.
		expanded?: boolean;
		onShowChat?(): void;
		fullscreen?: boolean;
		onToggleFullscreen?(): void;
	};
	bottomPanel?: React.ReactNode;
	onTakeoverChange?(takeover: boolean): void;
	followKey?: string;
	// What the thread shows. The shell re-follows the bottom when it changes.
	followContent?: {
		subscribe(listener: () => void): () => void;
		getSnapshot(): unknown;
	};
	children: React.ReactNode;
}) {
	const inThread = threadTitle !== undefined;
	const getFollowed = followContent?.getSnapshot ?? readNothing;
	const followed = React.useSyncExternalStore(
		followContent?.subscribe ?? ignoreUpdates,
		getFollowed,
		getFollowed,
	);
	const scroller = React.useRef<HTMLDivElement>(null);
	const content = React.useRef<HTMLDivElement>(null);
	const metrics = React.useRef({height: 0, width: 0, content: 0});
	const lastFollowedTop = React.useRef(0);
	const [latestFocused, setLatestFocused] = React.useState(false);
	const [follow, dispatchFollow] = React.useReducer(
		reduceFollow,
		followKey ?? '',
		initialFollowState,
	);
	const followRef = React.useRef(follow);
	followRef.current = follow;
	const scrollToEnd = React.useCallback(() => {
		const element = scroller.current;
		if (!element) return;
		element.scrollTop = element.scrollHeight;
		lastFollowedTop.current = element.scrollTop;
		metrics.current = {
			height: element.clientHeight,
			width: element.clientWidth,
			content: element.scrollHeight,
		};
	}, []);
	const pauseFollow = React.useCallback(() => {
		if (!followRef.current.following) return;
		followRef.current = {...followRef.current, following: false};
		dispatchFollow({type: 'scroll', atBottom: false});
	}, []);
	// Chromium can apply a reader scroll before it dispatches the scroll event.
	// A concurrent stream update must observe that position before following again.
	const followStream = React.useCallback(() => {
		const element = scroller.current;
		if (!element || !followRef.current.following) return;
		const maxTop = element.scrollHeight - element.clientHeight;
		if (
			element.scrollHeight >= metrics.current.content &&
			element.clientHeight === metrics.current.height &&
			element.clientWidth === metrics.current.width &&
			element.scrollTop + 2 < Math.min(maxTop, lastFollowedTop.current)
		) {
			pauseFollow();
			return;
		}
		scrollToEnd();
	}, [pauseFollow, scrollToEnd]);
	React.useLayoutEffect(() => {
		if (followKey !== undefined && follow.key !== followKey) {
			lastFollowedTop.current = 0;
			setLatestFocused(false);
			dispatchFollow({type: 'thread', key: followKey});
		}
	}, [follow.key, followKey]);
	React.useLayoutEffect(() => {
		const element = scroller.current;
		if (
			!element ||
			followKey === undefined ||
			followed === undefined ||
			follow.key !== followKey ||
			!follow.following
		)
			return;
		followStream();
	}, [follow.following, follow.key, followed, followKey, followStream]);
	React.useLayoutEffect(() => {
		const element = scroller.current;
		if (!element || followKey === undefined) return;
		const observer = new ResizeObserver(() => {
			if (followRef.current.key === followKey && followRef.current.following)
				followStream();
			else
				metrics.current = {
					height: element.clientHeight,
					width: element.clientWidth,
					content: element.scrollHeight,
				};
		});
		observer.observe(element);
		if (content.current) observer.observe(content.current);
		return () => observer.disconnect();
	}, [followKey, followStream]);
	const showLatest =
		followKey !== undefined &&
		follow.key === followKey &&
		(!follow.following || latestFocused);
	const [sizes, setSize] = usePanelSizes();
	const viewport = useViewport();
	// A saved size is kept between the limits the handles use, so a stored 1 cannot hide a panel.
	const canvasWidth = viewport.width - 2 * paneGutter;
	const railMax = Math.min(420, canvasWidth - 420);
	const defaultRail =
		viewport.width <= 840 ? 212 : viewport.width <= 1050 ? 232 : 260;
	const rail = clampSize(sizes.rail ?? defaultRail, 180, railMax);
	const splitWidth = canvasWidth - rail - paneGutter;
	const workbenchDefault = Math.min(720, Math.round(splitWidth * 0.45));
	const workbenchMax = splitWidth - 420;
	const workbenchMin = 440;
	const narrow = viewport.width <= 840 || workbenchMax < workbenchMin;
	const [railCollapsed, setRailCollapsed] = React.useState(false);
	const railHidden = railCollapsed;
	const [railReveal, setRailReveal] = React.useState(false);
	const revealTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
	React.useEffect(() => () => clearTimeout(revealTimer.current), []);
	const revealHandlers = {
		onPointerEnter: () => {
			clearTimeout(revealTimer.current);
			setRailReveal(true);
		},
		onPointerLeave: () => {
			clearTimeout(revealTimer.current);
			revealTimer.current = setTimeout(() => setRailReveal(false), 300);
		},
	};
	const expanded = Boolean(workbench?.expanded);
	const takeover = narrow || expanded;
	React.useLayoutEffect(() => {
		onTakeoverChange?.(narrow);
	}, [onTakeoverChange, narrow]);
	const workbenchSize = clampSize(
		sizes.workbench ?? workbenchDefault,
		workbenchMin,
		workbenchMax,
	);
	const lastFocus = React.useRef<HTMLElement | null>(null);
	const previousNarrow = React.useRef(narrow);
	React.useLayoutEffect(() => {
		const entering = narrow && !previousNarrow.current;
		previousNarrow.current = narrow;
		const target = lastFocus.current;
		if (
			entering &&
			workbench &&
			target?.isConnected &&
			target.closest('.shell-chat-column')
		) {
			workbench.onClose();
			requestAnimationFrame(() => target.focus({preventScroll: true}));
		}
	}, [narrow, workbench]);
	// Reserve room for the wrapped header, composer and visible transcript rows.
	const paneHeight = viewport.height - 2 * paneGutter;
	const bottomMax = Math.min(paneHeight * 0.75, paneHeight - 300);
	const bottomHeight = (saved?: number) =>
		clampSize(saved ?? defaults.bottom, 160, bottomMax);
	const bottom = bottomHeight(sizes.bottom);
	const style = {
		'--shell-pane-gutter': `${paneGutter}px`,
		'--shell-rail-width': `${rail}px`,
		'--shell-workbench-width': `${workbenchSize}px`,
		'--shell-bottom-height': `${bottom}px`,
	} as React.CSSProperties;
	return (
		<div
			className="app-shell"
			data-rail-hidden={railHidden}
			data-rail-reveal={railReveal}
			style={style}
			onFocusCapture={event => {
				lastFocus.current = event.target;
			}}
		>
			<aside
				className="shell-project-rail"
				aria-label="project rail"
				data-focus-region="rail"
				{...revealHandlers}
			>
				<ResizeHandle
					label="resize sidebar"
					axis="x"
					direction={1}
					className="shell-rail-resize"
					size={rail}
					min={180}
					max={railMax}
					onResize={size => setSize('rail', size)}
					onReset={() => setSize('rail', undefined)}
				/>
				<h1 className="shell-brand">
					{logoSrc && <img className="official-logo" src={logoSrc} alt="" />}
					<span className="shell-brand-title">{title}</span>
				</h1>
				<div data-shell-slot="project-rail">{projectRail}</div>
				<div data-shell-slot="thread-rail">{threadRail}</div>
				{sidebarFooter && (
					<footer className="shell-sidebar-footer">{sidebarFooter}</footer>
				)}
			</aside>
			{railHidden && (
				<div
					className="shell-rail-edge"
					aria-hidden="true"
					{...revealHandlers}
				/>
			)}
			<button
				type="button"
				className="shell-rail-toggle"
				aria-label={railHidden ? 'show sidebar' : 'hide sidebar'}
				title={railHidden ? 'show sidebar' : 'hide sidebar'}
				aria-expanded={!railHidden}
				{...revealHandlers}
				onClick={() => setRailCollapsed(!railCollapsed)}
			>
				{railHidden ? (
					<ChevronRight size={16} aria-hidden="true" />
				) : (
					<ChevronLeft size={16} aria-hidden="true" />
				)}
			</button>
			<div
				className="shell-main-area"
				data-split={Boolean(workbench) && !takeover}
			>
				{!workbench?.fullscreen && (
					<header className="shell-title-bar">
						<div className="shell-identity">
							<h2 title={inThread ? threadTitle : undefined}>
								{inThread ? threadTitle : 'your projects'}
							</h2>
							{inThread && onOpenThreadMenu && (
								<button
									type="button"
									className="shell-menu-button"
									title="Thread actions"
									aria-label="thread actions"
									aria-haspopup="dialog"
									onClick={onOpenThreadMenu}
								>
									<Icon name="more" />
								</button>
							)}
							{!inThread && <p className="shell-breadcrumb">local workspace</p>}
						</div>
						<div className="shell-header-actions">
							{statusBadges}
							{palette}
						</div>
					</header>
				)}
				<WorkspaceNotifications />
				<div
					className="shell-canvas"
					data-workbench-open={Boolean(workbench)}
					data-takeover={Boolean(workbench) && takeover}
				>
					<div className="shell-chat-column">
						<main
							className="shell-stream"
							aria-label="conversation workspace"
							data-focus-region="transcript"
							data-composer-placement={composerPlacement}
						>
							{findBar && <div className="shell-find-bar">{findBar}</div>}
							<div
								ref={scroller}
								className="shell-stream-scroll"
								data-transcript={followKey !== undefined}
								data-region-focus-target=""
								role="region"
								aria-label="conversation"
								tabIndex={0}
								onWheel={event => {
									const region = event.currentTarget;
									if (
										followKey === undefined ||
										event.ctrlKey ||
										event.deltaY >= 0 ||
										region.scrollHeight <= region.clientHeight
									)
										return;
									for (
										let node: Element | null =
											event.target instanceof Element ? event.target : null;
										node && node !== region;
										node = node.parentElement
									) {
										if (
											node.scrollTop > 0 &&
											/auto|scroll/.test(getComputedStyle(node).overflowY)
										)
											return;
									}
									pauseFollow();
								}}
								onScroll={event => {
									if (followKey === undefined || follow.key !== followKey)
										return;
									const element = event.currentTarget;
									const previous = metrics.current;
									const resized =
										previous.height !== element.clientHeight ||
										previous.width !== element.clientWidth ||
										previous.content !== element.scrollHeight;
									if (resized && followRef.current.following) {
										followStream();
										return;
									}
									metrics.current = {
										height: element.clientHeight,
										width: element.clientWidth,
										content: element.scrollHeight,
									};
									const atBottom =
										element.scrollHeight -
											element.scrollTop -
											element.clientHeight <=
										2;
									dispatchFollow({
										type: 'scroll',
										atBottom,
									});
								}}
							>
								{streamTools && (
									<div
										className="shell-stream-tools"
										data-shell-slot="stream-tools"
									>
										{streamTools}
									</div>
								)}
								<div ref={content} className="technical-gate">
									{children}
								</div>
							</div>
							{showLatest && (
								<Button
									className="shell-latest"
									aria-label="latest"
									onFocus={() => setLatestFocused(true)}
									onBlur={() => setLatestFocused(false)}
									onMouseDown={event => event.preventDefault()}
									onKeyDown={event => {
										if (event.key !== 'End') return;
										event.preventDefault();
										scroller.current?.focus({preventScroll: true});
										scrollToEnd();
										dispatchFollow({type: 'latest'});
									}}
									onClick={event => {
										const element = scroller.current;
										const keyboard =
											document.activeElement === event.currentTarget;
										scrollToEnd();
										dispatchFollow({type: 'latest'});
										if (keyboard) element?.focus({preventScroll: true});
									}}
								>
									<Icon name="latest" size={14} />
									latest
								</Button>
							)}
							<div className="shell-conversation-footer">
								{approvalShelf && (
									<div
										className="shell-approval-shelf"
										aria-label="approval shelf"
									>
										{approvalShelf}
									</div>
								)}
								{composer && (
									<div className="shell-composer" data-focus-region="composer">
										{composer}
									</div>
								)}
							</div>
						</main>
						{bottomPanel && (
							<section
								className="shell-bottom-panel"
								aria-label="project tools"
								data-shell-slot="bottom-panel"
								data-focus-region="terminal"
							>
								<ResizeHandle
									label="resize bottom panel"
									axis="y"
									direction={-1}
									className="shell-bottom-resize"
									size={bottom}
									min={160}
									max={bottomMax}
									onResize={size =>
										setSize('bottom', saved =>
											size === bottomHeight(saved) ? saved : size,
										)
									}
									onReset={() => setSize('bottom', undefined)}
								/>
								{bottomPanel}
							</section>
						)}
					</div>
					{workbench && (
						<aside
							id="workspace-workbench"
							className="shell-workbench"
							aria-label={workbench.title}
							data-shell-slot="workbench"
							data-focus-region="workbench"
							data-expanded={expanded}
						>
							<ResizeHandle
								label="resize side panel"
								axis="x"
								direction={-1}
								className="shell-workbench-resize"
								size={workbenchSize}
								min={workbenchMin}
								max={workbenchMax}
								onResize={size => setSize('workbench', size)}
								onReset={() => setSize('workbench', undefined)}
							/>
							<header className="shell-workbench-header">
								<h2>{workbench.title}</h2>
								<div className="shell-workbench-header-actions">
									{expanded && workbench.onShowChat && (
										<Button
											className="shell-show-chat"
											title="show chat and close the file"
											onClick={workbench.onShowChat}
										>
											<Icon name="thread" size={15} />
											show chat
										</Button>
									)}
									{workbench.onToggleFullscreen && (
										<Button
											className="workbench-fullscreen"
											aria-label={
												workbench.fullscreen
													? 'exit full screen'
													: 'full screen panel'
											}
											title={
												workbench.fullscreen
													? 'show chat again'
													: 'hide chat and fill the window'
											}
											aria-pressed={workbench.fullscreen === true}
											onClick={workbench.onToggleFullscreen}
										>
											{workbench.fullscreen ? (
												<Minimize2 size={15} aria-hidden="true" />
											) : (
												<Maximize2 size={15} aria-hidden="true" />
											)}
										</Button>
									)}
									<Button
										className="close-button"
										aria-label={
											narrow && !expanded ? 'back to chat' : 'close panel'
										}
										onClick={workbench.onClose}
									>
										<Icon name="close" size={16} />
									</Button>
								</div>
							</header>
							{workbench.children}
						</aside>
					)}
				</div>
			</div>
		</div>
	);
}
