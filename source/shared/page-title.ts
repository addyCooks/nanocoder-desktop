export const oneLine = (text: string, limit: number): string =>
	text
		.replace(/[\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, limit);

export const PAGE_TITLE_LIMIT = 200;

export const reviewedPageTitle = (title: string): string =>
	oneLine(title, PAGE_TITLE_LIMIT);
