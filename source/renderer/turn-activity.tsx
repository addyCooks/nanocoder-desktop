import * as React from 'react';
import type {Transcript, TranscriptItem} from '@/renderer/transcript';

type Tool = Extract<TranscriptItem, {kind: 'tool'}>;

const toolLabels = new Map([
	['read', 'reading'],
	['edit', 'editing'],
	['search', 'searching'],
	['fetch', 'fetching'],
	['delete', 'deleting'],
	['move', 'moving'],
]);
function toolActivity(tool: Tool) {
	const title = tool.title.slice(0, 200);
	if (tool.status === 'pending') return {label: 'tool pending', detail: title};
	if (tool.delegation) return {label: 'delegating', detail: title};
	if (tool.toolKind === 'execute' || title.startsWith('execute_bash:'))
		return {
			label: 'running command',
			detail: title.replace(/^execute_bash:\s*/u, ''),
		};
	const label = toolLabels.get(tool.toolKind ?? '');
	return {label: label ?? 'running tool', detail: title};
}

function summarise(
	{items, permissions}: Transcript,
	start: number,
	stopping: boolean,
): {
	label: string;
	detail?: string;
	paused?: boolean;
	tools?: number;
	plan?: string;
} {
	let tool: Tool | undefined;
	let tools = 0;
	let plan: string | undefined;
	let step: string | undefined;
	let compacting = false;
	for (let i = start + 1; i < items.length; i++) {
		const item = items[i];
		if (item.kind === 'tool' && !item.approvalOnly) {
			tools++;
			if (
				item.status === 'in_progress' ||
				(item.status === 'pending' && tool?.status !== 'in_progress')
			)
				tool = item;
		}
		if (item.kind === 'compaction' && item.status === 'in_progress')
			compacting = true;
		if (item.kind === 'plan') {
			const entries = item.content.kind === 'items' ? item.content.entries : [];
			const done = entries.filter(entry => entry.status === 'completed').length;
			plan = entries.length ? `${done}/${entries.length} steps` : undefined;
			step = entries
				.find(entry => entry.status === 'in_progress')
				?.content.slice(0, 200);
		}
	}
	const last = items.at(-1);
	if (stopping) return {label: 'stopping', paused: true};
	if (permissions.length)
		return {
			label: permissions[0].question
				? 'waiting for your answer'
				: 'waiting for approval',
			paused: true,
		};
	const state = compacting
		? {label: 'compacting context'}
		: tool
			? toolActivity(tool)
			: {
					label:
						last?.kind === 'thought'
							? 'thinking'
							: last?.kind === 'agent' && last.text
								? 'writing'
								: step
									? 'in progress'
									: 'working',
					detail: step,
				};
	return {...state, tools, plan};
}

function Elapsed({start, now}: {start: number; now: () => number}) {
	const [time, setTime] = React.useState(now);
	React.useEffect(() => {
		const timer = window.setInterval(() => setTime(now()), 1000);
		return () => window.clearInterval(timer);
	}, [now]);
	const seconds = Math.max(0, Math.floor((time - start) / 1000));
	return (
		<span role="timer" aria-label="turn elapsed time">
			{seconds < 60
				? `${seconds}s`
				: `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`}
		</span>
	);
}

export function TurnActivity({
	transcript,
	start,
	stopping,
	now,
}: {
	transcript: Transcript;
	start: number;
	stopping: boolean;
	now: () => number;
}) {
	const {label, detail, paused, tools, plan} = summarise(
		transcript,
		start,
		stopping,
	);
	const prompt = transcript.items[start];
	const {context} = transcript;
	const percent =
		context && context.size > 0
			? Math.round((context.used / context.size) * 100)
			: undefined;
	return (
		<section
			className="turn-activity"
			aria-label="current turn"
			data-paused={paused}
		>
			<div className="turn-activity-line">
				<span className="turn-signal" aria-hidden="true">
					<i />
					<i />
					<i />
					<i />
					<i />
				</span>
				<strong>{label}</strong>
				{prompt?.kind === 'user' && prompt.at !== undefined && (
					<Elapsed key={prompt.at} start={prompt.at} now={now} />
				)}
				{tools ? (
					<span>
						{tools} {tools === 1 ? 'tool' : 'tools'}
					</span>
				) : null}
				{plan && <span>{plan}</span>}
				{percent !== undefined && (
					<span className="turn-context">
						<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
							<circle cx="8" cy="8" r="6" />
							<circle
								cx="8"
								cy="8"
								r="6"
								pathLength="100"
								strokeDasharray={`${Math.min(100, Math.max(0, percent))} 100`}
							/>
						</svg>
						{percent}% context
					</span>
				)}
			</div>
			{detail && <bdi dir="auto">{detail}</bdi>}
		</section>
	);
}
