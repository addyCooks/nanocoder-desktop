import * as React from 'react';
import {Button} from '@/renderer/ui';
import {MAX_IMAGE_DATA, type PromptImage} from '@/shared/ipc';

type Point = {x: number; y: number};

export function ImageMarkup({
	source,
	onCancel,
	onConfirm,
}: {
	source: File | string;
	onCancel(): void;
	onConfirm(image: PromptImage): void;
}) {
	const dialog = React.useRef<HTMLDialogElement>(null);
	const canvas = React.useRef<HTMLCanvasElement>(null);
	const start = React.useRef<Point | null>(null);
	const [bitmap, setBitmap] = React.useState<ImageBitmap | null>(null);
	const [error, setError] = React.useState('');
	const [note, setNote] = React.useState('');
	const [mark, setMark] = React.useState<[Point, Point] | null>(null);
	React.useLayoutEffect(() => {
		const modal = dialog.current;
		modal?.showModal();
		return () => modal?.close();
	}, []);
	React.useEffect(() => {
		let disposed = false;
		let decoded: ImageBitmap | undefined;
		async function decode() {
			let file: Blob;
			if (typeof source === 'string') {
				const prefix = 'data:image/jpeg;base64,';
				if (!source.startsWith(prefix)) throw new Error();
				const bytes = Uint8Array.from(atob(source.slice(prefix.length)), c =>
					c.charCodeAt(0),
				);
				file = new Blob([bytes], {type: 'image/jpeg'});
			} else file = source;
			if (
				file.size > 10 * 1024 * 1024 ||
				!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(
					file.type,
				)
			)
				throw new Error();
			decoded = await createImageBitmap(file);
			if (disposed) {
				decoded.close();
				return;
			}
			setBitmap(decoded);
		}
		void decode().catch(() => {
			if (!disposed)
				setError('Choose a PNG, JPEG, GIF or WebP image up to 10 MiB.');
		});
		return () => {
			disposed = true;
			decoded?.close();
		};
	}, [source]);
	React.useLayoutEffect(() => {
		const node = canvas.current;
		if (!bitmap || !node) return;
		const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
		node.width = Math.max(1, Math.round(bitmap.width * scale));
		node.height = Math.max(1, Math.round(bitmap.height * scale));
		const ctx = node.getContext('2d');
		if (!ctx) return;
		ctx.drawImage(bitmap, 0, 0, node.width, node.height);
		if (!mark) return;
		const [a, b] = mark;
		ctx.lineWidth = Math.max(2, node.width / 300);
		ctx.strokeStyle = '#f43f5e';
		ctx.fillStyle = 'rgba(244,63,94,.08)';
		const width = b.x - a.x;
		const height = b.y - a.y;
		if (Math.abs(width) < 6 && Math.abs(height) < 6) {
			ctx.beginPath();
			ctx.arc(a.x, a.y, Math.max(10, node.width / 60), 0, Math.PI * 2);
			ctx.stroke();
		} else {
			ctx.fillRect(a.x, a.y, width, height);
			ctx.strokeRect(a.x, a.y, width, height);
		}
	}, [bitmap, mark]);
	const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
		const node = event.currentTarget;
		const rect = node.getBoundingClientRect();
		return {
			x: ((event.clientX - rect.left) * node.width) / rect.width,
			y: ((event.clientY - rect.top) * node.height) / rect.height,
		};
	};
	const attach = () => {
		const node = canvas.current;
		if (!node || !bitmap) return;
		let data = node.toDataURL('image/png').split(',')[1];
		let mimeType: PromptImage['mimeType'] = 'image/png';
		if (data.length > MAX_IMAGE_DATA) {
			mimeType = 'image/jpeg';
			data = node.toDataURL(mimeType, 0.88).split(',')[1];
		}
		if (data.length > MAX_IMAGE_DATA) {
			setError('The image is too large. Try a smaller screenshot.');
			return;
		}
		onConfirm({
			kind: 'image',
			mimeType,
			data,
			...(note.trim() && {note: note.trim()}),
		});
	};
	return (
		<dialog
			className="image-markup"
			aria-label="Review image"
			ref={dialog}
			onCancel={onCancel}
		>
			<header>
				<strong>Review image</strong>
				<Button disabled={!mark} onClick={() => setMark(null)}>
					Clear mark
				</Button>
			</header>
			<p>
				Click to circle a detail or drag to highlight an area. The entire
				preview will be attached.
			</p>
			<canvas
				ref={canvas}
				aria-label="Image preview"
				hidden={!bitmap}
				onPointerDown={event => {
					if (!bitmap || event.button !== 0) return;
					event.currentTarget.setPointerCapture(event.pointerId);
					const a = point(event);
					start.current = a;
					setMark([a, a]);
				}}
				onPointerMove={event => {
					if (start.current) setMark([start.current, point(event)]);
				}}
				onLostPointerCapture={() => {
					start.current = null;
				}}
			/>
			{error && <p role="alert">{error}</p>}
			<input
				aria-label="Image comment"
				maxLength={2000}
				placeholder="What should change? (optional)"
				value={note}
				onChange={event => setNote(event.target.value)}
			/>
			<footer>
				<Button onClick={onCancel}>Cancel</Button>
				<Button variant="allow" disabled={!bitmap} onClick={attach}>
					Attach image
				</Button>
			</footer>
		</dialog>
	);
}
