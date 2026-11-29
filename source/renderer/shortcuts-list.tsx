import * as React from 'react';

function ShortcutRow({label, keys}: {label: string; keys: React.ReactNode}) {
	return (
		<div className="shortcut-row">
			<dt>{label}</dt>
			<dd>{keys}</dd>
		</div>
	);
}

export function ShortcutsList({mac, note}: {mac: boolean; note?: string}) {
	const modifier = mac ? '⌘' : 'Ctrl+';
	return (
		<>
			<p className="dialog-note">
				{note ?? 'actions remain available as labelled buttons.'}
			</p>
			<dl className="shortcut-list">
				<ShortcutRow
					label="command palette"
					keys={<kbd>{`${modifier}K`}</kbd>}
				/>
				<ShortcutRow label="new thread" keys={<kbd>{`${modifier}N`}</kbd>} />
				<ShortcutRow
					label="find in conversation or open diff"
					keys={<kbd>{`${modifier}F`}</kbd>}
				/>
				<ShortcutRow label="go to file" keys={<kbd>{`${modifier}P`}</kbd>} />
				<ShortcutRow label="send message" keys={<kbd>Enter</kbd>} />
				<ShortcutRow label="insert a newline" keys={<kbd>Shift+Enter</kbd>} />
				<ShortcutRow label="close a menu or dialog" keys={<kbd>Esc</kbd>} />
				<ShortcutRow label="keyboard shortcuts" keys={<kbd>?</kbd>} />
				<ShortcutRow
					label="approval, while its request has focus"
					keys={<kbd>1-9 (offered options only)</kbd>}
				/>
			</dl>
		</>
	);
}
