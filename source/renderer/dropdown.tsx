import * as React from 'react';

export interface DropdownOption {
	value: string;
	label: string;
	description?: string;
	select?(): void;
}

export interface DropdownProps {
	value: string;
	options: readonly DropdownOption[];
	onChange(value: string): void;
	placeholder?: string;
	// Shown on the closed trigger in place of the current option's label.
	valueLabel?: string;
	valueTitle?: string;
	submenu?: {
		label: string;
		value: string;
		options: readonly DropdownOption[];
		onChange(value: string): void;
	};
	heading?: string;
	// Passing open hands the list to the parent, which hears each change through onOpenChange.
	open?: boolean;
	onOpenChange?(open: boolean): void;
	onEscape?(): void;
	disabled?: boolean;
	className?: string;
	placement?: 'up' | 'down';
	align?: 'end';
	'aria-label': string;
	'aria-describedby'?: string;
}

export function nextIndex(
	current: number,
	key: string,
	count: number,
): number | null {
	if (count === 0) return null;
	switch (key) {
		case 'ArrowDown':
			return Math.min(count - 1, current + 1);
		case 'ArrowUp':
			return Math.max(0, current - 1);
		case 'Home':
			return 0;
		case 'End':
			return count - 1;
		default:
			return null;
	}
}

// The option a typed prefix points at, like a native select: the search runs on from the
// current option and wraps, and one letter typed again moves to the next option with it.
export function typeAheadIndex(
	labels: readonly string[],
	current: number,
	typed: string,
): number | null {
	const text = typed.toLowerCase();
	if (!text) return null;
	const repeated = [...text].every(character => character === text[0]);
	const query = repeated ? text.slice(0, 1) : text;
	const start = repeated ? current + 1 : current;
	for (let step = 0; step < labels.length; step++) {
		const index = (start + step) % labels.length;
		if (labels[index].toLowerCase().startsWith(query)) return index;
	}
	return null;
}

// Letters typed within this long of each other make one search.
const typeAheadMs = 800;

export interface ListPlacement {
	left?: number;
	right?: number;
	maxWidth?: number;
	minWidth: number;
	maxHeight: number;
	top?: number;
	bottom?: number;
}

const gap = 6;
const edge = 8;
const preferredHeight = 280;

export function placeList(
	trigger: {left: number; top: number; bottom: number; width: number},
	viewport: {width: number; height: number},
	preferred: 'up' | 'down',
	align?: 'end',
): ListPlacement {
	const above = trigger.top - gap - edge;
	const below = viewport.height - trigger.bottom - gap - edge;
	const up =
		preferred === 'up'
			? above >= Math.min(preferredHeight, below)
			: below < Math.min(preferredHeight, above);
	const limit = Math.max(edge, viewport.width - trigger.width - edge);
	const anchor = Math.max(edge, Math.min(trigger.left, limit));
	const right = limit - anchor + edge;
	const horizontal =
		align === 'end'
			? {right, maxWidth: viewport.width - right - edge}
			: {left: anchor};
	const room = Math.max(80, Math.min(preferredHeight, up ? above : below));
	return up
		? {
				...horizontal,
				minWidth: trigger.width,
				maxHeight: room,
				bottom: viewport.height - trigger.top + gap,
			}
		: {
				...horizontal,
				minWidth: trigger.width,
				maxHeight: room,
				top: trigger.bottom + gap,
			};
}

