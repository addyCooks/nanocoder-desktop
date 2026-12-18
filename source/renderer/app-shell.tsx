import {Maximize2, Minimize2} from 'lucide-react';
import * as React from 'react';
import {Icon} from '@/renderer/icons';
import {WorkspaceNotifications} from '@/renderer/overlays';
import {clampSize, ResizeHandle} from '@/renderer/resize-handle';
import {ShellFrame, useShellLayout} from '@/renderer/shell-frame';
import {initialFollowState, reduceFollow} from '@/renderer/transcript-follow';
import {Button, Loading} from '@/renderer/ui';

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
	timeline,
	loadingConversation,
	streamTools,
	findBar,
	composer,
	composerPlacement = 'bottom',
	approvalShelf,
	palette,
	workbench,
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
	timeline?: React.ReactNode;
	loadingConversation?: boolean;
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

		terminal?: boolean;
		hidden?: boolean;
		onToggleFullscreen?(): void;
	};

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
	const layout = useShellLayout();
	const {sizes, setSize, viewport, canvasWidth, rail} = layout;
	const splitWidth = canvasWidth - rail;
	const workbenchDefault = Math.min(720, Math.round(splitWidth * 0.45));
	const workbenchMax = splitWidth - 420;
	const workbenchMin = 440;
	const narrow = viewport.width <= 840 || workbenchMax < workbenchMin;
	const workbenchVisible = Boolean(workbench && !workbench.hidden);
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
	const style = {
		'--shell-workbench-width': `${workbenchSize}px`,
	} as React.CSSProperties;
	return (
		<ShellFrame
			layout={layout}
			style={style}
			title={title}
			logoSrc={logoSrc}
			onFocusCapture={event => {
				lastFocus.current = event.target;
			}}
			sidebar={
				<>
					{projectRail && (
						<div data-shell-slot="project-rail">{projectRail}</div>
					)}
					<div data-shell-slot="thread-rail">{threadRail}</div>
					{sidebarFooter && (
						<footer className="shell-sidebar-footer">{sidebarFooter}</footer>
					)}
				</>
			}
		>
			<div
				className="shell-main-area"
				data-split={workbenchVisible && !takeover}
			>
				{!(workbenchVisible && expanded) && (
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
					data-workbench-open={workbenchVisible}
					data-takeover={workbenchVisible && takeover}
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
								{!loadingConversation && timeline}
								{!loadingConversation && streamTools && (
									<div
										className="shell-stream-tools"
										data-shell-slot="stream-tools"
									>
										{streamTools}
									</div>
								)}
								<div
									ref={content}
									className="technical-gate"
									data-loading={loadingConversation || undefined}
								>
									{loadingConversation ? (
										<Loading className="stream-restoring">
											<span className="sr-only">Loading conversation…</span>
										</Loading>
									) : (
										children
									)}
								</div>
							</div>
							{!loadingConversation && showLatest && (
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
					</div>
					{workbench && (
						<aside
							id="workspace-workbench"
							hidden={workbench.hidden}
							className="shell-workbench"
							aria-label={workbench.title}
							data-shell-slot="workbench"
							data-focus-region={workbench.terminal ? 'terminal' : 'workbench'}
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
									{workbench.onToggleFullscreen && (
										<Button
											className="workbench-fullscreen"
											aria-label={
												expanded ? 'exit full screen' : 'full screen panel'
											}
											title={expanded ? 'Exit full screen' : 'Expand panel'}
											aria-pressed={expanded}
											onClick={workbench.onToggleFullscreen}
										>
											{expanded ? (
												<Minimize2 size={15} aria-hidden="true" />
											) : (
												<Maximize2 size={15} aria-hidden="true" />
											)}
										</Button>
									)}
									<Button
										className="close-button"
										aria-label={
											workbench.terminal
												? 'close terminal panel'
												: narrow && !expanded
													? 'back to chat'
													: 'close panel'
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
		</ShellFrame>
	);
}
