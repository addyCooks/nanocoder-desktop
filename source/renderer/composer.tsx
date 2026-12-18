import {FilePlus, ImagePlus, Pencil} from 'lucide-react';
import * as React from 'react';
import type {AttachmentChip, EditableImage} from '@/renderer/attachments';
import {composerEnter} from '@/renderer/composer-key';
import {composerStatusCopy} from '@/renderer/composer-queue';
import {stashCountLabel} from '@/renderer/draft-stash';
import {Dropdown} from '@/renderer/dropdown';
import {Icon} from '@/renderer/icons';
import {modelControls} from '@/renderer/model-controls';

import {keyHint} from '@/renderer/overlay-model';
import {
	idlePromptHistoryWalk,
	type PromptHistoryWalk,
	stepPromptHistory,
	syncPromptHistoryOnDraft,
} from '@/renderer/prompt-history';
import {ProviderDialog} from '@/renderer/provider-dialog';
import {SlashSuggestions} from '@/renderer/stream-commands';
import type {Transcript} from '@/renderer/transcript';
import {Button} from '@/renderer/ui';
import {useDictation} from '@/renderer/use-dictation';
import {
	type Citation,
	type DraftStash,
	MAX_CITATION_COMMENT_LENGTH,
	type QueuedFollowUp,
} from '@/shared/composer';
import {
	type DefaultMode,
	MAX_PROMPT_LENGTH,
	type NanocoderMode,
	type ProjectConfigSelect,
	type ProjectControls,
	type StreamCommand,
} from '@/shared/ipc';

export interface ComposerProps {
	sideChat?: boolean;
	loadingConversation?: boolean;
	startupStatus?: React.ReactNode;
	active?: boolean;
	emptyThread?: boolean;
	onOpenFiles?(): void;
	onPicture?(file: File): void;
	onEditImage?(source: EditableImage): void;
	filesDisabledReason?: string;
	draft: string;
	editable: boolean;
	sendReason: string | null;
	onReconnect?(): void;
	onProviderAdded?(preset: string, model?: string): Promise<string | null>;
	onPrepareModels?(): Promise<void>;

	controlReason: string | null;
	projectName: string;
	projectControls: ProjectControls | null;
	mode: NanocoderMode;
	defaultMode: DefaultMode;
	modePending: boolean;
	running: boolean;
	waitingForDecision?: boolean;
	stopping: boolean;
	error?: string | null;
	commands: readonly StreamCommand[];
	context?: Transcript['context'];
	attachments?: readonly AttachmentChip[];
	onRemoveAttachment?(id: string): void;
	citations?: readonly Citation[];
	// Called on every edit; the app keeps the latest text for the next send.
	onCitationComment?(id: string, comment: string): void;
	// Called when the comment field loses focus or Enter is pressed.
	onCitationCommit?(): void;
	onRemoveCitation?(id: string): void;
	followUp?: QueuedFollowUp | null;
	followUpPending?: boolean;
	stashes?: readonly DraftStash[];
	stashMenuOpen?: boolean;
	onStashMenuOpenChange?(open: boolean): void;
	onRestoreStash?(stashId: string): void;
	promptHistory?: readonly string[];
	historyScope?: string;
	inputRef?: React.RefObject<HTMLTextAreaElement | null>;
	onDraft(value: string): void;
	onSend(): void;
	onQueueFollowUp?(): void;
	onSendFollowUp?(): void;
	onRemoveFollowUp?(): void;
	onCancel(): void;
	onMode(mode: NanocoderMode): void;
	onDefault(mode: DefaultMode): void;
	onConfig(id: ProjectConfigSelect['id'], value: string): void;
}

const modes: NanocoderMode[] = [
	'normal',
	'auto-accept',
	'yolo',
	'plan',
	'architect',
];