export function Dropdown(props: DropdownProps) {
	const {submenu} = props;
	const [subIndex, setSubIndex] = React.useState<number | null>(null);
	const [ownOpen, setOwnOpen] = React.useState(false);
	const [placement, setPlacement] = React.useState<ListPlacement | null>(null);
	const controlled = props.open !== undefined;
	const open = props.open ?? ownOpen;
	const setOpen = React.useCallback(
		(next: boolean) => {
			if (next === open) return;
			if (!next) setSubIndex(null);
			if (!controlled) setOwnOpen(next);
			props.onOpenChange?.(next);
		},
		[controlled, open, props.onOpenChange],
	);
	const trigger = React.useRef<HTMLButtonElement>(null);
	const typed = React.useRef({text: '', at: 0});
	const selected = Math.max(
		0,
		props.options.findIndex(option => option.value === props.value),
	);
	const [active, setActive] = React.useState(selected);
	const root = React.useRef<HTMLDivElement>(null);
	const list = React.useRef<HTMLUListElement>(null);
	const id = React.useId();
	const listId = `${id}-list`;
	const optionId = (index: number) => `${id}-option-${index}`;
	const current = props.options.find(option => option.value === props.value);

	React.useEffect(() => {
		if (!open) return;
		const close = (event: MouseEvent) => {
			if (!root.current?.contains(event.target as Node)) setOpen(false);
		};
		const anchor = trigger.current?.getBoundingClientRect();
		const dismiss = (event: Event) => {
			if (root.current?.contains(event.target as Node)) return;
			const rect = trigger.current?.getBoundingClientRect();
			if (rect?.top !== anchor?.top || rect?.left !== anchor?.left)
				setOpen(false);
		};
		const hide = () => setOpen(false);
		document.addEventListener('mousedown', close);
		document.addEventListener('scroll', dismiss, true);
		globalThis.addEventListener('resize', hide);
		return () => {
			document.removeEventListener('mousedown', close);
			document.removeEventListener('scroll', dismiss, true);
			globalThis.removeEventListener('resize', hide);
		};
	}, [open, setOpen]);

	React.useEffect(() => {
		if (props.disabled) setOpen(false);
	}, [props.disabled, setOpen]);

	// A list taller than its window scrolls the active option into view.
	React.useEffect(() => {
		if (open)
			list.current
				?.querySelectorAll('[role="option"]')
				[active]?.scrollIntoView({block: 'nearest'});
	}, [open, active]);

	const show = () => setOpen(true);

	// However the list opened, it is placed against its trigger.
	React.useLayoutEffect(() => {
		if (!open) return;
		const rect = trigger.current?.getBoundingClientRect();
		if (rect)
			setPlacement(
				placeList(
					rect,
					{width: globalThis.innerWidth, height: globalThis.innerHeight},
					props.placement ?? 'down',
					props.align,
				),
			);
	}, [open, props.placement, props.align]);

	// A closed list follows the value, so a list opened from outside starts on the current option.
	React.useEffect(() => {
		if (!open) setActive(selected);
	}, [open, selected]);
	const count = props.options.length + (submenu ? 1 : 0);
	const showSubmenu = () => {
		if (!submenu) return;
		setActive(props.options.length);
		setSubIndex(
			Math.max(
				0,
				submenu.options.findIndex(o => o.value === submenu.value),
			),
		);
	};
	const chooseSub = (index: number) => {
		const option = submenu?.options[index];
		setOpen(false);
		if (submenu && option && option.value !== submenu.value)
			submenu.onChange(option.value);
	};
	const choose = (index: number) => {
		if (submenu && index === props.options.length) {
			showSubmenu();
			return;
		}

		const option = props.options[index];
		setOpen(false);
		if (option?.select) option.select();
		else if (option && option.value !== props.value)
			props.onChange(option.value);
	};

	return (
		<div
			ref={root}
			className={`dropdown ${props.className ?? ''}`}
			data-open={open || undefined}
			data-placement={props.placement ?? 'down'}
		>
			<button
				ref={trigger}
				type="button"
				role="combobox"
				className="dropdown-trigger"
				aria-label={props['aria-label']}
				aria-describedby={props['aria-describedby']}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={subIndex !== null && submenu ? listId + '-sub' : listId}
				aria-activedescendant={
					open
						? subIndex !== null && submenu
							? listId + '-sub-' + subIndex
							: optionId(active)
						: undefined
				}
				data-value={props.value}
				title={props.valueTitle}
				disabled={props.disabled}
				onClick={() => (open ? setOpen(false) : show())}
				onBlur={() => setOpen(false)}
				onKeyDown={event => {
					if (open && submenu && subIndex !== null) {
						const next = nextIndex(subIndex, event.key, submenu.options.length);
						if (event.key === 'Tab') return;
						event.preventDefault();
						event.stopPropagation();
						if (event.key === 'Escape' || event.key === 'ArrowRight')
							setSubIndex(null);
						else if (event.key === 'Enter' || event.key === ' ')
							chooseSub(subIndex);
						else if (next !== null) setSubIndex(next);
						return;
					}
					if (
						open &&
						submenu &&
						active === props.options.length &&
						event.key === 'ArrowLeft'
					) {
						event.preventDefault();
						showSubmenu();
						return;
					}

					if (
						event.key.length === 1 &&
						event.key !== ' ' &&
						!event.ctrlKey &&
						!event.metaKey &&
						!event.altKey
					) {
						const now = Date.now();
						const text =
							(now - typed.current.at < typeAheadMs ? typed.current.text : '') +
							event.key;
						typed.current = {text, at: now};
						const match = typeAheadIndex(
							props.options.map(option => option.label),
							open ? active : selected,
							text,
						);
						if (match !== null) {
							event.preventDefault();
							if (!open) show();
							setActive(match);
						}
						return;
					}
					// Any other key ends the search, so letters typed after Enter start a new one.
					typed.current.text = '';
					if (!open) {
						if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
							event.preventDefault();
							show();
						}
						return;
					}
					if (event.key === 'Escape') {
						event.preventDefault();
						event.stopPropagation();
						setOpen(false);
						props.onEscape?.();
						return;
					}
					if (event.key === 'Enter' || event.key === ' ') {
						event.preventDefault();
						choose(active);
						return;
					}
					const next = nextIndex(active, event.key, count);
					if (next !== null) {
						event.preventDefault();
						setActive(next);
					}
				}}
			>
				<span className="dropdown-value">
					{props.valueLabel ??
						current?.label ??
						props.placeholder ??
						props.value}
				</span>
			</button>
			<ul
				ref={list}
				id={listId}
				role="listbox"
				className="dropdown-list"
				aria-label={props['aria-label']}
				hidden={!open}
				style={open && placement ? placement : undefined}
			>
				{props.heading && (
					<li role="presentation" className="dropdown-heading">
						{props.heading}
					</li>
				)}
				{props.options.map((option, index) => (
					<li
						key={option.value}
						id={optionId(index)}
						role="option"
						className="dropdown-option"
						aria-selected={option.value === props.value}
						data-value={option.value}
						data-action={option.select ? true : undefined}
						data-active={index === active || undefined}
						onMouseDown={event => event.preventDefault()}
						onPointerMove={event => {
							// Opening or scrolling the list beneath a resting pointer keeps the keyboard choice.
							if (event.movementX || event.movementY) {
								setSubIndex(null);
								setActive(index);
							}
						}}
						onClick={() => choose(index)}
					>
						{option.description ? (
							<>
								<span className="dropdown-option-label">{option.label}</span>
								<span className="dropdown-option-description">
									{option.description}
								</span>
							</>
						) : (
							option.label
						)}
					</li>
				))}
				{submenu && (
					<li
						role="option"
						id={optionId(props.options.length)}
						aria-selected={false}
						className="dropdown-option effort-row"
						data-active={active === props.options.length || undefined}
						onMouseDown={e => e.preventDefault()}
						onPointerMove={showSubmenu}
						onClick={showSubmenu}
					>
						<span aria-hidden="true">‹</span> {submenu.label}{' '}
						<span>
							{submenu.options.find(o => o.value === submenu.value)?.label ??
								submenu.value}
						</span>
					</li>
				)}
			</ul>
			{open && submenu && subIndex !== null && (
				<ul
					id={listId + '-sub'}
					role="listbox"
					aria-label={submenu.label}
					className="dropdown-list effort-list"
				>
					{submenu.options.map((o, i) => (
						<li
							key={o.value}
							id={listId + '-sub-' + i}
							role="option"
							className="dropdown-option"
							title={o.description}
							data-value={o.value}
							data-active={subIndex === i || undefined}
							aria-selected={o.value === submenu.value}
							onPointerMove={() => setSubIndex(i)}
							onMouseDown={e => e.preventDefault()}
							onClick={() => chooseSub(i)}
						>
							{o.label}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
