import * as React from 'react';
import {ApprovalRequests} from '@/renderer/approval-requests';
import {
	type AttachmentStore,
	addAttachment,
	chips,
	MAX_ATTACHMENTS,
	type PendingAttachment,
	promptAttachments,
	removeAttachment,
	replaceImage,
} from '@/renderer/attachments';
import {Composer} from '@/renderer/composer';
import {ConversationStream} from '@/renderer/conversation-stream';
import {FileSearch} from '@/renderer/file-search';
import {ImageMarkup, type ImageSource} from '@/renderer/image-markup';
import {useProjectControls} from '@/renderer/use-project-controls';
import {useStartModels} from '@/renderer/use-start-models';
import {reportDraftPresence, useThreads} from '@/renderer/use-threads';
import type {DefaultMode, NanocoderMode} from '@/shared/ipc';
import {MAX_PROMPT_IMAGES} from '@/shared/ipc';
export interface ChatSettings {
	projectName: string;
	onDefault(mode: DefaultMode): void;
	defaultMode: DefaultMode;
	locked: boolean;
	projectTurnRunning: boolean;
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
	const hasDraft = draft !== '';
	React.useLayoutEffect(() => {
		if (!hasDraft) return;
		reportDraftPresence(input, true);
		return () => reportDraftPresence(input, false);
	}, [hasDraft]);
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

	const locked =
		running ||
		workspace.loading ||
		workspace.pending ||
		preparing ||
		settings.locked ||
		live.pending ||
		start.loading;
	const waitReason = settings.projectTurnRunning
		? 'Another turn is running in this project. You can send when it ends.'
		: 'Waiting for Nanocoder…';
	const [attachments, setAttachments] = React.useState<AttachmentStore>({});
	const attached = attachments[draftKey] ?? [];
	const [picture, setPicture] = React.useState<ImageSource | null>(null);
	const [picking, setPicking] = React.useState(false);
	const search = React.useRef<HTMLInputElement>(null);
	React.useLayoutEffect(() => {
		if (picking) search.current?.focus();
	}, [picking]);
	const finish = () => {
		setPicking(false);
		setPicture(null);
		input.current?.focus();
	};
	const attach = (item: PendingAttachment) => {
		setAttachments(store => addAttachment(store, draftKey, item));
		finish();
	};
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
		if (!draft.trim() || locked || picking || picture) return;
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
					attached.length ? promptAttachments(attached) : undefined,
					draft,
					undefined,
					start.controls ? start.startFor(draftKey) : undefined,
				)
				.catch(() => null);
			if (result?.ok) {
				start.forget(draftKey);
				setAttachments({});
			} else {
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
			{active && picking && (
				<div className="side-file-search">
					<FileSearch
						projectId={projectId}
						inputRef={search}
						onBlur={() => setPicking(false)}
						onEscape={finish}
						onSelect={path => attach({kind: 'file', path})}
					>
						{null}
					</FileSearch>
				</div>
			)}
			{active && picture && (
				<ImageMarkup
					source={picture}
					projectId={projectId}
					onCancel={finish}
					onConfirm={(item, original) => {
						if (!original) return attach(item);
						setAttachments(store =>
							replaceImage(store, draftKey, original, item),
						);
						finish();
					}}
				/>
			)}
			<Composer
				sideChat
				active={active}
				inputRef={input}
				historyScope={draftKey}
				error={error || workspace.error || start.error || live.error}
				draft={draft}
				onDraft={setDraft}
				editable={!workspace.loading}
				sendReason={!running && locked ? waitReason : null}
				mode={thread?.mode ?? settings.defaultMode}
				modePending={preparing}
				defaultMode={settings.defaultMode}
				onDefault={settings.onDefault}
				projectName={settings.projectName}
				onMode={mode => void configure(mode)}
				controlReason={locked ? 'Controls are busy' : null}
				projectControls={offers ?? null}
				onConfig={(key, value) =>
					void (start.controls ? start : live).setConfig(key, value)
				}
				onProviderAdded={start.reload}
				onPrepareModels={
					locked || thread?.nanocoderSessionId ? undefined : () => configure()
				}
				commands={transcript.commands ?? []}
				context={transcript.context}
				running={running}
				stopping={!!id && workspace.cancellingThreadIds.includes(id)}
				onSend={() => void send()}
				onCancel={() => void cancel()}
				attachments={chips(attached)}
				onRemoveAttachment={key =>
					setAttachments(store => removeAttachment(store, draftKey, key))
				}
				onOpenFiles={() => setPicking(true)}
				filesDisabledReason={
					sending
						? 'Sending message'
						: attached.length >= MAX_ATTACHMENTS
							? 'Attachment limit reached'
							: undefined
				}
				onEditImage={sending ? undefined : setPicture}
				onPicture={file => {
					if (sending) return;
					if (
						attached.length >= MAX_ATTACHMENTS ||
						attached.filter(a => a.kind === 'image').length >= MAX_PROMPT_IMAGES
					) {
						setError('Attach up to four images and twenty items per message.');
						return;
					}
					setError('');
					setPicture(file);
				}}
			/>
		</div>
	);
}
