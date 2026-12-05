interface TerminalDisplay {
	options: {screenReaderMode?: boolean};
	reset(): void;
	write(data: string, callback: () => void): void;
}

export class TerminalOutput {
	private desired = '';
	private desiredStart = 0;
	private rendered = '';
	private renderedStart = 0;
	private writing = false;
	private disposed = false;

	constructor(
		private readonly terminal: TerminalDisplay,
		private readonly onReset?: () => void,
	) {}

	// start is where output begins in the stream, so a trimmed head still appends.
	update(output: string, start = 0): void {
		this.desired = output;
		this.desiredStart = start;
		this.paint();
	}

	dispose(): void {
		this.disposed = true;
		this.desired = this.rendered = '';
		this.desiredStart = this.renderedStart = 0;
	}

	private paint(): void {
		if (
			this.disposed ||
			this.writing ||
			(this.desired === this.rendered &&
				this.desiredStart === this.renderedStart)
		)
			return;
		const dropped = this.desiredStart - this.renderedStart;
		const kept = this.rendered.length - dropped;
		const append =
			dropped >= 0 &&
			kept >= 0 &&
			this.desired.length >= kept &&
			this.desired.startsWith(this.rendered.slice(dropped));
		const data = append ? this.desired.slice(kept) : this.desired;
		if (!append) {
			this.onReset?.();
			const screenReader = this.terminal.options.screenReaderMode;
			// xterm reset does not discard the accessibility announcement queue.
			this.terminal.options.screenReaderMode = false;
			this.terminal.reset();
			this.terminal.options.screenReaderMode = screenReader;
		}
		this.rendered = this.desired;
		this.renderedStart = this.desiredStart;
		if (!data) return;
		this.writing = true;
		this.terminal.write(data, () => {
			this.writing = false;
			this.paint();
		});
	}
}
