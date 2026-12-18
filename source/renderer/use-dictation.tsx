import {Check, Mic, X} from 'lucide-react';
import * as React from 'react';
import {
	correctSpeech,
	dictionary,
	dictionaryKey,
	insertSpeech,
} from '@/renderer/dictation';
import {LoadingMark} from '@/renderer/ui';

type Phase = 'idle' | 'starting' | 'listening' | 'finishing';

export function useDictation(
	input: React.RefObject<HTMLTextAreaElement | null>,
	scope: string | undefined,
	draft: string,
	enabled: boolean,
	onDraft: (text: string) => void,
) {
	const api =
		typeof window === 'undefined' ? undefined : window.desktop?.dictation;
	const [phase, setPhase] = React.useState<Phase>('idle');
	const [error, setError] = React.useState('');
	const current = React.useRef<string | null>(null);
	const caret = React.useRef<number | null>(null);
	const [partial, setPartial] = React.useState('');
	const selection = React.useRef({start: 0, end: 0});
	const terms = React.useRef(new Map<string, string>());
	const hold = React.useRef<'space' | number | null>(null);
	const suppressClick = React.useRef(false);
	const active = phase !== 'idle';
	const cancel = React.useCallback(() => {
		hold.current = null;
		setPartial('');
		const id = current.current;
		current.current = null;
		if (id) void api?.({id, action: 'cancel'}).catch(() => {});
		setPhase('idle');
	}, [api]);
	const owner = React.useRef({scope, draft, enabled});
	React.useLayoutEffect(() => cancel, [cancel]);
	React.useLayoutEffect(() => {
		const previous = owner.current;
		owner.current = {scope, draft, enabled};
		if (
			previous.scope !== scope ||
			previous.draft !== draft ||
			previous.enabled !== enabled
		) {
			cancel();
			setError('');
		}
	}, [scope, draft, enabled, cancel]);
	React.useLayoutEffect(() => {
		if (
			caret.current === null ||
			!input.current ||
			input.current.value !== draft ||
			phase !== 'idle'
		)
			return;
		input.current.focus();
		input.current.setSelectionRange(caret.current, caret.current);
		caret.current = null;
	}, [input, draft, phase]);
	React.useEffect(() => {
		if (!api || typeof window === 'undefined') return;
		return window.desktop.onDictationPartial?.(({id, text}) => {
			if (id === current.current)
				setPartial(correctSpeech(text, terms.current));
		});
	}, [api]);
	const run = async (action: 'start' | 'finish') => {
		const field = input.current;
		if (!api || !field || !enabled) return;
		const id = action === 'start' ? crypto.randomUUID() : current.current;
		if (!id) return;
		if (action === 'start') {
			if (current.current) return;
			selection.current = {
				start: field.selectionStart,
				end: field.selectionEnd,
			};
			try {
				terms.current = dictionary(localStorage.getItem(dictionaryKey) ?? '');
			} catch {
				terms.current.clear();
			}
		}
		current.current = id;
		setPhase(action === 'start' ? 'starting' : 'finishing');
		setError('');
		try {
			const result = await api({id, action});
			if (current.current !== id) return;
			if (!result.ok) throw new Error(result.error.message);
			if (action === 'start') {
				setPhase('listening');
				return;
			}
			current.current = null;
			setPhase('idle');
			setPartial('');
			hold.current = null;
			if (result.value && field === input.current) {
				const next = insertSpeech(
					draft,
					selection.current.start,
					selection.current.end,
					correctSpeech(result.value, terms.current),
				);
				caret.current = next.caret;
				onDraft(next.draft);
			}
		} catch (reason) {
			if (current.current !== id) return;
			cancel();
			setError(
				reason instanceof Error
					? reason.message
					: 'Dictation stopped. Try again.',
			);
		}
	};
	React.useEffect(() => {
		if (!active) return;
		const escape = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return;
			event.preventDefault();
			event.stopPropagation();
			cancel();
		};
		const field = input.current;
		const visibility = new IntersectionObserver(entries => {
			if (entries.some(entry => !entry.isIntersecting)) cancel();
		});
		if (field) visibility.observe(field);
		window.addEventListener('keydown', escape, true);
		return () => {
			visibility.disconnect();
			window.removeEventListener('keydown', escape, true);
		};
	}, [active, cancel, input]);
	const finish = React.useEffectEvent(() => void run('finish'));
	React.useEffect(() => {
		if (phase !== 'listening') return;
		const timer = setTimeout(finish, 120000);
		window.addEventListener('blur', cancel);
		return () => {
			clearTimeout(timer);
			window.removeEventListener('blur', cancel);
		};
	}, [phase, cancel]);
	const listening = phase === 'listening';
	const release = () => {
		if (hold.current === null) return;
		hold.current = null;
		if (listening) void run('finish');
		else cancel();
	};
	const label = listening ? 'Insert dictated text' : 'Dictate in English';
	return {
		value:
			active && partial
				? insertSpeech(
						draft,
						selection.current.start,
						selection.current.end,
						partial,
					).draft
				: draft,
		active,
		notice: error ? (
			<p role="alert" className="composer-alert">
				{error}
			</p>
		) : active ? (
			<p role="status" className="gate-hint dictation-status">
				{listening
					? 'Listening in English · Esc to cancel'
					: phase === 'starting'
						? 'Preparing microphone…'
						: 'Transcribing…'}
			</p>
		) : null,
		buttons:
			api && enabled ? (
				<>
					{active && (
						<button
							className="composer-pill dictation-button"
							type="button"
							aria-label="Cancel dictation"
							title="Cancel dictation"
							onClick={cancel}
						>
							<X size={15} />
						</button>
					)}
					<button
						type="button"
						className="composer-pill dictation-button"
						data-listening={listening}
						title={
							listening
								? label
								: 'Click to dictate or hold to talk. With this button focused, hold Space to talk.'
						}
						aria-label={label}
						aria-disabled={active && !listening}
						onKeyDown={event => {
							if (event.key !== ' ' || active) return;
							event.preventDefault();
							if (event.repeat) return;
							hold.current = 'space';
							void run('start');
						}}
						onKeyUp={event => {
							if (event.key === ' ' && hold.current === 'space') {
								event.preventDefault();
								release();
							}
						}}
						onBlur={() => {
							if (hold.current === 'space') cancel();
						}}
						onPointerDown={event => {
							if (event.button !== 0 || !event.isPrimary) return;
							suppressClick.current = false;
							if (active) return;
							event.currentTarget.setPointerCapture(event.pointerId);
							hold.current = event.timeStamp;
							suppressClick.current = true;
							void run('start');
						}}
						onPointerUp={event => {
							if (!event.isPrimary || typeof hold.current !== 'number') return;
							if (event.timeStamp - hold.current >= 350) release();
							else hold.current = null;
						}}
						onLostPointerCapture={() => {
							if (typeof hold.current === 'number') cancel();
						}}
						onClick={event => {
							if (event.detail && suppressClick.current) {
								suppressClick.current = false;
								return;
							}
							if (!active || listening)
								void run(listening ? 'finish' : 'start');
						}}
					>
						{listening ? (
							<Check size={17} />
						) : active ? (
							<LoadingMark />
						) : (
							<Mic size={16} />
						)}
					</button>
				</>
			) : null,
	};
}
