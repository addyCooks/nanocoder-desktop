import type {EditableImage} from '@/renderer/attachments';
import {
	annotation,
	type Pin,
	type Point,
	removeBackground,
	type Size,
} from '@/renderer/image-edits';
import {MAX_IMAGE_DATA, type PromptImage} from '@/shared/ipc';

export type ImageSource = File | string | EditableImage;
export type Stroke = {
	tool: 'Box' | 'Pen' | 'Arrow' | 'Erase';
	points: Point[];
	colour: string;
	width: number;
};
export type Edits = Size & {
	strokes: Stroke[];
	pins: Pin[];
	background?: {sample?: Point; tolerance: number};
};
type Draft = {file: Blob; edits?: Edits; note: string};

// Only the flattened image and annotation cross IPC. Keep layers while the chip is live.
const drafts = new WeakMap<PromptImage, Draft>();
function blob(data: string, type: string) {
	return new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], {type});
}
export async function loadImage(
	source: ImageSource,
	projectId?: string | null,
): Promise<Draft> {
	if (typeof source === 'string') {
		const prefix = 'data:image/jpeg;base64,';
		if (!source.startsWith(prefix)) throw new Error();
		return {file: blob(source.slice(prefix.length), 'image/jpeg'), note: ''};
	}
	if ('kind' in source) {
		if (source.kind === 'image')
			return (
				drafts.get(source) ?? {
					file: blob(source.data, source.mimeType),
					note: source.note ?? '',
				}
			);
		if (!projectId) throw new Error();
		const result = await window.desktop.files.preview({
			projectId,
			path: source.path,
		});
		if (!result.ok || result.value.kind !== 'image') throw new Error();
		return {file: blob(result.value.data, result.value.mime), note: ''};
	}
	if (
		source.size > 10 * 1024 * 1024 ||
		!/^image\/(png|jpeg|webp|gif|bmp|avif|x-icon|vnd.microsoft.icon)$/.test(
			source.type,
		)
	)
		throw new Error();
	return {
		file: new Blob([await source.arrayBuffer()], {type: source.type}),
		note: '',
	};
}
export function exportImage(
	canvas: HTMLCanvasElement,
	file: Blob,
	edits: Edits,
	note: string,
) {
	const text = annotation(note, edits.pins);
	let mimeType: PromptImage['mimeType'] = 'image/png';
	let data = canvas.toDataURL(mimeType).split(',')[1];
	if (data?.length > MAX_IMAGE_DATA) {
		mimeType = 'image/webp';
		data = canvas.toDataURL(mimeType, 0.9).split(',')[1];
	}
	if (!data || data.length > MAX_IMAGE_DATA) return null;
	const image: PromptImage = {
		kind: 'image',
		mimeType,
		data,
		...(text && {note: text}),
	};
	drafts.set(image, {file, edits, note});
	return image;
}
export function baseCanvas(
	bitmap: ImageBitmap,
	width: number,
	height: number,
	background: Edits['background'],
) {
	const node = document.createElement('canvas');
	node.width = width;
	node.height = height;
	const ctx = node.getContext('2d');
	if (!ctx) throw new Error();
	ctx.drawImage(bitmap, 0, 0, width, height);
	if (background) {
		const image = ctx.getImageData(0, 0, width, height);
		removeBackground(
			image.data,
			width,
			background.tolerance,
			background.sample,
		);
		ctx.putImageData(image, 0, 0);
	}
	return node;
}
function stroke(
	ctx: CanvasRenderingContext2D,
	{tool, colour, width, points}: Stroke,
) {
	const w = ctx.canvas.width,
		h = ctx.canvas.height;
	const x = points[0].x * w,
		y = points[0].y * h;
	const dx = points[points.length - 1].x * w - x,
		dy = points[points.length - 1].y * h - y;
	ctx.save();
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	ctx.lineWidth = Math.max(1, Math.max(w, h) * width);
	ctx.strokeStyle = colour;
	ctx.fillStyle = colour;
	ctx.beginPath();
	if (tool === 'Box') {
		if (Math.hypot(dx, dy) < 3)
			ctx.arc(x, y, Math.max(6, ctx.lineWidth * 4), 0, Math.PI * 2);
		else ctx.rect(x, y, dx, dy);
	} else if (tool === 'Arrow') {
		ctx.moveTo(x, y);
		ctx.lineTo(x + dx, y + dy);
		const angle = Math.atan2(dy, dx);
		const length = Math.min(Math.hypot(dx, dy) / 2, ctx.lineWidth * 5);
		for (const a of [angle - 0.55, angle + 0.55]) {
			ctx.moveTo(x + dx, y + dy);
			ctx.lineTo(x + dx - length * Math.cos(a), y + dy - length * Math.sin(a));
		}
	} else {
		if (tool === 'Erase') ctx.globalCompositeOperation = 'destination-out';
		ctx.arc(x, y, ctx.lineWidth / 2, 0, Math.PI * 2);
		ctx.fill();
		ctx.beginPath();
		ctx.moveTo(x, y);
		for (const point of points) ctx.lineTo(point.x * w, point.y * h);
	}
	ctx.stroke();
	ctx.restore();
}

export function paint(
	canvas: HTMLCanvasElement,
	base: HTMLCanvasElement,
	edits: Edits,
	current?: Stroke,
) {
	const {width, height, strokes, pins} = edits;
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d');
	if (!ctx) return;
	ctx.drawImage(base, 0, 0);
	for (const mark of strokes) stroke(ctx, mark);
	if (current) stroke(ctx, current);
	const radius = Math.max(7, Math.max(width, height) / 75);
	ctx.font = `bold ${radius * 1.2}px sans-serif`;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	pins.forEach((pin, i) => {
		const x = Math.min(width - radius, Math.max(radius, pin.x * width)),
			y = Math.min(height - radius, Math.max(radius, pin.y * height));
		ctx.beginPath();
		ctx.arc(x, y, radius, 0, Math.PI * 2);
		ctx.fillStyle = '#2457d6';
		ctx.fill();
		ctx.strokeStyle = 'white';
		ctx.lineWidth = Math.max(1, radius / 8);
		ctx.stroke();
		ctx.fillStyle = 'white';
		ctx.fillText(String(i + 1), x, y, radius * 1.8);
	});
}
