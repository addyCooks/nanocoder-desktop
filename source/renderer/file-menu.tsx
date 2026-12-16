import * as React from 'react';

export function useFileMenu(
	root: string | undefined,
	copy: (text: string) => void,
	open: (path: string) => void,
) {
	const menu = React.useRef<HTMLDivElement>(null);
	const trigger = React.useRef<HTMLElement | null>(null);
	const show = (event: React.MouseEvent | React.KeyboardEvent) => {
		const target = (event.target as Element).closest<HTMLElement>(
			'[data-file-path]',
		);
		const path = target?.dataset.filePath;
		const popup = menu.current;
		if (!target || !path || !popup) return;
		event.preventDefault();
		trigger.current = target;
		const box = target.getBoundingClientRect();
		const x = 'clientX' in event ? event.clientX : box.left;
		const y = 'clientY' in event ? event.clientY : box.bottom;
		popup.dataset.kind = target.dataset.fileKind ?? '';
		popup.showPopover();
		popup.style.left =
			Math.max(4, Math.min(x, innerWidth - popup.offsetWidth - 4)) + 'px';
		popup.style.top =
			Math.max(4, Math.min(y, innerHeight - popup.offsetHeight - 4)) + 'px';
		popup.querySelector<HTMLButtonElement>('button:enabled')?.focus();
	};
	const close = () => {
		menu.current?.hidePopover();
		trigger.current?.focus({preventScroll: true});
	};
	const choose = (kind: 'full' | 'relative' | 'name') => {
		const path = trigger.current?.dataset.filePath;
		close();
		if (!path) return;
		if (kind === 'name') copy(path.split('/').at(-1) ?? path);
		else if (kind === 'relative') copy(path);
		else if (root) {
			const sep = root.startsWith('/') ? '/' : '\\';
			copy(
				(root.endsWith(sep) ? root : root + sep) + path.replaceAll('/', sep),
			);
		}
	};
	return {
		onContextMenu: show,
		onKeyDown: (event: React.KeyboardEvent) => {
			if (
				event.key === 'ContextMenu' ||
				(event.shiftKey && event.key === 'F10')
			)
				show(event);
		},
		menu: (
			<div
				ref={menu}
				popover="auto"
				role="menu"
				aria-label="File actions"
				className="project-menu file-menu"
				onKeyDown={event => {
					const buttons = Array.from(
						event.currentTarget.querySelectorAll<HTMLButtonElement>(
							'button:enabled',
						),
					).filter(button => button.checkVisibility());
					const index = buttons.indexOf(event.target as HTMLButtonElement);
					if (event.key === 'Tab') {
						event.currentTarget.hidePopover();
						return;
					}
					if (event.key === 'Escape') close();
					else if (event.key === 'ArrowDown')
						buttons[(index + 1) % buttons.length]?.focus();
					else if (event.key === 'ArrowUp')
						buttons[(index + buttons.length - 1) % buttons.length]?.focus();
					else if (event.key === 'Home') buttons[0]?.focus();
					else if (event.key === 'End') buttons.at(-1)?.focus();
					else return;
					event.preventDefault();
					event.stopPropagation();
				}}
			>
				<button
					type="button"
					role="menuitem"
					disabled={!root}
					onClick={() => choose('full')}
				>
					Copy full path
				</button>
				<button
					type="button"
					role="menuitem"
					onClick={() => choose('relative')}
				>
					Copy relative path
				</button>
				<button type="button" role="menuitem" onClick={() => choose('name')}>
					Copy file name
				</button>
				<button
					type="button"
					role="menuitem"
					className="open-file-tab"
					onClick={() => {
						const path = trigger.current?.dataset.filePath;
						close();
						if (path) open(path);
					}}
				>
					Open in new tab
				</button>
			</div>
		),
	};
}
