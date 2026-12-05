import {
	ChevronDown,
	ExternalLink,
	FileText,
	FolderOpen,
	Paperclip,
	X,
} from 'lucide-react';
import type * as React from 'react';
import {CodeView} from '@/renderer/code-view';
import {formatSize} from '@/renderer/file-tree';
import type {PreviewState} from '@/renderer/files-controller';
import {Button, Loading} from '@/renderer/ui';
import {displayName, type FilePreview as Preview} from '@/shared/files';

const ENCODINGS = {
	'utf-8': 'UTF-8',
	'utf-8-bom': 'UTF-8 with byte order mark',
	'utf-16le': 'UTF-16 (little endian)',
	'utf-16be': 'UTF-16 (big endian)',
} as const;

const REASONS: Record<Extract<Preview, {kind: 'metadata'}>['reason'], string> =
	{
		binary: 'binary file',
		'too-large': 'too large to preview',
		'unsupported-encoding': 'unsupported text encoding',
		'not-a-file': 'not a regular file',
		'outside-project': 'outside the project',
		unreadable: 'could not be read',
	};

function previewName(preview: PreviewState): string {
	return displayName(
		preview.value?.name ?? preview.path.split('/').at(-1) ?? preview.path,
	);
}

function scrollMetadata(event: React.KeyboardEvent<HTMLDivElement>): void {
	if (
		(event.key !== 'ArrowDown' && event.key !== 'ArrowUp') ||
		event.altKey ||
		event.ctrlKey ||
		event.metaKey ||
		event.shiftKey
	)
		return;
	const region = event.currentTarget;
	const previousTop = region.scrollTop;
	const lineHeight = Number.parseFloat(getComputedStyle(region).lineHeight);
	region.scrollTop += event.key === 'ArrowDown' ? lineHeight : -lineHeight;
	if (region.scrollTop !== previousTop) event.preventDefault();
}

export function FilePreviewHeader({
	preview,
	attachReason,
	onAttach,
	onOpenEditor,
	onReveal,
	onClose,
}: {
	preview: PreviewState;
	attachReason: string | null;
	onAttach(path: string): void;
	onOpenEditor(path: string, line?: number): void;
	onReveal(path: string): void;
	onClose(): void;
}): React.ReactElement {
	const value = preview.value;
	const name = previewName(preview);
	return (
		<header className="file-preview-header">
			<details key={preview.path} className="file-preview-info">
				<summary
					aria-label={`file details for ${name}`}
					title="full path and file details"
				>
					<FileText size={15} aria-hidden="true" />
					<span>{name}</span>
					<ChevronDown size={12} aria-hidden="true" />
				</summary>
				<div
					className="file-preview-details"
					role="region"
					aria-label="file metadata"
					onKeyDown={scrollMetadata}
					tabIndex={0}
				>
					<p className="file-preview-path">{displayName(preview.path)}</p>
					{value && (
						<p className="file-preview-meta">
							{value.kind === 'metadata' && !value.size
								? 'size unknown'
								: formatSize(value.size)}
							{value.kind === 'text' && ` · ${ENCODINGS[value.encoding]}`}
							{preview.line !== undefined && ` · line ${preview.line}`}
							{value.kind === 'text' &&
								!value.highlight &&
								' · no highlighting (large file)'}
						</p>
					)}
				</div>
			</details>
			<div
				className="file-preview-actions"
				role="group"
				aria-label="file actions"
			>
				<Button
					aria-label="open in editor"
					title="open in editor"
					onClick={() => onOpenEditor(preview.path, preview.line)}
				>
					<ExternalLink size={14} aria-hidden="true" /> Open
				</Button>
				<Button
					aria-label="attach to chat"
					title={attachReason ?? 'attach to chat'}
					disabled={attachReason !== null || value?.kind !== 'text'}
					onClick={() => onAttach(preview.path)}
				>
					<Paperclip size={15} aria-hidden="true" />
				</Button>
				<Button
					aria-label="reveal"
					title="reveal in file manager"
					onClick={() => onReveal(preview.path)}
				>
					<FolderOpen size={15} aria-hidden="true" />
				</Button>
				<Button
					aria-label="close preview"
					title="close preview"
					onClick={onClose}
				>
					<X size={15} aria-hidden="true" />
				</Button>
			</div>
		</header>
	);
}

export function FilePreview({
	preview,
	attachReason,
}: {
	preview: PreviewState;
	attachReason: string | null;
}): React.ReactElement {
	const value = preview.value;
	return (
		<section
			className="file-preview"
			tabIndex={-1}
			data-region-focus-restore=""
			aria-label={`preview of ${previewName(preview)}`}
		>
			{attachReason && value?.kind === 'text' && (
				<p className="files-hint">cannot attach this file: {attachReason}</p>
			)}
			{preview.status === 'loading' && <Loading>reading the file…</Loading>}
			{preview.status === 'error' && <p role="alert">{preview.error}</p>}
			{value?.kind === 'text' && (
				<CodeView
					text={value.text}
					path={value.path}
					highlight={value.highlight}
					label={`contents of ${displayName(value.path)}`}
					line={preview.line}
					revision={preview.openRevision}
				/>
			)}
			{value?.kind === 'metadata' && (
				<div className="preview-metadata" role="status">
					<p className="preview-metadata-reason">
						not previewed: {REASONS[value.reason]}
					</p>
					<p>{value.detail}</p>
				</div>
			)}
		</section>
	);
}
