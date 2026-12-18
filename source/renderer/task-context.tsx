import {Layers} from 'lucide-react';
import {useEffect, useState} from 'react';
import type {AttachmentChip} from '@/renderer/attachments';
import {contextFiles, skillsPath} from '@/renderer/context-files';
import {commandDraft} from '@/renderer/stream-commands';
import {TaskSection} from '@/renderer/task-section';
import type {Transcript} from '@/renderer/transcript';
import {Button} from '@/renderer/ui';
import type {StreamCommand} from '@/shared/ipc';

interface Scope {
	projectId: string;
	onFile(path: string): void;
}

function ContextFiles({projectId, path, onFile}: Scope & {path: string}) {
	const [listing, setListing] = useState<{
		items: {name: string; folder: boolean}[];
		limited: boolean;
	} | null>(null);
	useEffect(() => {
		let stale = false;
		void window.desktop.files
			.list({projectId, path})
			.catch(() => null)
			.then(result => {
				if (stale) return;
				if (!result?.ok) {
					setListing({items: [], limited: false});
					return;
				}
				const {entries, incomplete, notShown} = result.value;
				const names = new Set(contextFiles(path, entries));
				setListing({
					items: entries
						.filter(item => names.has(item.name))
						.map(item => ({
							name: item.name,
							folder: item.kind === 'directory',
						})),
					limited: incomplete || notShown > 0,
				});
			});
		return () => {
			stale = true;
		};
	}, [projectId, path]);
	const [skill, setSkill] = useState('');
	if (!listing) return <p>Checking project files…</p>;
	return (
		<>
			{listing.items.length === 0 && (
				<p>
					{path
						? 'No readable skill definitions found.'
						: 'No project instructions or MCP file found.'}
				</p>
			)}
			<div className="task-actions">
				{listing.items.map(({name, folder}) => {
					const file = [path, name].filter(Boolean).join('/');
					return folder ? (
						<Button
							key={file}
							type="button"
							aria-expanded={skill === file}
							onClick={() => setSkill(skill === file ? '' : file)}
						>
							{name}
						</Button>
					) : (
						<Button key={file} type="button" onClick={() => onFile(file)}>
							{name}
						</Button>
					);
				})}
			</div>
			{listing.limited && <p>Partial listing. Browse Files to inspect more.</p>}
			{skill && (
				<>
					<p>{skill}</p>
					<ContextFiles
						key={skill}
						projectId={projectId}
						path={skill}
						onFile={onFile}
					/>
				</>
			)}
		</>
	);
}

export function TaskContext({
	projectId,
	onFile,
	context,
	attachments,
	commands,
	onRemove,
	onInsert,
	editable,
	empty,
}: Scope & {
	context: Transcript['context'];
	attachments: AttachmentChip[];
	commands: readonly StreamCommand[];
	onRemove(id: string): void;
	onInsert(command: string): void;
	editable: boolean;
	empty: boolean;
}) {
	const [open, setOpen] = useState(false);
	return (
		<TaskSection
			title="Chat context and tools"
			icon={Layers}
			onToggle={setOpen}
		>
			{open && (
				<section>
					<h3>Current chat</h3>
					<p>
						{context
							? `${context.used.toLocaleString()} of ${context.size.toLocaleString()} tokens used`
							: 'No context usage reported yet.'}
					</p>
					{attachments.length === 0 && <p>No draft attachments.</p>}
					{attachments.map(attachment => (
						<div key={attachment.id}>
							{attachment.label}
							<Button
								type="button"
								disabled={!editable}
								onClick={() => onRemove(attachment.id)}
							>
								Remove
							</Button>
						</div>
					))}
					{commands.length > 0 && (
						<>
							<p>
								Insert a session command into an empty draft. Review it before
								sending.
							</p>
							<div className="task-actions">
								{commands.map(command => {
									const draft = commandDraft(command.name);
									return (
										draft && (
											<Button
												type="button"
												title={command.description}
												key={draft}
												disabled={!editable || !empty}
												onClick={() => onInsert(draft)}
											>
												{draft.trim()}
											</Button>
										)
									);
								})}
							</div>
						</>
					)}
					<h3>Instructions and MCP servers</h3>
					<p>
						Open a file to review or edit it. Nanocoder controls which tools and
						skills load.
					</p>
					<ContextFiles projectId={projectId} path="" onFile={onFile} />
					<h3>Project skills</h3>
					<ContextFiles
						projectId={projectId}
						path={skillsPath}
						onFile={onFile}
					/>
				</section>
			)}
		</TaskSection>
	);
}
