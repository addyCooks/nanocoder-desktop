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
	projectName,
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
	projectName?: string;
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
	workbench?: {title: string; children: React.ReactNode; onClose(): void};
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
	const takeover = viewport.width <= 840 || workbenchMax < 280;
	React.useLayoutEffect(() => {
		onTakeoverChange?.(takeover);
	}, [onTakeoverChange, takeover]);
	const workbenchSize = clampSize(
		sizes.workbench ?? workbenchDefault,
		280,
		workbenchMax,
	);
	const lastFocus = React.useRef<HTMLElement | null>(null);
	const previousTakeover = React.useRef(takeover);
	React.useLayoutEffect(() => {
		const entering = takeover && !previousTakeover.current;
		previousTakeover.current = takeover;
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
	}, [takeover, workbench]);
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
			style={style}
			onFocusCapture={event => {
				lastFocus.current = event.target;
			}}
		>
			<aside
				className="shell-project-rail"
				aria-label="project rail"
				data-focus-region="rail"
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
					{title}
				</h1>
				<div data-shell-slot="project-rail">{projectRail}</div>
				<div data-shell-slot="thread-rail">{threadRail}</div>
				{sidebarFooter && (
					<footer className="shell-sidebar-footer">{sidebarFooter}</footer>
				)}
			</aside>
			<div
				className="shell-main-area"
				data-split={Boolean(workbench) && !takeover}
			>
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
						<p className="shell-breadcrumb">
							{inThread
								? (projectName ?? 'selected project')
								: 'local workspace'}
						</p>
					</div>
					<div className="shell-header-actions">
						{statusBadges}
						{palette}
					</div>
				</header>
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
						>
							<ResizeHandle
								label="resize side panel"
								axis="x"
								direction={-1}
								className="shell-workbench-resize"
								size={workbenchSize}
								min={280}
								max={workbenchMax}
								onResize={size => setSize('workbench', size)}
								onReset={() => setSize('workbench', undefined)}
							/>
							<header className="shell-workbench-header">
								<h2>{workbench.title}</h2>
								<Button
									className="close-button"
									aria-label={takeover ? 'back to chat' : 'close panel'}
									onClick={workbench.onClose}
								>
									<Icon name="close" size={16} />
								</Button>
							</header>
							{workbench.children}
						</aside>
					)}
				</div>
			</div>
		</div>
	);
}
