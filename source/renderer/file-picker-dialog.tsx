import * as React from 'react';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {DialogShell} from '@/renderer/dialog-shell';
import {
	emptyFilePickerState,
	FilePickerController,
	type FilePickerState,
	formatTruncationNotice,
} from '@/renderer/file-picker-controller';
import {keyHint} from '@/renderer/overlay-model';
import {displayName} from '@/shared/files';

export interface FilePickerDialogProps {
	projectId: string | null;
	onSelect(path: string): void;
}

function splitDirectory(filePath: string): {name: string; directory: string} {
	const index = filePath.lastIndexOf('/');
	if (index < 0) return {name: filePath, directory: ''};
	return {
		name: filePath.slice(index + 1),
		directory: filePath.slice(0, index),
	};
}

export function FilePickerDialog({
	projectId,
	onSelect,
	onClose,
}: FilePickerDialogProps & {onClose(): void}): React.ReactElement {
	const [state, setState] = useState<FilePickerState>(() =>
		emptyFilePickerState(projectId),
	);
	const controller = useRef<FilePickerController | null>(null);

	useEffect(() => {
		const next = new FilePickerController(window.desktop.files, setState);
		controller.current = next;
		return () => {
			next.dispose();
			controller.current = null;
		};
	}, []);

	useEffect(() => {
		const current = controller.current;
		if (!current) return;
		current.setProject(projectId);
		if (projectId) current.open();
		else current.close();
		return () => current.close();
	}, [projectId]);

	const activeId =
		state.selectedIndex >= 0 && state.entries[state.selectedIndex]
			? `file-picker-option-${state.selectedIndex}`
			: undefined;

	useLayoutEffect(() => {
		if (activeId)
			document.getElementById(activeId)?.scrollIntoView({block: 'nearest'});
	}, [activeId]);

	const choose = (path: string | undefined) => {
		if (!path) return;
		onSelect(path);
	};

	const truncation = formatTruncationNotice(state.reasons);

	return (
		<DialogShell
			title="go to file"
			closeLabel="close file picker"
			onClose={onClose}
			className="dialog-shell--palette"
		>
			<div className="palette-search">
				<input
					data-autofocus
					role="combobox"
					aria-label="find a file in this project"
					aria-expanded={state.entries.length > 0}
					aria-autocomplete="list"
					aria-controls={
						state.entries.length ? 'file-picker-results' : undefined
					}
					aria-activedescendant={activeId}
					value={state.query}
					placeholder="find a file in this project…"
					onChange={event => controller.current?.setQuery(event.target.value)}
					onKeyDown={event => {
						if (
							event.nativeEvent.isComposing ||
							event.nativeEvent.keyCode === 229
						)
							return;
						if (event.key === 'ArrowDown') {
							event.preventDefault();
							controller.current?.move(1);
						} else if (event.key === 'ArrowUp') {
							event.preventDefault();
							controller.current?.move(-1);
						} else if (event.key === 'Home' && state.entries.length > 0) {
							event.preventDefault();
							controller.current?.move('home');
						} else if (event.key === 'End' && state.entries.length > 0) {
							event.preventDefault();
							controller.current?.move('end');
						} else if (event.key === 'Enter') {
							event.preventDefault();
							choose(controller.current?.selectedEntry()?.path);
						}
					}}
				/>
			</div>
			{truncation && (
				<p className="file-picker-notice" role="status">
					{truncation}
				</p>
			)}
			{state.error ? (
				<p className="palette-empty" role="alert">
					{state.error}
				</p>
			) : state.entries.length > 0 ? (
				<div
					id="file-picker-results"
					role="listbox"
					aria-label="matching project files"
					className="palette-results"
				>
					{state.entries.map((entry, index) => {
						const {name, directory} = splitDirectory(entry.path);
						const selected = index === state.selectedIndex;
						return (
							<div
								key={entry.path}
								id={`file-picker-option-${index}`}
								role="option"
								tabIndex={-1}
								aria-selected={selected}
								className="palette-option file-picker-option"
								onPointerMove={() => controller.current?.selectIndex(index)}
								onMouseDown={event => event.preventDefault()}
								onClick={() => choose(entry.path)}
								onKeyDown={event => {
									if (event.key === 'Enter') choose(entry.path);
								}}
							>
								<span className="file-picker-name">{displayName(name)}</span>
								{directory && (
									<span className="file-picker-dir">
										{displayName(directory)}
									</span>
								)}
							</div>
						);
					})}
				</div>
			) : state.status === 'loading' ? (
				<p className="palette-empty" role="status">
					searching project files…
				</p>
			) : (
				<p className="palette-empty" role="status">
					no matching files in this project.
				</p>
			)}
			<p className="overlay-hint">{keyHint('↑↓ move · ↵ open · esc close')}</p>
		</DialogShell>
	);
}
