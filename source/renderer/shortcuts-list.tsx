import * as React from 'react';

function ShortcutRow({label, keys}: {label: string; keys: React.ReactNode}) {
	return (
		<div className="shortcut-row">
			<dt>{label}</dt>
			<dd>{keys}</dd>
		</div>
	);
}

export function ShortcutsList({mac}: {mac: boolean}) {
	const modifier = mac ? '⌘' : 'Ctrl+';
	return (
		<dl className="shortcut-list">
			<ShortcutRow label="command palette" keys={<kbd>{`${modifier}K`}</kbd>} />
			<ShortcutRow label="new thread" keys={<kbd>{`${modifier}N`}</kbd>} />
			<ShortcutRow
				label="find in conversation or open diff"
				keys={<kbd>{`${modifier}F`}</kbd>}
			/>
			<ShortcutRow label="go to file" keys={<kbd>{`${modifier}P`}</kbd>} />
			<ShortcutRow label="send message" keys={<kbd>Enter</kbd>} />
			<ShortcutRow label="insert a newline" keys={<kbd>Shift+Enter</kbd>} />
			<ShortcutRow
				label="stash or restore draft"
				keys={<kbd>{`${modifier}S`}</kbd>}
			/>
			<ShortcutRow label="close a menu or dialog" keys={<kbd>Esc</kbd>} />
			<ShortcutRow label="keyboard shortcuts" keys={<kbd>?</kbd>} />
			<ShortcutRow
				label="choose an option in the focused approval request"
				keys={<kbd>1–9</kbd>}
			/>
		</dl>
	);
}
