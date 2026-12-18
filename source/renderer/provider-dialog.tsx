import * as React from 'react';
import {Dropdown} from '@/renderer/dropdown';
import {ProviderWizard} from '@/renderer/provider-wizard';
import {Button} from '@/renderer/ui';
import type {ProjectControls, WorkspaceRequests} from '@/shared/ipc';

type Preset = WorkspaceRequests['addProvider']['preset'];
const presets: Record<Preset, string> = {
	Ollama: 'Local server on port 11434',
	'LM Studio': 'Local server on port 1234',
	Google: 'Requires GEMINI_API_KEY in the Nanocoder environment',
	Anthropic: 'Requires ANTHROPIC_API_KEY in the Nanocoder environment',
	OpenAI: 'Requires OPENAI_API_KEY in the Nanocoder environment',
	OpenRouter: 'Requires OPENROUTER_API_KEY in the Nanocoder environment',
};

interface Props {
	controls: ProjectControls;
	onClose(): void;
	onAdded?(preset: string, model?: string): Promise<string | null>;
}
export function ProviderDialog(props: Props) {
	return props.controls.providerSetup ? (
		<ProviderWizard {...props} />
	) : (
		<PresetDialog {...props} />
	);
}
function PresetDialog({controls, onClose, onAdded}: Props) {
	const dialog = React.useRef<HTMLDialogElement>(null);
	const providers =
		controls.configOptions.find(item => item.id === 'provider')?.options ?? [];
	const options = Object.keys(presets)
		.filter(
			name =>
				!providers.some(p => p.value.toLowerCase() === name.toLowerCase()),
		)
		.map(value => ({value, label: value}));
	const [preset, setPreset] = React.useState(
		options[0]?.value as Preset | undefined,
	);
	const [model, setModel] = React.useState('');
	const [busy, setBusy] = React.useState(false);
	const [message, setMessage] = React.useState('');
	const [saved, setSaved] = React.useState(false);
	React.useEffect(() => {
		const el = dialog.current;
		el?.showModal();
		return () => el?.close();
	}, []);
	async function save() {
		if (!preset || busy) return;
		setBusy(true);
		setMessage('');
		try {
			const result = await window.desktop.addProvider({
				projectId: controls.projectId,
				preset,
				model: model.trim(),
			});
			if (!dialog.current?.isConnected) return;
			if (!result.ok) setMessage(result.error.message);
			else if (result.value) {
				if (!controls.revision) await onAdded?.(preset, model.trim());
				setSaved(true);
			}
		} catch {
			setMessage(
				'Could not confirm the provider. Check Nanocoder settings before retrying.',
			);
		} finally {
			setBusy(false);
		}
	}
	return (
		<dialog
			className="provider-dialog"
			ref={dialog}
			aria-label="Add provider"
			onCancel={e => {
				e.preventDefault();
				if (!busy) onClose();
			}}
		>
			<form
				onSubmit={e => {
					e.preventDefault();
					void save();
				}}
			>
				<strong>Add provider</strong>
				{saved ? (
					<p role="status">
						{preset} added.{' '}
						{controls.revision
							? 'Select it on a new thread.'
							: 'Check the selected model before sending.'}
					</p>
				) : controls.canAddProvider && preset ? (
					<>
						<Dropdown
							aria-label="Provider"
							value={preset}
							options={options}
							onChange={v => {
								setPreset(v as Preset);
								setMessage('');
								setModel('');
							}}
						/>
						<p>{presets[preset]}. Saved for all projects.</p>
						<label>
							Model ID
							<input
								required
								maxLength={200}
								value={model}
								onChange={e => setModel(e.target.value)}
								placeholder="Enter the exact model ID"
							/>
						</label>
						{message && <p role="alert">{message}</p>}
					</>
				) : (
					<p>
						For other providers or older versions, run <code>nanocoder</code> in
						your terminal, enter <code>/settings providers</code> and choose Add
						provider. Restart Nanocoder after saving.
					</p>
				)}
				<footer>
					<Button disabled={busy} onClick={onClose}>
						{saved || !controls.canAddProvider || !preset ? 'Done' : 'Cancel'}
					</Button>
					{!saved && controls.canAddProvider && preset && (
						<button
							type="submit"
							disabled={
								busy ||
								!/^[a-zA-Z0-9][a-zA-Z0-9._:+/-]{0,199}$/.test(model.trim())
							}
						>
							Add provider
						</button>
					)}
				</footer>
			</form>
		</dialog>
	);
}
