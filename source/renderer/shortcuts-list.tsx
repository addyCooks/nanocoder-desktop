import * as React from 'react';
import {
	defaultKeyboardBindings,
	FIND_SHORTCUT,
	formatKeyboardChord,
	type KeyboardAction,
	type KeyboardBindings,
	keyboardActionLabels,
	keyboardActions,
} from '@/shared/keyboard';

function ShortcutRow({label, keys}: {label: string; keys: React.ReactNode}) {
	return (
		<div className="shortcut-row">
			<dt>{label}</dt>
			<dd>{keys}</dd>
		</div>
	);
}

export function ShortcutsList({
	mac,
	bindings = defaultKeyboardBindings,
	renderBinding,
}: {
	mac: boolean;
	bindings?: KeyboardBindings;
	renderBinding?: (action: KeyboardAction, chord: string) => React.ReactNode;
}) {
	const list = (
		<dl className="shortcut-list">
			{keyboardActions.map(action => {
				const chord = formatKeyboardChord(bindings[action], mac);
				return (
					<ShortcutRow
						key={action}
						label={keyboardActionLabels[action]}
						keys={
							renderBinding ? renderBinding(action, chord) : <kbd>{chord}</kbd>
						}
					/>
				);
			})}
			<ShortcutRow
				label="find in focused panel or conversation"
				keys={<kbd>{formatKeyboardChord(FIND_SHORTCUT, mac)}</kbd>}
			/>
			<ShortcutRow
				label="go to file"
				keys={<kbd>{formatKeyboardChord('Mod+P', mac)}</kbd>}
			/>
			<ShortcutRow
				label="send message"
				keys={<kbd>{formatKeyboardChord('Enter', mac)}</kbd>}
			/>
			<ShortcutRow
				label="insert a newline"
				keys={<kbd>{formatKeyboardChord('Shift+Enter', mac)}</kbd>}
			/>
			<ShortcutRow
				label="stash or restore draft"
				keys={<kbd>{formatKeyboardChord('Mod+S', mac)}</kbd>}
			/>
			<ShortcutRow
				label="close a menu or dialog"
				keys={<kbd>{formatKeyboardChord('Escape', mac)}</kbd>}
			/>
			<ShortcutRow
				label="keyboard shortcuts"
				keys={<kbd>{formatKeyboardChord('?', mac)}</kbd>}
			/>
			<ShortcutRow
				label="choose an option in the focused approval request"
				keys={<kbd>1–9</kbd>}
			/>
			<ShortcutRow
				label="focus the next workspace region"
				keys={<kbd>{formatKeyboardChord('F6', mac)}</kbd>}
			/>
			<ShortcutRow
				label="focus the previous workspace region"
				keys={<kbd>{formatKeyboardChord('Shift+F6', mac)}</kbd>}
			/>
			<ShortcutRow
				label="move focus from the browser"
				keys={<kbd>{formatKeyboardChord('Mod+F6', mac)}</kbd>}
			/>
			<ShortcutRow
				label="leave terminal input"
				keys={<kbd>{formatKeyboardChord('Control+Shift+Tab', mac)}</kbd>}
			/>
		</dl>
	);
	return renderBinding ? (
		list
	) : (
		<div
			className="shortcut-scroll"
			role="region"
			aria-label="workspace shortcuts"
			tabIndex={0}
		>
			{list}
		</div>
	);
}
