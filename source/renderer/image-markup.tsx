import {
	ArrowUpRight,
	Blend,
	Eraser,
	Link2,
	Maximize,
	MessageSquarePlus,
	Pencil,
	PenLine,
	Redo2,
	Square,
	Undo2,
	X,
} from 'lucide-react';
import * as React from 'react';
import type {EditableImage} from '@/renderer/attachments';
import {
	baseCanvas,
	type Edits,
	exportImage,
	type ImageSource,
	loadImage,
	paint,
	type Stroke,
} from '@/renderer/image-canvas';
import {annotation, fitSize, maxSide} from '@/renderer/image-edits';
import {Button, Loading} from '@/renderer/ui';
import type {PromptImage} from '@/shared/ipc';
import '@/renderer/styles/image-markup.css';

export type {ImageSource};

const tools = {
	Markup: PenLine,
	Comment: MessageSquarePlus,
	'Remove BG': Blend,
	Erase: Eraser,
	Resize: Maximize,
};
const shapes = {Box: Square, Pen: Pencil, Arrow: ArrowUpRight};
const colours = {
	Red: '#f43f5e',
	Blue: '#3182ff',
	Green: '#22b573',
	Amber: '#ffb020',
	Black: '#101010',
	White: '#ffffff',
};
type Props = {
	source: ImageSource;
	projectId?: string | null;
	onCancel(): void;
	onConfirm(image: PromptImage, original?: EditableImage): void;
};
type Preview = {bitmap: ImageBitmap; file: Blob; edits: Edits; note: string};

export function ImageMarkup(props: Props) {
	const {source, projectId, onCancel} = props;
	const dialog = React.useRef<HTMLDialogElement>(null);
	const [preview, setPreview] = React.useState<Preview>();
	const [failed, setFailed] = React.useState(false);
	React.useLayoutEffect(() => {
		const node = dialog.current;
		node?.showModal();
		return () => node?.close();
	}, []);
	React.useEffect(() => {
		let disposed = false;
		let bitmap: ImageBitmap | undefined;
		async function decode() {
			const {file, note, edits} = await loadImage(source, projectId);
			if (disposed) return;
			bitmap = await createImageBitmap(file);
			if (disposed) return bitmap.close();
			setPreview({
				bitmap,
				file,
				note,
				edits: edits ?? {
					...fitSize(bitmap.width, bitmap.height),
					pins: [],
					strokes: [],
				},
			});
		}
		void decode().catch(() => {
			if (!disposed) setFailed(true);
		});
		return () => {
			disposed = true;
			bitmap?.close();
		};
	}, [source, projectId]);
	return (
		<dialog
			className="image-markup"
			aria-label="Review image"
			ref={dialog}
			onCancel={onCancel}
		>
			{preview ? (
				<Editor {...props} preview={preview} />
			) : (
				<div className="image-loading">
					{failed ? (
						<p role="alert">
							Cannot open this image. Choose a raster image up to 10 MiB.
						</p>
					) : (
						<Loading>Opening image</Loading>
					)}
					<Button onClick={onCancel}>Cancel</Button>
				</div>
			)}
		</dialog>
	);
}

