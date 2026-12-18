import {Bookmark} from 'lucide-react';
import {
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react';
import type {Transcript} from '@/renderer/transcript';
import {transcriptRowKeys} from '@/renderer/transcript-find';
import {indexTurns} from '@/renderer/turn-index';

export function TurnRail({
	scope,
	subscribe,
	read,
	marks,
}: {
	scope: string;
	subscribe(listener: () => void): () => void;
	read(): Transcript;
	marks: Set<string>;
}) {
	const {items} = useSyncExternalStore(subscribe, read);
	const turns = useMemo(
		() => indexTurns(items, transcriptRowKeys(items)),
		[items],
	);
	const rail = useRef<HTMLElement>(null);
	const [hover, setHover] = useState<number | null>(null);
	const [active, setActive] = useState(0);
	const [, update] = useState(0);
	const count = turns.length;
	useEffect(() => {
		const region = rail.current?.closest('.shell-stream-scroll');
		if (!region) return;
		const rows = Array.from(
			region.querySelectorAll<HTMLElement>(
				'.conversation-stream [data-row-key]',
			),
		).filter(row => row.dataset.rowKey?.startsWith('user:'));
		let frame = 0;
		const measure = () => {
			frame = 0;
			const top =
				region.getBoundingClientRect().top + region.clientHeight * 0.3;
			const bottom =
				region.scrollTop + region.clientHeight >= region.scrollHeight - 2;
			let index = 0;
			let end = rows.length;
			while (index < end) {
				const middle = (index + end) >>> 1;
				if (rows[middle].getBoundingClientRect().top <= top) index = middle + 1;
				else end = middle;
			}
			index = bottom ? count - 1 : index - 1;
			setActive(Math.max(0, index));
		};
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(measure);
		};
		const observer = new ResizeObserver(schedule);
		observer.observe(region);
		const content = region.querySelector('.technical-gate');
		if (content) observer.observe(content);
		region.addEventListener('scroll', schedule);
		schedule();
		return () => {
			region.removeEventListener('scroll', schedule);
			observer.disconnect();
			cancelAnimationFrame(frame);
		};
	}, [count]);
	useLayoutEffect(() => {
		if (hover === null) return;
		const nav = rail.current;
		const tick = nav?.querySelector<HTMLElement>('[data-distance="0"]');
		const pop = nav?.querySelector<HTMLElement>('.turn-popover');
		const ticks = tick?.parentElement;
		const region = nav?.closest('.shell-stream-scroll');
		if (!nav || !tick || !pop || !ticks || !region) return;
		const align = () => {
			const y =
				tick.getBoundingClientRect().top - nav.getBoundingClientRect().top;
			pop.style.top =
				Math.max(
					0,
					Math.min(
						y + tick.offsetHeight / 2 - pop.offsetHeight / 2,
						region.clientHeight - pop.offsetHeight - 32,
					),
				) + 'px';
		};
		align();
		ticks.addEventListener('scroll', align);
		const resize = new ResizeObserver(align);
		resize.observe(pop);
		resize.observe(region);
		return () => {
			resize.disconnect();
			ticks.removeEventListener('scroll', align);
		};
	}, [hover]);
	if (count < 2) return null;
	const preview = hover === null ? undefined : turns[hover];
	const id = (key: string) => scope + '\n' + key;
	const toggle = (key: string) => {
		const mark = id(key);
		if (marks.has(mark)) marks.delete(mark);
		else marks.add(mark);
		update(n => n + 1);
	};
	const jump = (key: string) => {
		rail.current
			?.closest('.shell-stream-scroll')
			?.querySelector('[data-row-key="' + CSS.escape(key) + '"]')
			?.scrollIntoView({block: 'start'});
	};
	return (
		<nav
			ref={rail}
			className="turn-rail"
			aria-label="Conversation timeline"
			onMouseLeave={() => setHover(null)}
			onBlur={e => {
				if (!e.currentTarget.contains(e.relatedTarget)) setHover(null);
			}}
		>
			<div className="turn-ticks">
				{turns.map(({key, prompt}, i) => (
					<button
						key={key}
						type="button"
						aria-label={'Go to turn ' + (i + 1) + ': ' + prompt.slice(0, 80)}
						aria-current={i === active ? 'step' : undefined}
						tabIndex={i === (hover ?? active) ? 0 : -1}
						data-marked={marks.has(id(key)) || undefined}
						data-distance={hover === null ? undefined : Math.abs(i - hover)}
						onFocus={() => setHover(i)}
						onMouseEnter={() => setHover(i)}
						onClick={() => jump(key)}
						onKeyDown={e => {
							if (e.key === 'Escape') {
								setHover(null);
								return;
							}
							const index = (
								{
									ArrowDown: i + 1,
									ArrowUp: i - 1,
									Home: 0,
									End: count - 1,
								} as Record<string, number>
							)[e.key];
							if (typeof index === 'number') {
								e.preventDefault();
								rail.current
									?.querySelectorAll<HTMLButtonElement>('.turn-ticks button')
									[index]?.focus();
							}
						}}
					>
						<span />
					</button>
				))}
			</div>
			{preview && (
				<div className="turn-popover">
					<article>
						<header>
							<strong>{preview.prompt}</strong>
							<button
								type="button"
								aria-label="Bookmark turn"
								aria-pressed={marks.has(id(preview.key))}
								onClick={() => toggle(preview.key)}
								onKeyDown={e => {
									if (e.key === 'Escape') {
										rail.current
											?.querySelector<HTMLButtonElement>('[data-distance="0"]')
											?.focus();
										setHover(null);
									}
								}}
							>
								<Bookmark
									size={15}
									fill={marks.has(id(preview.key)) ? 'currentColor' : 'none'}
								/>
							</button>
						</header>
						{preview.answer && <p>{preview.answer}</p>}
					</article>
				</div>
			)}
		</nav>
	);
}
