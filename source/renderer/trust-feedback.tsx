import * as React from 'react';
import {Icon} from '@/renderer/icons';
import {Button, Card} from '@/renderer/ui';

const READY_DISMISS_MS = 6000;

export interface ProjectFeedback {
	status: 'ready' | 'untrusted' | 'failed' | 'cancelled';
	message: string;
}

export function TrustFeedback({
	feedback,
	onDismiss,
	announceReadyOnly = false,
}: {
	feedback: ProjectFeedback | null;
	onDismiss?: () => void;
	announceReadyOnly?: boolean;
}): React.ReactElement | null {
	React.useEffect(() => {
		if (feedback?.status !== 'ready' || !onDismiss) return;
		const timer = setTimeout(onDismiss, READY_DISMISS_MS);
		return () => clearTimeout(timer);
	}, [feedback, onDismiss]);
	if (!feedback) return null;
	if (feedback.status === 'ready' && announceReadyOnly)
		return (
			<span
				className="overlay-sr-only"
				role="status"
				aria-label="project trust feedback"
			>
				{feedback.message}
			</span>
		);
	const failed =
		feedback.status === 'failed' || feedback.status === 'untrusted';
	return (
		<Card
			className="project-trust-feedback"
			variant={failed ? 'failure' : 'default'}
			role={failed ? 'alert' : 'status'}
			aria-label="project trust feedback"
		>
			<p>
				{feedback.status !== 'ready' && (
					<span aria-hidden="true">{failed ? '✕' : '○'} </span>
				)}
				{feedback.message}
			</p>
			{onDismiss && (
				<Button
					aria-label="dismiss notice"
					title="dismiss notice"
					onClick={onDismiss}
				>
					<Icon name="close" />
				</Button>
			)}
		</Card>
	);
}