export function Composer(props: ComposerProps) {
	const localInput = React.useRef<HTMLTextAreaElement>(null);
	const picker = React.useRef<HTMLInputElement>(null);
	const menuId = React.useId();
	const menu = React.useRef<HTMLDivElement>(null);
	const input = props.inputRef ?? localInput;
	React.useLayoutEffect(() => {
		const element = input.current;
		if (props.sideChat || !element || element.value !== props.draft) return;
		element.style.height = 'auto';
		element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
	}, [input, props.draft, props.sideChat]);
	const attachmentList = React.useRef<HTMLUListElement>(null);
	const attachmentCount = props.attachments?.length ?? 0;
	const lastAttachment = props.attachments?.at(-1);
	const lastId = lastAttachment?.id;
	const pageUrl = lastAttachment?.page?.url;
	const previous = React.useRef({count: 0, lastId, pageUrl});
	React.useLayoutEffect(() => {
		const before = previous.current;
		previous.current = {count: attachmentCount, lastId, pageUrl};
		const list = attachmentList.current;
		// Removals can change the index-based IDs of the remaining chips.
		if (
			!list ||
			attachmentCount < before.count ||
			(attachmentCount === before.count &&
				lastId === before.lastId &&
				pageUrl === before.pageUrl)
		)
			return;
		if (list.clientHeight) {
			list.scrollTop = list.scrollHeight;
			return;
		}
		// An approval can hide the mounted draft until the user expands it.
		const observer = new ResizeObserver(() => {
			if (!list.clientHeight) return;
			list.scrollTop = list.scrollHeight;
			observer.disconnect();
		});
		observer.observe(list);
		return () => observer.disconnect();
	}, [attachmentCount, lastId, pageUrl]);
	const id = React.useId();
	const descriptionId = `${id}-description`;
	const helpId = `${id}-help`;
	const noteId = `${id}-note`;
	const optionsId = `${id}-options`;
	const [optionsOpen, setOptionsOpen] = React.useState(false);
	const stashes = props.stashes ?? [];
	const stashSlot = React.useRef<HTMLDivElement>(null);
	const stashMenuOpen = props.stashMenuOpen === true;
	const stashOpenedFromInput = React.useRef(false);
	React.useEffect(() => {
		// A list opened by the shortcut moves focus to its trigger, where the arrow keys work.
		if (!stashMenuOpen) return;
		stashOpenedFromInput.current = document.activeElement === input.current;
		stashSlot.current
			?.querySelector<HTMLButtonElement>('[role="combobox"]')
			?.focus();
	}, [input, stashMenuOpen]);
	const [historyState, setHistoryState] = React.useState<{
		scope: string | undefined;
		walk: PromptHistoryWalk;
	}>({scope: props.historyScope, walk: idlePromptHistoryWalk});
	const hasAttachments = (props.attachments?.length ?? 0) > 0;
	React.useEffect(() => {
		setHistoryState({
			scope: props.historyScope,
			walk: idlePromptHistoryWalk,
		});
	}, [props.historyScope]);
	React.useEffect(() => {
		if (
			historyState.walk.index !== null &&
			(hasAttachments || props.draft !== historyState.walk.recalledText)
		)
			setHistoryState({
				scope: props.historyScope,
				walk: idlePromptHistoryWalk,
			});
	}, [
		hasAttachments,
		historyState.walk.index,
		historyState.walk.recalledText,
		props.draft,
		props.historyScope,
	]);
	const activeWalk =
		historyState.scope === props.historyScope
			? syncPromptHistoryOnDraft(historyState.walk, props.draft)
			: idlePromptHistoryWalk;
	const defaultHintId = `${id}-default`;
	const [preparing, setPreparing] = React.useState(false);
	const missingOffers =
		'available after the first message: Nanocoder supplies model options after a session exists';
	const options = props.projectControls?.configOptions ?? [];
	const [setup, setSetup] = React.useState<string | null>(null);
	const controls = modelControls(options);
	const {projectControls} = props;
	const effort = controls.find(
		c => c.id === 'reasoning_effort' && c.options.length,
	);
	const provider = controls.find(c => c.id === 'provider');
	if (provider && projectControls) {
		let action = 'add-provider';
		while (provider.options.some(o => o.value === action)) action += '-';
		provider.options.push({
			value: action,
			label: '+ Add provider',
			select: () => setSetup(projectControls.projectId),
		});
	}
	const needsProvider =
		projectControls?.providerSetup &&
		projectControls.revision === '' &&
		!controls.length;
	const ownModel = props.projectControls?.modelScope === 'thread';
	const modelTarget = ownModel
		? `this thread in project ${props.projectName}`
		: `every thread in project ${props.projectName}`;
	const modelReason =
		props.controlReason ??
		(!props.projectControls?.modelGate.enabled
			? (props.projectControls?.modelGate.reason ?? missingOffers)
			: options.length
				? null
				: missingOffers);
	const modeReason =
		props.controlReason ??
		(!props.editable ? 'this thread cannot change mode yet' : null);
	const defaultReason =
		modeReason ??
		(props.mode === 'yolo'
			? 'yolo cannot be a project default'
			: props.mode === props.defaultMode
				? 'already the project default'
				: null);
	const draftOverLimit = props.draft.trim().length > MAX_PROMPT_LENGTH;
	const blockedReason =
		props.sendReason ??
		(needsProvider ? projectControls.modelGate.reason : null) ??
		(!props.editable
			? 'this thread cannot accept input'
			: draftOverLimit
				? `message is over ${MAX_PROMPT_LENGTH.toLocaleString('en-US')} characters · shorten it to send`
				: null);
	const emptyDraft = !props.draft.trim();
	const queueLabel = props.followUp ? 'replace follow-up' : 'queue follow-up';
	const voice = useDictation(
		input,
		props.historyScope,
		props.draft,
		props.active !== false && props.editable && !props.waitingForDecision,
		props.onDraft,
	);
	const canQueue =
		!voice.active &&
		props.running &&
		!blockedReason &&
		!emptyDraft &&
		!props.followUpPending &&
		props.onQueueFollowUp !== undefined;
	const canSend =
		!voice.active && !props.running && !blockedReason && !emptyDraft;
	const canManualSend =
		!props.running &&
		props.editable &&
		props.sendReason === null &&
		!props.followUpPending &&
		props.onSendFollowUp !== undefined;
	const submit = () => {
		if (canSend) props.onSend();
		else if (canQueue) props.onQueueFollowUp?.();
	};
	const statusCopy = composerStatusCopy({
		running: props.running,
		waitingForDecision: props.waitingForDecision === true,
		queuedStatus: props.followUp?.status ?? null,
		sendReason: blockedReason,
		editable: props.editable,
		draftOverLimit,
	});
	const hint = statusCopy.hint;
	const idleEmpty =
		!props.running && !blockedReason && emptyDraft && !props.followUp;
	const description = idleEmpty ? `${hint}; enter a message to send` : hint;
	const lead = modelReason ?? modeReason;
	const note = [
		lead && `${lead.replace(/\.$/, '')}.`,
		`model applies to ${ownModel ? 'this thread only' : `every thread in ${props.projectName}`}. tools in Nanocoder's alwaysAllow list still run without asking.`,
	]
		.filter(Boolean)
		.join(' ');
	const context =
		props.context &&
		Number.isFinite(props.context.used) &&
		props.context.used >= 0 &&
		Number.isFinite(props.context.size) &&
		props.context.size > 0
			? props.context
			: undefined;
	const contextDescription = context
		? `${context.used} of ${context.size} reported context tokens`
		: undefined;
	const percentage = context
		? Math.min(100, Math.round((context.used / context.size) * 100))
		: 0;
	return (
		<>
			{projectControls && setup === projectControls.projectId && (
				<ProviderDialog
					key={props.historyScope}
					controls={projectControls}
					onAdded={props.onProviderAdded}
					onClose={() => setSetup(null)}
				/>
			)}
			{voice.notice}
			{props.error && (
				<p className="composer-alert" role="alert">
					{props.error}
				</p>
			)}
			{!props.loadingConversation &&
				(props.startupStatus ??
					(blockedReason && (
						<div className="composer-hint-row">
							<p className="gate-hint">{hint}</p>
							{props.onReconnect && (
								<button
									type="button"
									className="composer-reconnect"
									onClick={props.onReconnect}
								>
									Reconnect
								</button>
							)}
						</div>
					)))}
			{props.emptyThread && (
				<p className="composer-project">
					<Icon name="folder" />
					{props.projectName}
				</p>
			)}
			<form
				className={props.sideChat ? 'composer' : 'gate-composer composer'}
				aria-label={props.sideChat ? 'Side chat composer' : 'composer'}
				data-unavailable={!props.editable || undefined}
				onSubmit={event => {
					event.preventDefault();
					submit();
				}}
			>
				{props.followUp && (
					<section
						className="composer-followup"
						aria-label="queued follow-up"
						data-status={props.followUp.status}
					>
						<div className="composer-followup-body">
							<div className="composer-followup-status">
								<strong>
									{props.followUp.status === 'armed' ? 'Queued' : 'Held'}
								</strong>{' '}
								<span>{statusCopy.followUpHint}</span>
							</div>
							<p className="composer-followup-text">{props.followUp.text}</p>
						</div>
						<div className="composer-followup-actions">
							<Button
								className="composer-followup-remove"
								aria-label="remove queued follow-up"
								disabled={props.followUpPending}
								onClick={() => props.onRemoveFollowUp?.()}
							>
								remove
							</Button>
							{!props.running && (
								<Button
									className="composer-followup-send"
									disabled={!canManualSend}
									onClick={() => props.onSendFollowUp?.()}
								>
									send follow-up
								</Button>
							)}
						</div>
					</section>
				)}
				<span id={descriptionId} className="sr-only" aria-hidden="true">
					{description}
				</span>
				{props.attachments && props.attachments.length > 0 && (
					<ul
						ref={attachmentList}
						className="composer-attachments"
						aria-label="attached to your next message"
					>
						{props.attachments.map(chip => (
							<li
								key={chip.id}
								className="composer-chip"
								data-page={chip.page ? true : undefined}
							>
								{chip.image && props.onEditImage ? (
									<button
										type="button"
										className="composer-edit-image"
										aria-label={`Edit image ${chip.label}`}
										onClick={() =>
											chip.image && props.onEditImage?.(chip.image)
										}
									>
										{chip.thumbnail ? (
											<img width="24" height="24" alt="" src={chip.thumbnail} />
										) : (
											<Icon name="file" size={14} />
										)}
										<span className="composer-chip-label">{chip.label}</span>
										<Pencil size={13} aria-hidden="true" />
									</button>
								) : (
									<>
										{chip.thumbnail ? (
											<img width="24" height="24" alt="" src={chip.thumbnail} />
										) : (
											<Icon name={chip.page ? 'browser' : 'file'} size={14} />
										)}
										{chip.page ? (
											<span className="composer-page-label">
												<strong>{chip.page.title}</strong>
												<span>{chip.page.origin}</span>
											</span>
										) : (
											<span className="composer-chip-label">{chip.label}</span>
										)}
									</>
								)}
								<button
									type="button"
									className="composer-chip-remove"
									aria-label={`remove ${chip.label}`}
									onClick={() => props.onRemoveAttachment?.(chip.id)}
								>
									<Icon name="close" size={14} />
								</button>
							</li>
						))}
					</ul>
				)}
				{props.citations && props.citations.length > 0 && (
					<ul
						className="composer-attachments"
						aria-label="cited passages for your next message"
					>
						{props.citations.map(citation => (
							<li key={citation.id} className="composer-chip">
								<Icon name="thread" size={14} />
								<span
									className="composer-chip-label composer-citation-quote"
									title={citation.quote}
								>
									{citation.quote}
								</span>
								<input
									className="composer-citation-comment"
									aria-label="comment on the cited passage"
									placeholder="add a comment (optional)"
									maxLength={MAX_CITATION_COMMENT_LENGTH}
									defaultValue={citation.comment}
									onChange={event =>
										props.onCitationComment?.(citation.id, event.target.value)
									}
									onBlur={() => props.onCitationCommit?.()}
									onKeyDown={event => {
										if (event.key !== 'Enter') return;
										event.preventDefault();
										props.onCitationCommit?.();
										props.inputRef?.current?.focus();
									}}
								/>
								<button
									type="button"
									className="composer-chip-remove"
									aria-label="remove cited passage"
									onClick={() => props.onRemoveCitation?.(citation.id)}
								>
									<Icon name="close" size={14} />
								</button>
							</li>
						))}
					</ul>
				)}
				<label className="composer-message">
					<span className="sr-only">
						{props.sideChat ? 'Side chat message' : 'message'}
					</span>
					<textarea
						onPaste={event => {
							const file = Array.from(event.clipboardData.files).find(file =>
								file.type.startsWith('image/'),
							);
							if (file && props.onPicture) {
								event.preventDefault();
								props.onPicture(file);
							}
						}}
						onDragOver={event => {
							if (event.dataTransfer.types.includes('Files'))
								event.preventDefault();
						}}
						onDrop={event => {
							const file = event.dataTransfer.files[0];
							if (file) {
								event.preventDefault();
								props.onPicture?.(file);
							}
						}}
						readOnly={voice.active}
						className="composer-inactive-control"
						data-region-focus-target=""
						ref={input}
						value={voice.value}
						onChange={event => {
							if (historyState.walk.index !== null)
								setHistoryState({
									scope: props.historyScope,
									walk: idlePromptHistoryWalk,
								});
							props.onDraft(event.currentTarget.value);
						}}
						onKeyDown={event => {
							if (voice.active) return;
							const keyEvent = {
								key: event.key,
								shiftKey: event.shiftKey,
								altKey: event.altKey,
								ctrlKey: event.ctrlKey,
								metaKey: event.metaKey,
								isComposing: event.nativeEvent.isComposing,
								keyCode: event.nativeEvent.keyCode,
							};
							if (composerEnter(keyEvent)) {
								event.preventDefault();
								setHistoryState({
									scope: props.historyScope,
									walk: idlePromptHistoryWalk,
								});
								submit();
								return;
							}
							if (props.promptHistory) {
								const step = stepPromptHistory(activeWalk, {
									event: keyEvent,
									draft: props.draft,
									hasAttachments: (props.attachments?.length ?? 0) > 0,
									history: props.promptHistory,
								});
								if (step.handled) {
									event.preventDefault();
									setHistoryState({
										scope: props.historyScope,
										walk: step.walk,
									});
									props.onDraft(step.draft);
								} else if (step.walk !== activeWalk) {
									setHistoryState({
										scope: props.historyScope,
										walk: step.walk,
									});
								}
							}
						}}
						disabled={!props.editable}
						placeholder={statusCopy.placeholder}
						aria-describedby={`${descriptionId} ${helpId}`}
						rows={props.sideChat ? 1 : 2}
					/>
				</label>
				<SlashSuggestions
					commands={props.commands}
					draft={props.draft}
					disabled={!props.editable}
					onInsert={value => {
						if (historyState.walk.index !== null)
							setHistoryState({
								scope: props.historyScope,
								walk: idlePromptHistoryWalk,
							});
						props.onDraft(value);
						input.current?.focus();
					}}
				/>
				<div className="composer-control-rail">
					<div className="composer-control-group composer-input-actions">
						{(props.onOpenFiles || props.onPicture) && (
							<>
								<Button
									aria-label="Add attachment"
									title={props.filesDisabledReason ?? 'Add attachment'}
									disabled={!!props.filesDisabledReason}
									aria-description={props.filesDisabledReason}
									popoverTarget={menuId}
								>
									<Icon name="plus" />
								</Button>
								<div
									id={menuId}
									ref={menu}
									popover="auto"
									className="dropdown-list attachment-menu"
								>
									{props.onOpenFiles && (
										<Button
											onClick={() => {
												menu.current?.hidePopover();
												props.onOpenFiles?.();
											}}
										>
											<FilePlus size={16} aria-hidden="true" />
											Attach file
										</Button>
									)}
									{props.onPicture && (
										<Button
											onClick={() => {
												menu.current?.hidePopover();
												picker.current?.click();
											}}
										>
											<ImagePlus size={16} aria-hidden="true" />
											Attach picture
										</Button>
									)}
								</div>
								<input
									hidden
									type="file"
									accept="image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif,image/x-icon"
									ref={picker}
									onChange={event => {
										const file = event.target.files?.[0];
										event.target.value = '';
										if (file) props.onPicture?.(file);
									}}
								/>
							</>
						)}
						<Dropdown
							className="composer-pill composer-mode"
							placement="up"
							aria-label={
								props.sideChat ? 'Side chat mode' : 'mode for this thread'
							}
							aria-describedby={noteId}
							value={props.mode}
							disabled={!!modeReason}
							options={modes.map(mode => ({value: mode, label: mode}))}
							onChange={value => props.onMode(value as NanocoderMode)}
						/>
						<button
							type="button"
							className="composer-options-toggle"
							aria-label="mode and project default details"
							title="mode and project default"
							aria-expanded={optionsOpen}
							aria-controls={optionsId}
							onClick={() => setOptionsOpen(open => !open)}
						>
							<Icon name="more" size={16} />
						</button>
					</div>
					<div className="composer-control-group composer-send-actions">
						{stashes.length > 0 && (
							<div className="composer-stash" ref={stashSlot}>
								<Dropdown
									className="composer-pill composer-stash-menu"
									placement="up"
									align="end"
									aria-label="stashed drafts"
									value=""
									placeholder={stashCountLabel(stashes.length)}
									options={stashes.map(stash => ({
										value: stash.id,
										label: stash.preview,
									}))}
									open={stashMenuOpen}
									onOpenChange={props.onStashMenuOpenChange}
									onEscape={() => {
										if (stashOpenedFromInput.current) input.current?.focus();
									}}
									disabled={props.followUpPending === true}
									onChange={id => props.onRestoreStash?.(id)}
								/>
							</div>
						)}
						{needsProvider ? (
							<Button
								disabled={!!props.controlReason}
								onClick={() => setSetup(projectControls.projectId)}
							>
								+ Add provider
							</Button>
						) : controls.length ? (
							controls
								.filter(c => c.id !== 'reasoning_effort')
								.map(control => (
									<Dropdown
										key={control.id}
										className={`composer-pill composer-${control.id === 'reasoning_effort' ? 'effort' : control.id}`}
										placement="up"
										align="end"
										aria-label={`${control.name} for ${modelTarget}`}
										aria-describedby={noteId}
										valueTitle={
											control.id === 'model' ? effort?.valueLabel : undefined
										}
										submenu={
											control.id === 'model' && effort
												? {
														label: 'Effort',
														value: effort.value,
														options: effort.options,
														onChange: value =>
															props.onConfig('reasoning_effort', value),
													}
												: undefined
										}
										value={control.value}
										valueLabel={control.valueLabel}
										disabled={!!modelReason}
										options={control.options}
										onChange={value => props.onConfig(control.id, value)}
									/>
								))
						) : (
							<Button
								disabled={!props.onPrepareModels || preparing}
								onClick={() => {
									if (props.onPrepareModels) {
										setPreparing(true);
										void props
											.onPrepareModels()
											.finally(() => setPreparing(false));
									}
								}}
								title={
									props.onPrepareModels
										? 'Choose model'
										: (modelReason ?? undefined)
								}
								aria-label={
									props.sideChat
										? 'Choose model'
										: `model and provider for ${modelTarget}`
								}
								aria-describedby={noteId}
							>
								<Icon name="runtime" size={14} />
								{preparing ? 'Loading…' : 'Model'}
							</Button>
						)}
						{context && (
							<span
								className="composer-pill composer-context"
								role="progressbar"
								aria-label="reported context use"
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={percentage}
								aria-valuetext={contextDescription}
								title={contextDescription}
							>
								Context {percentage}%
							</span>
						)}
						<div className="composer-turn-actions">
							{voice.buttons}
							{props.running && (
								<Button
									className="composer-cancel"
									aria-label={props.sideChat ? 'Stop side chat' : undefined}
									disabled={props.stopping}
									onClick={props.onCancel}
								>
									{props.stopping ? 'cancelling turn' : 'cancel turn'}
								</Button>
							)}
							{(!props.sideChat || !props.running || props.onQueueFollowUp) && (
								<Button
									className="composer-send"
									type="submit"
									aria-label={
										props.running
											? queueLabel
											: props.sideChat
												? 'Send side chat'
												: 'send'
									}
									title={
										!props.running
											? 'Send message'
											: props.followUp
												? 'Replace the follow-up for the next turn'
												: 'Queue for the next turn'
									}
									data-state={
										props.running
											? 'queue'
											: props.editable
												? 'ready'
												: 'unavailable'
									}
									disabled={!(canSend || canQueue)}
									aria-describedby={descriptionId}
								>
									{props.running ? queueLabel : <Icon name="send" size={18} />}
								</Button>
							)}
						</div>
					</div>
				</div>
				<p id={helpId} className="sr-only composer-help">
					<span>
						{keyHint(
							props.running ? '↵ queue · ⇧↵ newline' : '↵ send · ⇧↵ newline',
						)}
					</span>
					{props.commands.length > 0 && <span>/ advertised commands</span>}
				</p>
			</form>
			<div className="composer-options">
				<p className="sr-only">
					<span id={noteId}>{note}</span>
				</p>
				{props.modePending && (
					<p className="sr-only">{props.mode} · pending first message.</p>
				)}
				<div id={optionsId} className="gate-actions" hidden={!optionsOpen}>
					{!needsProvider && !provider && projectControls?.providerSetup && (
						<Button onClick={() => setSetup(projectControls.projectId)}>
							+ Add provider
						</Button>
					)}
					<Button
						disabled={!!defaultReason}
						aria-describedby={defaultHintId}
						onClick={() => {
							if (!defaultReason && props.mode !== 'yolo')
								props.onDefault(props.mode);
						}}
					>
						use as this project's default
					</Button>
					<p id={defaultHintId} className="gate-hint">
						project default: {props.defaultMode}
						{defaultReason ? ` · ${defaultReason}` : ''}
					</p>
				</div>
			</div>
		</>
	);
}

// Reads the draft itself, so typing re-renders the composer alone and not the
// app that holds it.
export function ConnectedComposer({
	subscribeDraft,
	getDraft,
	...props
}: Omit<ComposerProps, 'draft'> & {
	subscribeDraft(listener: () => void): () => void;
	getDraft(): string;
}) {
	const draft = React.useSyncExternalStore(subscribeDraft, getDraft, getDraft);
	return <Composer {...props} draft={draft} />;
}
