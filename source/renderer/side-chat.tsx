import {ArrowUp, Square} from 'lucide-react';
import * as React from 'react';
import {ApprovalRequests} from '@/renderer/approval-requests';
import {modes} from '@/renderer/composer';
import {ConversationStream} from '@/renderer/conversation-stream';

import {Dropdown} from '@/renderer/dropdown';
import {modelControls} from '@/renderer/model-controls';
import {useProjectControls} from '@/renderer/use-project-controls';
import {useStartModels} from '@/renderer/use-start-models';
import {useThreads} from '@/renderer/use-threads';
import type {DefaultMode, NanocoderMode} from '@/shared/ipc';
export interface ChatSettings {
	defaultMode: DefaultMode;
	locked: boolean;
	start: boolean;
}
export function SideChat({
	settings,
	parentId,
	onBranch,
	projectId,
	active,
	onCopy,
}: {
	settings: ChatSettings;
	projectId: string;
	parentId: string | null;
	onBranch(child: string, parent: string): void;
	active: boolean;
	onCopy(text: string): void;
}) {
	const parent = React.useRef(parentId);
	const controls = useThreads(projectId, false, true);
	const {workspace} = controls;
	const transcript = React.useSyncExternalStore(
		controls.subscribeTranscript,
		controls.getTranscript,
	);
	const [draft, setDraft] = React.useState('');
	const [sending, setSending] = React.useState(false);
	const [error, setError] = React.useState('');
	const input = React.useRef<HTMLTextAreaElement>(null);
	const stream = React.useRef<HTMLDivElement>(null);
	const id = workspace.activeThreadId;
	const thread = workspace.threads.find(item => item.id === id);
	const running = sending || thread?.runState === 'running';
	const [preparing, setPreparing] = React.useState(false);
	const draftKey = React.useId();
	const start = useStartModels(
		projectId,
		draftKey,
		settings.start && !thread?.nanocoderSessionId,
	);
	const live = useProjectControls(
		id ? projectId : null,
		settings.locked ? 'Project busy' : null,
		!settings.locked,
		id ?? undefined,
	);
	const offers = start.controls ?? live.controls;
	const choices = modelControls(offers?.configOptions ?? []);
	const locked =
		running ||
		workspace.loading ||
		workspace.pending ||
		preparing ||
		settings.locked ||
		live.pending ||
		start.loading;
	const ensureChild = async () => {
		if (id) return id;
		const child = await controls.create();
		if (child && parent.current) onBranch(child, parent.current);
		return child;
	};
	const configure = async (mode?: NanocoderMode) => {
		if (locked) return;
		setPreparing(true);
		setError('');
		try {
			const child = await ensureChild();
			if (!child || !input.current) return;
			if (mode) {
				await controls.setMode(child, mode);
				return;
			}
			const result = await window.desktop.openThread({
				projectId,
				threadId: child,
				prepareModels: true,
			});
			if (!result.ok) setError(result.error.message);
			else await live.reload();
		} finally {
			setPreparing(false);
		}
	};
	const cancel = async () => {
		if (id) await controls.cancel(id);
	};
	const send = async () => {
		if (!draft.trim() || locked) return;
		setSending(true);
		setError('');
		try {
			const child = await ensureChild();
			if (!child) {
				setError('Could not start the chat.');
				return;
			}
			if (!input.current) return;

			setDraft(current => (current === draft ? '' : current));
			const result = await controls
				.send(
					undefined,
					draft,
					undefined,
					start.controls ? start.startFor(draftKey) : undefined,
				)
				.catch(() => null);
			if (result?.ok) start.forget(draftKey);
			else {
				setDraft(current => current || draft);
				setError(result?.error.message ?? 'Could not send the message.');
			}
		} finally {
			setSending(false);
		}
	};
	React.useEffect(() => {
		if (active) input.current?.focus();
	}, [active]);
	React.useEffect(() => {
		if (active && transcript.items.length && stream.current)
			stream.current.scrollTop = stream.current.scrollHeight;
	}, [active, transcript.items]);
	return (
		<div className="side-chat">
			<div className="side-chat-stream" ref={stream}>
				<ConversationStream
					transcript={transcript}
					running={running}
					onCopy={onCopy}
					onStopTurn={cancel}
				/>
			</div>
			{active && thread && (
				<ApprovalRequests
					requests={transcript.permissions}
					mode={thread.mode}
					busy={running}
					fallbackFocus={input}
					showDraft={false}
					onToggleDraft={() => {}}
					stopping={workspace.cancellingThreadIds.includes(thread.id)}
					onCancel={() => void cancel()}
					onAnswer={(requestId, optionId) =>
						controls.answer(thread.id, requestId, optionId)
					}
				/>
			)}
			{(error || workspace.error || start.error || live.error) && (
				<p role="alert">
					{error || workspace.error || start.error || live.error}
				</p>
			)}
			<form
				className="composer"
				onSubmit={event => {
					event.preventDefault();
					void send();
				}}
			>
				<textarea
					aria-label="Side chat message"
					placeholder="Ask about this project…"
					rows={2}
					ref={input}
					value={draft}
					onChange={event => setDraft(event.target.value)}
					onKeyDown={event => {
						if (
							event.key === 'Enter' &&
							!event.shiftKey &&
							!event.nativeEvent.isComposing
						) {
							event.preventDefault();
							void send();
						}
					}}
				/>
				<div className="composer-control-rail">
					<Dropdown
						className="composer-pill composer-mode"
						placement="up"
						aria-label="Side chat mode"
						value={thread?.mode ?? settings.defaultMode}
						disabled={locked}
						options={modes.map(value => ({value, label: value}))}
						onChange={value => void configure(value as NanocoderMode)}
					/>
					{choices.length ? (
						choices.map(control => (
							<Dropdown
								key={control.id}
								className={'composer-pill composer-' + control.id}
								placement="up"
								align="end"
								aria-label={
									'Side chat ' +
									control.name +
									(offers?.modelScope === 'project'
										? ' for every thread in this project'
										: '')
								}
								heading={control.heading}
								value={control.value}
								valueLabel={control.valueLabel}
								disabled={locked || !offers?.modelGate.enabled}
								options={control.options}
								onChange={value =>
									void (start.controls ? start : live).setConfig(
										control.id,
										value,
									)
								}
							/>
						))
					) : (
						<button
							type="button"
							className="composer-pill"
							aria-label="Choose model"
							disabled={locked || !!thread?.nanocoderSessionId}
							onClick={() => void configure()}
						>
							Model
						</button>
					)}
					{running ? (
						<button
							type="button"
							className="side-send"
							aria-label="Stop side chat"
							onClick={() => void cancel()}
						>
							<Square size={15} />
						</button>
					) : (
						<button
							type="submit"
							className="side-send"
							aria-label="Send side chat"
							disabled={!draft.trim() || locked}
						>
							<ArrowUp size={17} />
						</button>
					)}
				</div>
			</form>
		</div>
	);
}
