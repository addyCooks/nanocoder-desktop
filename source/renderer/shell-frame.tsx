import {ChevronLeft, ChevronRight} from 'lucide-react';
import * as React from 'react';
import {clampSize, ResizeHandle, usePanelSizes} from '@/renderer/resize-handle';

const paneGutter = 5;
const railMin = 260;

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

export function useShellLayout() {
	const [sizes, setSize] = usePanelSizes();
	const viewport = useViewport();
	// A saved size is kept between the limits the handles use, so a stored 1 cannot hide a panel.
	const canvasWidth = viewport.width - paneGutter;
	const railMax = Math.max(railMin, Math.min(420, canvasWidth - 420));
	const rail = clampSize(sizes.rail ?? railMin, railMin, railMax);
	return {sizes, setSize, viewport, canvasWidth, railMax, rail, paneGutter};
}

export function ShellFrame({
	layout,
	settings,
	title,
	logoSrc,
	sidebar,
	children,
	style,
	onFocusCapture,
}: {
	layout: ReturnType<typeof useShellLayout>;
	settings?: boolean;
	title: React.ReactNode;
	logoSrc?: string;
	sidebar: React.ReactNode;
	children: React.ReactNode;
	style?: React.CSSProperties;
	onFocusCapture?: React.FocusEventHandler<HTMLDivElement>;
}) {
	const {rail, railMax, setSize} = layout;
	const [railHidden, setRailHidden] = React.useState(false);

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
	return (
		<div
			className={settings ? 'app-shell dialog-shell--settings' : 'app-shell'}
			data-rail-hidden={railHidden}
			data-rail-reveal={railReveal}
			style={
				{
					...style,
					'--shell-pane-gutter': `${paneGutter}px`,
					'--shell-rail-width': `${rail}px`,
				} as React.CSSProperties
			}
			onFocusCapture={onFocusCapture}
		>
			<aside
				className="shell-project-rail"
				aria-label={settings ? 'settings navigation' : 'project rail'}
				data-focus-region={settings ? undefined : 'rail'}
				onPointerMove={event => {
					const bounds = event.currentTarget.getBoundingClientRect();
					const edge =
						getComputedStyle(event.currentTarget).direction === 'rtl'
							? bounds.left
							: bounds.right;
					if (Math.abs(event.clientX - edge) <= 10)
						revealHandlers.onPointerEnter();
					else if (railReveal) setRailReveal(false);
				}}
				onPointerLeave={revealHandlers.onPointerLeave}
			>
				<ResizeHandle
					label="resize sidebar"
					axis="x"
					direction={1}
					className="shell-rail-resize"
					size={rail}
					min={railMin}
					max={railMax}
					onResize={size => setSize('rail', size)}
					onReset={() => setSize('rail', undefined)}
				/>
				<h1 className="shell-brand">
					{logoSrc && <img className="official-logo" src={logoSrc} alt="" />}
					<span className="shell-brand-title">{title}</span>
				</h1>
				{sidebar}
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
				onClick={() => setRailHidden(!railHidden)}
			>
				{railHidden ? (
					<ChevronRight size={16} aria-hidden="true" />
				) : (
					<ChevronLeft size={16} aria-hidden="true" />
				)}
			</button>
			{children}
		</div>
	);
}
