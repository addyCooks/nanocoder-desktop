import {
	ChevronDown,
	ExternalLink,
	FileText,
	FolderOpen,
	Image as ImageIcon,
	Paperclip,
	Save,
	WrapText,
	X,
} from 'lucide-react';
import * as React from 'react';
import {CodeView} from '@/renderer/code-view';
import {formatSize} from '@/renderer/file-tree';
import type {PreviewState} from '@/renderer/files-controller';
import {commandModifier} from '@/renderer/overlay-model';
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
	wrap,
	onWrap,
	onSave,
	preview,
	attachReason,
	onAttach,
	onOpenEditor,
	onReveal,
	onClose,
}: {
	wrap: boolean;
	onWrap(): void;
	onSave(): void;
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
					data-file-path={preview.path}
					aria-haspopup="menu"
					aria-label={`file details for ${name}${preview.dirty ? ', unsaved changes' : ''}`}
					title="full path and file details"
				>
					{value?.kind === 'image' ? (
						<ImageIcon size={15} aria-hidden="true" />
					) : (
						<FileText size={15} aria-hidden="true" />
					)}
					<span>{name}</span>
					{preview.dirty && (
						<span
							className="file-preview-dirty"
							title={preview.saving ? 'saving' : 'unsaved changes'}
							aria-hidden="true"
						/>
					)}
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
							{value.kind === 'text' &&
								` · ${commandModifier(navigator.platform ?? '')}S to save`}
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
					<ExternalLink size={14} aria-hidden="true" />
					<span>Open</span>
				</Button>
				{value?.kind === 'text' && (
					<Button
						aria-label="wrap lines"
						aria-pressed={wrap}
						title="wrap lines"
						onClick={onWrap}
					>
						<WrapText size={15} aria-hidden="true" />
					</Button>
				)}
				{preview.dirty && (
					<Button
						aria-label="save file"
						title="save file"
						disabled={preview.saving}
						onClick={onSave}
					>
						<Save size={15} aria-hidden="true" />
					</Button>
				)}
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

function ImagePreview({
	value,
}: {
	value: Extract<Preview, {kind: 'image'}>;
}): React.ReactElement {
	const [size, setSize] = React.useState<string | null>(null);
	return (
		<figure className="image-preview">
			<img
				src={`data:${value.mime};base64,${value.data}`}
				alt={displayName(value.name)}
				draggable={false}
				onLoad={event =>
					setSize(
						`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`,
					)
				}
			/>
			<figcaption>
				{size && `${size} · `}
				{formatSize(value.size)}
			</figcaption>
		</figure>
	);
}

export function FilePreview({
	editorRef,
	wrap,
	preview,
	attachReason,
	onDirty,
	onSave,
}: {
	preview: PreviewState;
	attachReason: string | null;
	editorRef?: React.Ref<{save(): void}>;
	wrap?: boolean;
	onDirty?(dirty: boolean): void;
	onSave?(text: string): void;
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
			{preview.status === 'loading' && (
				<Loading className="file-preview-loading">reading the file…</Loading>
			)}
			{preview.status === 'error' && <p role="alert">{preview.error}</p>}
			{preview.saveError && (
				<p className="file-preview-save-error" role="alert">
					not saved: {preview.saveError}
				</p>
			)}
			{value?.kind === 'text' && (
				<CodeView
					editorRef={editorRef}
					wrap={wrap}
					text={value.text}
					path={value.path}
					highlight={value.highlight}
					label={`contents of ${displayName(value.path)}`}
					line={preview.line}
					revision={preview.openRevision}
					editable={onSave !== undefined}
					onDirty={onDirty}
					onSave={onSave}
				/>
			)}
			{value?.kind === 'image' && (
				<ImagePreview key={value.path} value={value} />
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
