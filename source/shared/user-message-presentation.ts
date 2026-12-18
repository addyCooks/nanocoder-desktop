export interface SentFileAttachment {
	name: string;
	mimeType?: string;
}

export interface UserMessagePresentation {
	attachmentSummary?: (string | SentFileAttachment)[];
	displayText?: string;
}

type Message = UserMessagePresentation & {text: string};

export function joinUserMessagePresentation(
	previous: Message,
	next: Message,
): UserMessagePresentation {
	const attachmentSummary = next.attachmentSummary
		? [...(previous.attachmentSummary ?? []), ...next.attachmentSummary]
		: previous.attachmentSummary;
	return {
		...(attachmentSummary && {attachmentSummary}),
		...(previous.displayText !== undefined || next.displayText !== undefined
			? {
					displayText:
						(previous.displayText ?? previous.text) +
						(next.displayText ?? next.text),
				}
			: {}),
	};
}
