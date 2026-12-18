import {pathToFileURL} from 'node:url';
import type {ContentBlock} from '@agentclientprotocol/sdk';
import {PAGE_DATA_LABEL} from '@/main/browser/page-data';
import {type FileService, sniffImage} from '@/main/files/file-service';
import {IpcFailure} from '@/main/ipc/handle-request';
import type {ProjectInfo, PromptAttachment} from '@/shared/ipc';
import {MAX_IMAGE_DATA, MAX_PROMPT_IMAGES} from '@/shared/ipc';

import {reviewedPageTitle} from '@/shared/page-title';
import type {UserMessagePresentation} from '@/shared/user-message-presentation';

export interface ResolvedAttachments {
	// Content for this prompt only; nothing here is stored (CHAT-16).
	blocks: ContentBlock[];
	// Display metadata in prompt order, without any file contents.
	summary: NonNullable<UserMessagePresentation['attachmentSummary']>;
}

const refuse = (path: string, why: string) =>
	new IpcFailure('VALIDATION', `${path} cannot be attached: ${why}`);

// Files are checked through the file service, so an attachment gets exactly the
// same refusals as the browser: nothing outside the project, nothing in .git,
// only bounded text and supported images (FILE-08, SEC-03). With embedded context the
// text travels in the prompt; otherwise Nanocoder reads the linked file back
// through the checked fs/read_text_file handler.
export interface BrowserPages {
	current(projectId: string): {url: string; title: string} | null;
}

export async function resolveAttachments(
	files: FileService,
	project: ProjectInfo,
	attachments: PromptAttachment[],
	embedded: boolean,
	pages?: BrowserPages,
): Promise<ResolvedAttachments> {
	const blocks: ContentBlock[] = [];
	const summary: ResolvedAttachments['summary'] = [];
	let images = 0;
	const addImage = (
		data: string,
		mimeType: string,
		{label, name = label, note}: {label: string; name?: string; note?: string},
	) => {
		if (!project.trusted)
			throw new IpcFailure(
				'DENIED',
				'Trust this project before attaching an image.',
			);
		if (++images > MAX_PROMPT_IMAGES)
			throw refuse(label, 'attach at most four images per prompt');
		if (data.length > MAX_IMAGE_DATA)
			throw refuse(label, 'choose an image under 3 MiB');
		const bytes = Buffer.from(data, 'base64');
		if (
			!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(
				mimeType,
			) ||
			sniffImage(bytes) !== mimeType ||
			bytes.toString('base64') !== data
		)
			throw refuse(label, 'choose a valid PNG, JPEG, GIF or WebP image');
		if (note)
			blocks.push({
				type: 'text',
				text: 'User annotation for the next image: ' + note,
			});
		blocks.push({type: 'image', data, mimeType});
		summary.push({name, mimeType});
	};
	for (const item of attachments) {
		if (item.kind === 'image') {
			addImage(item.data, item.mimeType, {
				label: 'image ' + (images + 1),
				note: item.note,
			});
			continue;
		}
		if (item.kind === 'browser-page') {
			if (!pages)
				throw new IpcFailure('VALIDATION', 'The browser page is unavailable');
			const current = pages.current(project.id);
			if (!current)
				throw refuse('browser page', 'no page is open in the browser');
			const title = reviewedPageTitle(current.title);
			if (
				current.url !== item.url ||
				(item.expectedTitle !== undefined && item.expectedTitle !== title)
			)
				throw refuse('browser page', 'the page changed, so send it again');
			blocks.push({
				type: 'text',
				text: `Browser page (${PAGE_DATA_LABEL}):\nTitle: ${title}\nURL: ${current.url}`,
			});
			summary.push(`browser page: ${new URL(current.url).host}`);
			continue;
		}
		if (item.kind === 'citation') {
			const quoted = item.quote
				.split(/\r?\n/u)
				.map(line => `> ${line}`)
				.join('\n');
			blocks.push({
				type: 'text',
				text: `Passage cited from an earlier reply:\n${quoted}${item.comment ? `\n\n${item.comment}` : ''}`,
			});
			// The passage is not repeated here: this line is saved with the message.
			summary.push('cited passage');
			continue;
		}
		if (item.kind === 'file') {
			const preview = await files.preview({
				projectId: project.id,
				path: item.path,
			});
			if (preview.kind === 'image') {
				addImage(preview.data, preview.mime, {
					label: preview.path,
					name: preview.name,
				});
				continue;
			}
			if (preview.kind !== 'text')
				throw refuse(
					item.path,
					preview.detail
						.replace(/\.$/u, '')
						.replace(/^./u, c => c.toLowerCase()),
				);
			const {resolved} = await files.locate(project.id, item.path);
			const uri = pathToFileURL(resolved.real).href;
			blocks.push(
				embedded
					? {
							type: 'resource',
							resource: {uri, mimeType: 'text/plain', text: preview.text},
						}
					: {
							type: 'resource_link',
							uri,
							name: preview.path,
							mimeType: 'text/plain',
							size: preview.size,
						},
			);
			summary.push({name: preview.name, mimeType: 'text/plain'});
			continue;
		}
		// A comment may be on a file that was deleted, so the file need not exist,
		// but it gets the same trust, containment and .git refusals as a file.
		if (!item.path) throw refuse(item.path, 'it is not a project file');
		await files.checkPath(project.id, item.path);
		const range =
			item.startLine === item.endLine
				? `line ${item.startLine}`
				: `lines ${item.startLine}-${item.endLine}`;
		const quoted = item.excerpt
			? `${item.excerpt
					.replace(/\r?\n$/u, '')
					.split(/\r?\n/u)
					.map(line => `> ${line}`)
					.join('\n')}\n`
			: '';
		blocks.push({
			type: 'text',
			text: `Review comment on ${item.path}, ${range} (${item.side} changes):\n${quoted}${item.comment}`,
		});
		summary.push(
			`review comment: ${item.path}:${item.startLine}-${item.endLine}`,
		);
	}
	return {blocks, summary};
}
