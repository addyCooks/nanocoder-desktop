import * as React from 'react';
import type {Transcript} from '@/renderer/transcript';
import type {StreamUsage} from '@/shared/ipc';

export interface ThreadUsage {
	title: string;
	transcript: Transcript;
}

const tokenLabels = {
	totalTokens: 'Total tokens',
	inputTokens: 'Input tokens',
	outputTokens: 'Output tokens',
	thoughtTokens: 'Reasoning tokens',
	cachedReadTokens: 'Cache read tokens',
	cachedWriteTokens: 'Cache write tokens',
} satisfies Record<Exclude<keyof StreamUsage, 'cost'>, string>;

function Metric({
	label,
	value,
	bar,
}: {
	label: string;
	value: string | number;
	bar?: {count: number; max: number};
}) {
	return (
		<div>
			<dt>{label}</dt>
			<dd>
				{bar && (
					<meter aria-hidden="true" min={0} max={bar.max} value={bar.count} />
				)}
				{value}
			</dd>
		</div>
	);
}

export function UsageBody({
	thread,
}: {
	thread: ThreadUsage | null;
}): React.ReactElement {
	if (!thread)
		return <p className="dialog-note">Select a thread to see its usage.</p>;

	const {items, context} = thread.transcript;
	let prompts = 0;
	let tools = 0;
	let usage: StreamUsage | undefined;
	for (const item of items) {
		if (item.kind === 'user') prompts++;
		if (item.kind === 'tool' && !item.approvalOnly) tools++;
		if (item.metadata?.usage) usage = item.metadata.usage;
	}

	// ACP pads missing input and output counts when it supplies the full token triple.
	const hasAcpBreakdown =
		usage?.totalTokens !== undefined &&
		usage.inputTokens !== undefined &&
		usage.outputTokens !== undefined;
	const tokens = Object.entries(tokenLabels).flatMap(([key, label]) => {
		const count = usage?.[key as keyof typeof tokenLabels];
		if (
			count === undefined ||
			(hasAcpBreakdown &&
				count === 0 &&
				(key === 'inputTokens' || key === 'outputTokens'))
		)
			return [];
		return [{label, count}];
	});
	const scale = tokens.length > 1 ? Math.max(...tokens.map(t => t.count)) : 0;
	return (
		<>
			<p className="dialog-note">Loaded conversation · {thread.title}</p>
			<dl className="usage-metrics">
				<Metric label="Your messages" value={prompts} />
				<Metric label="Tool calls" value={tools} />
				{context && (
					<Metric
						label="Context window"
						bar={
							context.size > 0 && context.used <= context.size
								? {count: context.used, max: context.size}
								: undefined
						}
						value={`${context.used.toLocaleString()} / ${context.size.toLocaleString()} tokens`}
					/>
				)}
				{context?.cost && (
					<Metric
						label="Reported session cost"
						value={`${context.cost.amount} ${context.cost.currency}`}
					/>
				)}
			</dl>
			{usage ? (
				<>
					<h3>Latest usage report</h3>
					<dl className="usage-metrics">
						{tokens.map(({label, count}) => (
							<Metric
								key={label}
								label={label}
								value={count.toLocaleString()}
								bar={scale > 0 ? {count, max: scale} : undefined}
							/>
						))}
						{usage.cost !== undefined && (
							<Metric label="Estimated cost" value={`${usage.cost} USD`} />
						)}
					</dl>
				</>
			) : (
				<p className="dialog-note">
					No turn usage reported in this conversation.
				</p>
			)}
		</>
	);
}