function Editor({
	source,
	preview,
	onCancel,
	onConfirm,
}: Props & {preview: Preview}) {
	const original =
		typeof source !== 'string' && 'kind' in source ? source : undefined;
	const {bitmap, file} = preview;
	const canvas = React.useRef<HTMLCanvasElement>(null);
	const drawing = React.useRef<Stroke | null>(null);
	const comment = React.useRef<HTMLInputElement>(null);
	const [note, setNote] = React.useState(preview.note);
	const [tool, setTool] = React.useState<keyof typeof tools>('Markup');
	const [shape, setShape] = React.useState<keyof typeof shapes>('Box');
	const [colour, setColour] = React.useState<keyof typeof colours>('Red');
	const [brush, setBrush] = React.useState(30);
	const [pin, setPin] = React.useState(0);
	const [error, setError] = React.useState('');
	const [history, setHistory] = React.useState({
		items: [preview.edits],
		index: 0,
	});
	const {items, index} = history;
	const edits = items[index];
	const {width, height, background, pins, strokes} = edits;
	const activePin = Math.min(pin, pins.length - 1);
	const base = React.useMemo(
		() => baseCanvas(bitmap, width, height, background),
		[bitmap, width, height, background],
	);
	React.useLayoutEffect(() => {
		if (canvas.current) paint(canvas.current, base, edits);
	}, [base, edits]);
	function change(patch: Partial<Edits>, merge = false) {
		setError('');
		const next = items.slice(Math.max(0, index - 48), index + (merge ? 0 : 1));
		next.push({...edits, ...patch});
		setHistory({items: next, index: next.length - 1});
	}
	function step(delta: number) {
		drawing.current = null;
		setError('');
		setHistory({
			items,
			index: Math.max(0, Math.min(items.length - 1, index + delta)),
		});
	}
	const invalid = pins.some(p => !p.text.trim())
		? 'Write a comment for each pin or remove empty pins.'
		: annotation(note, pins).length > 2000
			? 'Shorten the comments to 2,000 characters including positions.'
			: '';
	function save() {
		if (!canvas.current || drawing.current || invalid) return;
		const image = exportImage(canvas.current, file, edits, note);
		if (!image) setError('This image exceeds 3 MiB. Resize it and try again.');
		else onConfirm(image, original);
	}
	function point(event: React.PointerEvent<HTMLCanvasElement>) {
		const rect = event.currentTarget.getBoundingClientRect();
		const clamp = (v: number) => Math.max(0, Math.min(v, 1));
		return {
			x: clamp((event.clientX - rect.left) / rect.width),
			y: clamp((event.clientY - rect.top) / rect.height),
		};
	}
	function start(event: React.PointerEvent<HTMLCanvasElement>) {
		if (!event.isPrimary || event.button !== 0 || tool === 'Resize') return;
		const p = point(event);
		if (tool === 'Remove BG') {
			change({background: {sample: p, tolerance: background?.tolerance ?? 24}});
			return;
		}
		if (tool === 'Comment') {
			const empty = pins.findIndex(item => !item.text.trim());
			if (empty >= 0) setPin(empty);
			else {
				setPin(pins.length);
				change({pins: [...pins, {...p, text: ''}]});
			}
			comment.current?.focus();
			return;
		}
		event.currentTarget.setPointerCapture(event.pointerId);
		drawing.current = {
			tool: tool === 'Erase' ? tool : shape,
			colour: colours[colour],
			width:
				tool === 'Erase'
					? brush / Math.max(width, height)
					: Math.max(0.003, 2 / Math.max(width, height)),
			points: [p],
		};
		paint(event.currentTarget, base, edits, drawing.current);
	}
	function move(event: React.PointerEvent<HTMLCanvasElement>) {
		const mark = drawing.current;
		if (!event.isPrimary || !mark) return;
		if (mark.tool === 'Box' || mark.tool === 'Arrow') mark.points.length = 1;
		mark.points.push(point(event));
		if (event.type === 'pointerup') {
			drawing.current = null;
			change({strokes: [...strokes, mark]});
		} else paint(event.currentTarget, base, edits, mark);
	}
	function resize(side: 'width' | 'height', value: number) {
		if (!Number.isFinite(value) || value < 1) return;
		const longest = Math.max(bitmap.width, bitmap.height);
		change(
			fitSize(bitmap.width, bitmap.height, (value * longest) / bitmap[side]),
		);
	}
	return (
		<div
			className="image-editor"
			onKeyDown={event => {
				if (
					event.target instanceof HTMLInputElement &&
					event.target.type === 'text'
				)
					return;
				if (
					(event.metaKey || event.ctrlKey) &&
					event.key.toLowerCase() === 'z'
				) {
					event.preventDefault();
					step(event.shiftKey ? 1 : -1);
				}
			}}
		>
			<header>
				<span>
					{width} × {height} px
					{file.type === 'image/gif' ? ' · Still image' : ''}
				</span>
				<Button
					aria-label="Undo"
					title="Undo"
					disabled={!index}
					onClick={() => step(-1)}
				>
					<Undo2 size={16} />
				</Button>
				<Button
					aria-label="Redo"
					title="Redo"
					disabled={index === items.length - 1}
					onClick={() => step(1)}
				>
					<Redo2 size={16} />
				</Button>
				<Button onClick={onCancel}>Cancel</Button>
				<Button variant="allow" disabled={!!invalid} onClick={save}>
					{original ? 'Save changes' : 'Attach image'}
				</Button>
			</header>
			<div className="image-stage">
				<canvas
					ref={canvas}
					tabIndex={-1}
					aria-label="Image preview"
					data-tool={tool}
					onPointerDown={start}
					onPointerMove={move}
					onPointerUp={move}
					onLostPointerCapture={event => {
						if (drawing.current) {
							drawing.current = null;
							paint(event.currentTarget, base, edits);
						}
					}}
				/>
			</div>
			<footer>
				{(error || invalid) && <span role="status">{error || invalid}</span>}
				<div className="image-options">
					{tool === 'Markup' && (
						<>
							{(Object.keys(shapes) as (keyof typeof shapes)[]).map(name => {
								const Icon = shapes[name];
								return (
									<Button
										key={name}
										aria-label={name}
										title={
											name === 'Box'
												? 'Drag a rectangle or click to circle'
												: name
										}
										aria-pressed={shape === name}
										onClick={() => setShape(name)}
									>
										<Icon size={16} />
									</Button>
								);
							})}
							{(Object.keys(colours) as (keyof typeof colours)[]).map(name => (
								<button
									key={name}
									type="button"
									className="image-swatch"
									aria-label={name}
									aria-pressed={colour === name}
									onClick={() => setColour(name)}
								>
									<svg width="16" height="16" aria-hidden="true">
										<circle cx="8" cy="8" r="7" fill={colours[name]} />
									</svg>
								</button>
							))}
							<Button
								disabled={!strokes.some(mark => mark.tool !== 'Erase')}
								onClick={() =>
									change({
										strokes: strokes.filter(mark => mark.tool === 'Erase'),
									})
								}
							>
								Clear mark
							</Button>
							<input
								aria-label="Image comment"
								maxLength={2000}
								placeholder="Add a note"
								value={note}
								onChange={e => setNote(e.target.value)}
							/>
						</>
					)}
					{tool === 'Comment' && (
						<>
							{pins.length > 0 && (
								<select
									aria-label="Selected pin"
									value={activePin}
									onChange={e => setPin(Number(e.target.value))}
								>
									{pins.map((p, i) => (
										<option value={i} key={`${i}-${p.x}-${p.y}`}>
											Pin {i + 1}
										</option>
									))}
								</select>
							)}
							<input
								ref={comment}
								aria-label="Pin comment"
								placeholder={
									pins.length
										? 'Comment on this detail'
										: 'Click the image to add a pin'
								}
								readOnly={!pins.length}
								maxLength={2000}
								value={pins[activePin]?.text ?? ''}
								onChange={e =>
									change(
										{
											pins: pins.map((p, i) =>
												i === activePin ? {...p, text: e.target.value} : p,
											),
										},
										index > 0 && items[index - 1].pins.length < pins.length,
									)
								}
							/>
							<Button
								aria-label="Remove pin"
								disabled={!pins.length}
								onClick={() =>
									change({pins: pins.filter((_, i) => i !== activePin)})
								}
							>
								<X size={16} />
							</Button>
						</>
					)}
					{tool === 'Remove BG' && (
						<>
							<span>Click a background colour</span>
							<label>
								Tolerance{' '}
								<input
									type="range"
									min="0"
									max="120"
									value={background?.tolerance ?? 24}
									onChange={e =>
										change({
											background: {
												...background,
												tolerance: e.target.valueAsNumber,
											},
										})
									}
								/>
							</label>
							<Button
								disabled={!background}
								onClick={() => change({background: undefined})}
							>
								Restore background
							</Button>
						</>
					)}
					{tool === 'Erase' && (
						<label>
							Erase to transparent{' '}
							<input
								type="range"
								aria-label="Eraser size"
								min="1"
								max="180"
								value={brush}
								onChange={e => setBrush(e.target.valueAsNumber)}
							/>
							{brush} px
						</label>
					)}
					{tool === 'Resize' && (
						<>
							<label>
								Width{' '}
								<input
									type="number"
									min={1}
									max={maxSide}
									value={width}
									onChange={e => resize('width', e.target.valueAsNumber)}
								/>
							</label>
							<Link2 size={16} aria-label="Aspect ratio locked" />
							<label>
								Height{' '}
								<input
									type="number"
									min={1}
									max={maxSide}
									value={height}
									onChange={e => resize('height', e.target.valueAsNumber)}
								/>
							</label>
							<Button
								onClick={() => change(fitSize(bitmap.width, bitmap.height))}
							>
								Reset size
							</Button>
						</>
					)}
				</div>
				<div className="image-tools" role="group" aria-label="Image tools">
					{(Object.keys(tools) as (keyof typeof tools)[]).map(name => {
						const Icon = tools[name];
						return (
							<Button
								key={name}
								aria-pressed={name === tool}
								onClick={() => {
									setTool(name);
									if (name === 'Remove BG' && !background)
										change({background: {tolerance: 24}});
								}}
							>
								<Icon size={16} />
								{name}
							</Button>
						);
					})}
				</div>
			</footer>
		</div>
	);
}
