export type Point = {x: number; y: number};
export type Pin = Point & {text: string};
export type Size = {width: number; height: number};
export const maxSide = 2048;

export function fitSize(
	width: number,
	height: number,
	longest = Math.min(maxSide, Math.max(width, height)),
): Size {
	const scale = Math.min(maxSide, longest) / Math.max(width, height);
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

export function annotation(note: string, pins: Pin[]) {
	const percent = (value: number) => Math.round(value * 1000) / 10 + '%';
	return [
		note.trim(),
		...pins.map(
			(pin, i) =>
				`${i + 1}. (${percent(pin.x)} right, ${percent(pin.y)} down from top left) ${pin.text.trim()}`,
		),
	]
		.filter(Boolean)
		.join('\n');
}

// Use the alpha channel as the visited set. A manual sample only clears its own region.
export function removeBackground(
	rgba: Uint8ClampedArray,
	width: number,
	tolerance: number,
	sample?: Point,
) {
	const count = rgba.length / 4;
	const height = count / width;
	const corners = [0, width - 1, count - width, count - 1];
	const matches = (i: number, j: number) =>
		Math.abs(rgba[i * 4] - rgba[j * 4]) <= tolerance &&
		Math.abs(rgba[i * 4 + 1] - rgba[j * 4 + 1]) <= tolerance &&
		Math.abs(rgba[i * 4 + 2] - rgba[j * 4 + 2]) <= tolerance;
	const score = (corner: number) =>
		corners.filter(i => matches(i, corner) && rgba[i * 4 + 3]).length;
	const seed = sample
		? Math.min(width - 1, Math.floor(sample.x * width)) +
			width * Math.min(height - 1, Math.floor(sample.y * height))
		: corners.slice().sort((a, b) => score(b) - score(a))[0];
	if (!rgba[seed * 4 + 3]) return;
	const queue = new Uint32Array(count);
	let end = 0;
	function visit(i: number) {
		if (!rgba[i * 4 + 3] || !matches(i, seed)) return;
		rgba[i * 4 + 3] = 0;
		queue[end++] = i;
	}
	if (sample) visit(seed);
	else {
		for (let x = 0; x < width; x++) {
			visit(x);
			visit(count - width + x);
		}
		for (let i = 0; i < count; i += width) {
			visit(i);
			visit(i + width - 1);
		}
	}
	for (let n = 0; n < end; n++) {
		const i = queue[n];
		if (i >= width) visit(i - width);
		if (i + width < count) visit(i + width);
		if (i % width) visit(i - 1);
		if ((i + 1) % width) visit(i + 1);
	}
}
