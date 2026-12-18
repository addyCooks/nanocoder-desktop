import {Search} from 'lucide-react';
import * as React from 'react';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {
	emptyFilePickerState,
	FilePickerController,
	type FilePickerState,
	formatTruncationNotice,
} from '@/renderer/file-picker-controller';
import {FileTypeIcon} from '@/renderer/file-type-icon';
import {parentPath} from '@/renderer/files-controller';
import {Icon} from '@/renderer/icons';
import {Loading} from '@/renderer/ui';
import {displayName} from '@/shared/files';

export function FileSearch({
	onOpenUrl,
	projectId,
	onSelect,
	onEscape,
	onBlur,
	inputRef,
	children,
}: {
	projectId: string | null;
	onOpenUrl?(url: string): void;
	onSelect(path: string): void;
	onEscape(): void;
	onBlur(): void;
	inputRef: React.RefObject<HTMLInputElement | null>;
	children: React.ReactNode;
}): React.ReactElement {
	const [state, setState] = useState<FilePickerState>(() =>
		emptyFilePickerState(projectId),
	);
	const controller = useRef<FilePickerController | null>(null);

	useEffect(() => {
		const next = new FilePickerController(window.desktop.files, setState);
		controller.current = next;
		next.setProject(projectId);
		return () => {
			next.dispose();
			controller.current = null;
		};
	}, [projectId]);

	const prefix = React.useId();
	const activeId =
		state.selectedIndex >= 0 && state.entries[state.selectedIndex]
			? `${prefix}-option-${state.selectedIndex}`
			: undefined;

	useLayoutEffect(() => {
		if (activeId)
			document.getElementById(activeId)?.scrollIntoView({block: 'nearest'});
	}, [activeId]);

	const choose = (path: string | undefined) => {
		if (!path) return;
		controller.current?.close();
		onSelect(path);
	};

	const truncation = formatTruncationNotice(state.reasons);

	return (
		<div className="files-explorer">
			<div
				className="palette-search"
				onBlur={event => {
					if (!event.currentTarget.contains(event.relatedTarget)) onBlur();
				}}
			>
				<Search className="file-search-icon" size={14} aria-hidden="true" />
				<input
					ref={inputRef}
					role="combobox"
					aria-label={
						onOpenUrl
							? 'Search files or enter a URL'
							: 'find a file in this project'
					}
					aria-expanded={state.entries.length > 0}
					aria-autocomplete="list"
					aria-controls={state.entries.length ? `${prefix}-results` : undefined}
					aria-activedescendant={activeId}
					value={state.query}
					placeholder={
						onOpenUrl ? 'Search files or enter a URL' : 'search files'
					}
					onChange={event => {
						const query = event.target.value;
						if (!query) controller.current?.close();
						else if (state.open) controller.current?.setQuery(query);
						else controller.current?.open(query);
					}}
					onKeyDown={event => {
						if (
							event.nativeEvent.isComposing ||
							event.nativeEvent.keyCode === 229
						)
							return;
						if (event.key === 'Escape') {
							event.preventDefault();
							controller.current?.close();
							onEscape();
						} else if (event.key === 'ArrowDown') {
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
							const query = event.currentTarget.value.trim();
							if (
								onOpenUrl &&
								/^(https?:\/\/|localhost[:/]|127\.0\.0\.1[:/]|[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(:\d+)?(?:\/|$))/i.test(
									query,
								) &&
								(!state.entries.length || query.includes('://'))
							)
								onOpenUrl(query);
							else choose(controller.current?.selectedEntry()?.path);
						}
					}}
				/>
				{state.query && (
					<button
						type="button"
						aria-label="clear file search"
						className="file-search-clear"
						onClick={() => {
							controller.current?.close();
							inputRef.current?.focus();
						}}
					>
						<Icon name="close" size={14} />
					</button>
				)}
			</div>
			{truncation && (
				<p className="file-picker-notice" role="status">
					{truncation}
				</p>
			)}
			<div hidden={state.open}>{children}</div>
			{state.error ? (
				<p className="palette-empty" role="alert">
					{state.error}
				</p>
			) : state.entries.length > 0 ? (
				<div
					id={`${prefix}-results`}
					role="listbox"
					aria-label="matching project files"
					className="palette-results"
				>
					{state.entries.map((entry, index) => {
						const directory = parentPath(entry.path);
						const selected = index === state.selectedIndex;
						return (
							<div
								key={entry.path}
								id={`${prefix}-option-${index}`}
								role="option"
								aria-label={displayName(entry.path)}
								tabIndex={-1}
								aria-selected={selected}
								className="palette-option file-picker-option"
								title={displayName(entry.path)}
								onPointerMove={() => controller.current?.selectIndex(index)}
								onMouseDown={event => event.preventDefault()}
								onClick={() => choose(entry.path)}
								onKeyDown={event => {
									if (event.key === 'Enter') choose(entry.path);
								}}
							>
								<span className="file-picker-name">
									<FileTypeIcon path={entry.path} />
									{displayName(entry.name)}
								</span>
								{directory && (
									<span className="file-picker-dir">
										<bdi>{displayName(directory)}</bdi>
									</span>
								)}
							</div>
						);
					})}
				</div>
			) : state.open ? (
				state.status === 'loading' ? (
					<Loading className="palette-empty">searching project files…</Loading>
				) : (
					<p className="palette-empty" role="status">
						no matching files in this project.
					</p>
				)
			) : null}
		</div>
	);
}
