import {File, FileCode, FileImage, FileText} from 'lucide-react';
import * as React from 'react';
import {languageKey} from '@/renderer/code-languages';
import {displayName} from '@/shared/files';
import type {
	SentFileAttachment,
	UserMessagePresentation,
} from '@/shared/user-message-presentation';

const TYPES = {
	pdf: {label: 'PDF', Icon: FileText},
	image: {label: 'Image', Icon: FileImage},
	code: {label: 'Code', Icon: FileCode},
	text: {label: 'Text file', Icon: FileText},
	file: {label: 'File', Icon: File},
};

function fileType({name, mimeType}: SentFileAttachment): keyof typeof TYPES {
	const mime = mimeType?.split(';', 1)[0].trim().toLowerCase();
	if (mime?.startsWith('image/')) return 'image';
	if (mime === 'application/pdf') return 'pdf';
	if (!mime || mime === 'application/octet-stream' || mime === 'text/plain') {
		if (/\.pdf$/iu.test(name)) return 'pdf';
		if (
			(!mime || mime === 'application/octet-stream') &&
			/\.(avif|bmp|gif|ico|jpe?g|png|webp)$/iu.test(name)
		)
			return 'image';
	}
	if (
		!mime ||
		mime.startsWith('text/') ||
		mime === 'application/octet-stream'
	) {
		const language = languageKey(name);
		if (language && language !== 'markdown') return 'code';
		if (mime?.startsWith('text/') || /\.(txt|mdx?|markdown|log)$/iu.test(name))
			return 'text';
	}
	if (/^application\/(?:json|xml|javascript)$/u.test(mime ?? '')) return 'code';
	return 'file';
}

function SentFile({file}: {file: SentFileAttachment}) {
	const name = displayName(file.name);
	const kind = fileType(file);
	const {Icon, label} = TYPES[kind];
	return (
		<li className="stream-file" data-file-kind={kind}>
			<span className="stream-file-icon">
				<Icon size={16} aria-hidden="true" />
			</span>
			<span className="stream-file-info">
				<span className="stream-file-name" title={name} dir="auto">
					{name}
				</span>
				<span className="stream-file-type">{label}</span>
			</span>
		</li>
	);
}

export const SentAttachments = React.memo(function SentAttachments({
	attachmentSummary,
}: Pick<UserMessagePresentation, 'attachmentSummary'>) {
	if (!attachmentSummary?.length) return null;
	return (
		<ul className="stream-attachments" aria-label="Attachments" role="list">
			{attachmentSummary.map((attachment, index) =>
				typeof attachment === 'string' ? (
					<li className="stream-plain" key={`${index}:${attachment}`}>
						{attachment}
					</li>
				) : (
					<SentFile key={`${index}:${attachment.name}`} file={attachment} />
				),
			)}
		</ul>
	);
});
