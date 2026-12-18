import {spawn} from 'node:child_process';
import {z} from 'zod';
import {IpcFailure} from '@/main/ipc/handle-request';

export const dictationSchema = z.strictObject({
	id: z.uuid(),
	action: z.enum(['start', 'finish', 'cancel']),
});
type Finish = () => Promise<string>;
const unavailable = (message = 'Dictation stopped. Try again.') =>
	new IpcFailure('UNAVAILABLE', message, true);

export class Dictation {
	private current?: {id: string; controller: AbortController; finish?: Finish};
	async start(id: string, open: (signal: AbortSignal) => Promise<Finish>) {
		if (this.current) throw unavailable('Finish the other recording first.');
		const controller = new AbortController();
		const session: {id: string; controller: AbortController; finish?: Finish} =
			{id, controller};
		this.current = session;
		try {
			session.finish = await open(controller.signal);
			if (controller.signal.aborted) throw unavailable();
			return null;
		} catch (error) {
			if (this.current === session) this.cancel(id);
			throw error;
		}
	}
	async finish(id: string) {
		const session = this.current;
		if (session?.id !== id || !session.finish) throw unavailable();
		const finish = session.finish;
		session.finish = undefined;
		try {
			const text = await finish();
			if (session.controller.signal.aborted) throw unavailable();
			return text;
		} finally {
			if (this.current === session) this.cancel(id);
		}
	}
	cancel(id: string) {
		if (this.current?.id !== id) return;
		const {controller} = this.current;
		this.current = undefined;
		controller.abort();
	}
}

export class SpeechFrames {
	private pending = '';
	private result?: string;
	constructor(private readonly onPartial: (text: string) => void) {}
	push(chunk: string) {
		this.pending += chunk;
		if (this.pending.length > 96000) throw unavailable();
		for (
			let end = this.pending.indexOf('\n');
			end >= 0;
			end = this.pending.indexOf('\n')
		) {
			const line = this.pending.slice(0, end);
			this.pending = this.pending.slice(end + 1);
			if (this.result !== undefined) throw unavailable();
			const [tag] = line.split(':', 1);
			if (tag !== 'partial' && tag !== 'final') throw unavailable();
			const value: unknown = JSON.parse(line.slice(tag.length + 1));
			if (typeof value !== 'string' || value.length > 32000)
				throw unavailable();
			if (tag === 'partial') this.onPartial(value);
			else this.result = value;
		}
	}
	finalText() {
		return this.pending ? '' : (this.result?.trim() ?? '');
	}
}

export function recordEnglish(
	binary: string,
	signal: AbortSignal,
	onPartial: (text: string) => void,
): Promise<Finish> {
	return new Promise((resolve, reject) => {
		const child = spawn(binary, [], {
			cwd: '/',
			shell: false,
			env: {},
			stdio: ['pipe', 'pipe', 'ignore'],
		});
		const frames = new SpeechFrames(onPartial);
		let output = '';
		let ready = false;
		let done: ((value: string) => void) | undefined;
		let failure: ((error: IpcFailure) => void) | undefined;
		let error: IpcFailure | undefined;
		let timer = setTimeout(
			() => fail('Speech recognition took too long to start.'),
			30000,
		);
		const stop = () => {
			clearTimeout(timer);
			child.kill('SIGKILL');
		};
		function fail(message?: string) {
			if (error) return;
			error = unavailable(message);
			stop();
			reject(error);
			failure?.(error);
		}
		signal.addEventListener('abort', () => fail(), {once: true});
		child.once('error', () => fail());
		child.stdin.on('error', () => fail());
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => {
			if (error) return;
			if (ready) {
				try {
					frames.push(chunk);
				} catch {
					fail();
				}
				return;
			}
			output += chunk;
			if (output.length > 64000) return fail();
			if (!ready && output.startsWith('ready\n')) {
				ready = true;
				try {
					frames.push(output.slice(6));
				} catch {
					return fail();
				}
				clearTimeout(timer);
				timer = setTimeout(() => fail('Recording timed out.'), 130000);
				resolve(
					() =>
						new Promise<string>((accept, refuse) => {
							if (error) return refuse(error);
							done = accept;
							failure = refuse;
							clearTimeout(timer);
							timer = setTimeout(() => fail('Transcription timed out.'), 20000);
							child.stdin.end('finish\n');
						}),
				);
			}
		});
		child.once('close', code => {
			clearTimeout(timer);
			if (code === 2)
				return fail(
					'On-device English speech recognition is unavailable. Check English Dictation in System Settings.',
				);
			if (code !== 0 || !done)
				return fail('Could not record. Check your microphone and try again.');
			if (!frames.finalText()) return fail('No speech detected. Try again.');
			done(frames.finalText());
		});
	});
}
