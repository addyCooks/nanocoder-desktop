import {Check, ChevronRight, Plus, Search, X} from 'lucide-react';
import * as React from 'react';
import {Dropdown} from '@/renderer/dropdown';
import {ProviderLogo} from '@/renderer/provider-logo';
import {Button, Loading} from '@/renderer/ui';
import type {ProjectControls} from '@/shared/ipc';
import {
	modelId,
	type ProviderSetupRequest,
	type ProviderTemplate,
	validEndpoint,
} from '@/shared/provider-setup';

type Input = Exclude<ProviderSetupRequest, {action: 'templates'}>;
type Answers = Input['answers'];
const sections = ['Provider', 'Connection', 'Models', 'Review'];
const scopes = {
	user: 'All projects',
	project: 'This project',
	session: 'Until Nanocoder stops',
};
const verificationMessages = {
	credentials:
		'The provider rejected the API key. Check the key and try again.',
	permission:
		'Access denied. Check the key permissions or choose a different model.',
	quota:
		'The provider reported a usage limit. Check your balance or try again later.',
	model:
		'The provider could not use the first model. Check the endpoint and model ID.',
	connection: 'Could not reach the provider. Check the endpoint and try again.',
	response:
		'The response did not match the selected API type. Check the endpoint and API type.',
};
const choices = {
	serviceTier: ['flex', 'priority'],
	reasoningEffort: ['xhigh', 'high', 'medium', 'low', 'minimal', 'none'],
	sortBy: ['price', 'throughput', 'latency'],
};

function Field({
	field,
	answers,
	change,
	errorId,
}: {
	errorId?: string;
	field: ProviderTemplate['fields'][number];
	answers: Answers;
	change: (key: keyof Answers, value: string) => void;
}) {
	const {name, prompt, required} = field;
	const values =
		field.type === 'boolean'
			? ['true', 'false']
			: choices[name as keyof typeof choices];
	const value = answers[name] ?? '';
	const Container = values ? 'div' : 'label';
	return (
		<Container className="setup-field">
			{name === 'apiKey' ? 'API key' + (required ? '' : ' (optional)') : prompt}
			{values ? (
				<Dropdown
					aria-label={prompt}
					value={value}
					onChange={v => change(name, v)}
					options={[
						{value: '', label: 'Default'},
						...values.map(v => ({
							value: v,
							label: v === 'true' ? 'Yes' : v === 'false' ? 'No' : v,
						})),
					]}
				/>
			) : (
				<input
					type={
						name === 'apiKey' ? 'password' : name === 'baseUrl' ? 'url' : 'text'
					}
					aria-invalid={errorId ? true : undefined}
					aria-describedby={errorId}
					required={required || name === 'providerName' || name === 'baseUrl'}
					maxLength={name === 'providerName' ? 80 : 4096}
					autoComplete="off"
					spellCheck={false}
					value={value}
					onChange={e => change(name, e.target.value)}
				/>
			)}
		</Container>
	);
}

function split(value: string) {
	return [
		...new Set(
			value
				.split(',')
				.map(v => v.trim())
				.filter(Boolean),
		),
	];
}

export function ProviderWizard({
	controls,
	onClose,
	onAdded,
}: {
	controls: ProjectControls;
	onClose(): void;
	onAdded?(name: string, model?: string): Promise<string | null>;
}) {
	const dialog = React.useRef<HTMLDialogElement>(null);
	const [templates, setTemplates] = React.useState<ProviderTemplate[]>([]);

	const [keyVerification, setKeyVerification] = React.useState(false);
	const [step, setStep] = React.useState(0);
	const [template, choose] = React.useState<ProviderTemplate>();
	const [query, search] = React.useState('');
	const [answers, setAnswers] = React.useState<Answers>({});
	const [env, setEnv] = React.useState(false);
	const [scope, setScope] = React.useState<Input['scope']>('user');
	const [modelDraft, setModelDraft] = React.useState('');
	const modelInput = React.useRef<HTMLInputElement>(null);
	const [found, setFound] = React.useState<string[] | null>(null);
	const [busy, setBusy] = React.useState(false);
	const [error, setError] = React.useState<string | {key: string}>('');
	const keyError = typeof error === 'object' ? error.key : '';
	const keyErrorId = React.useId();
	const [saved, setSaved] = React.useState('');
	const {projectId} = controls;
	const sessionKey = !!answers.apiKey && !env;
	const actualScope = sessionKey ? 'session' : scope;
	const models = split(answers.model ?? '');
	const preset = !!template && template.id !== 'custom';
	const quick = step === 1 && preset && models.length > 0;
	const finalStep = step === 3 || quick;
	const name = answers.providerName?.trim() ?? '';
	const envKey =
		env && template?.environment ? '$' + template.environment : undefined;
	const endpoint = answers.baseUrl?.trim() || template?.endpoint;
	React.useEffect(() => {
		const el = dialog.current;
		el?.showModal();
		return () => el?.close();
	}, []);
	const loadTemplates = React.useCallback(() => {
		const failed = () => {
			if (dialog.current?.isConnected)
				setError(
					'Could not load provider templates. Check the project connection and try again.',
				);
		};
		setError('');
		void window.desktop
			.providerSetup({projectId, request: {action: 'templates'}})
			.then(result => {
				if (
					!result.ok ||
					!result.value ||
					!('templates' in result.value) ||
					!result.value.templates.length
				) {
					failed();
					return;
				}
				if (dialog.current?.isConnected) {
					setKeyVerification(!!result.value.keyVerification);
					setTemplates(
						[...result.value.templates].sort(
							(a, b) => Number(b.id === 'custom') - Number(a.id === 'custom'),
						),
					);
				}
			})
			.catch(failed);
	}, [projectId]);
	React.useEffect(loadTemplates, [loadTemplates]);
	React.useEffect(() => {
		if (step === 0 && !templates.length) return;
		const selector = saved
			? 'footer button'
			: step === 3
				? '[role="combobox"],footer button[type="submit"]'
				: step === 1 && preset
					? '.setup-body input:not(details input), .setup-body [role="combobox"]:not(details [role="combobox"]),footer button[type="submit"]'
					: '.setup-body input';
		dialog.current?.querySelector<HTMLElement>(selector)?.focus();
	}, [step, templates, saved, preset]);
	React.useEffect(() => {
		if (!error || busy) return;
		const el = dialog.current;
		if (keyError) {
			el?.querySelector<HTMLInputElement>('input[type="password"]')?.select();
			if (env)
				el?.querySelector<HTMLInputElement>('.setup-check input')?.focus();
		}
		el?.querySelector('[role="alert"]')?.scrollIntoView({block: 'nearest'});
	}, [error, busy, keyError, env]);
	function move(next: number) {
		setStep(next);
		search('');
		setError('');
		if (!next) {
			setAnswers({});
			setModelDraft('');
			choose(undefined);
			setFound(null);
			setEnv(false);
		}
	}
	function change(key: keyof Answers, value: string) {
		setAnswers(previous => ({...previous, [key]: value}));
		if (key !== 'model') setFound(null);
		setError('');
	}
	function select(item: ProviderTemplate) {
		choose(item);
		const defaults: Answers = Object.fromEntries(
			item.fields.map(f => [f.name, f.initial]),
		);
		if (item.id === 'custom') defaults.sdkProvider = 'openai-compatible';
		else if (defaults.providerName) {
			const existing =
				controls.configOptions
					.find(c => c.id === 'provider')
					?.options.map(o => o.value.toLowerCase()) ?? [];
			const base = defaults.providerName;
			let suffix = 2;
			while (existing.includes(defaults.providerName.toLowerCase()))
				defaults.providerName = base + ' ' + suffix++;
		}
		setAnswers(defaults);
		setEnv(!!item.available);
		setScope('user');
		move(1);
	}
	async function request(action: Input['action']) {
		if (!template || busy) return;
		if (action === 'save' && (sessionKey || envKey) && !keyVerification) {
			setError(
				'Update Nanocoder to a version that can verify API keys, then reopen the project.',
			);
			return;
		}
		setError('');
		setBusy(true);
		try {
			const result = await window.desktop.providerSetup({
				projectId,
				request: {
					action,
					scope: actualScope,
					template: template.id,
					answers: {
						...answers,
						providerName: name,
						model: models.join(','),
						...(envKey ? {apiKey: envKey} : {}),
					},
				},
			});
			if (!dialog.current?.isConnected) return;
			if (!result.ok) {
				setError(result.error.message);
				return;
			}
			const reply = result.value;
			if (!reply) return;
			if ('verificationError' in reply) {
				const reason = reply.verificationError;
				if (reason === 'credentials' || reason === 'permission') move(1);
				if (reason === 'credentials') {
					setError({
						key: env
							? 'The environment key failed. Uncheck Use ' +
								template.environment +
								' to try another key.'
							: verificationMessages.credentials,
					});
				} else setError(verificationMessages[reason]);
				return;
			}
			if (!('models' in reply)) return;
			if (action === 'discover') {
				setFound(reply.models);
				search('');
				return;
			}
			if (!reply.added) return;
			const selected =
				!controls.revision && (await onAdded?.(reply.added, reply.models[0]));
			setAnswers({});
			setSaved(
				selected
					? reply.added + ' is ready with ' + selected + '.'
					: reply.added +
							' added. ' +
							(controls.revision
								? 'Choose it on a new thread.'
								: actualScope === 'project'
									? 'Reopen this project and review folder trust before sending.'
									: 'Check your provider settings before sending.'),
			);
		} catch {
			setError(
				'Could not confirm the result. Check your provider settings before retrying.',
			);
		} finally {
			setBusy(false);
		}
	}
	function addModels(value: string) {
		const next = split([...models, value].join(','));
		if (next.length > 100 || next.some(id => !modelId.test(id))) {
			setError('Enter up to 100 valid model IDs.');
			setModelDraft(value);
			return false;
		}
		change('model', next.join(','));
		setModelDraft('');
		return true;
	}
	function advance(editModels = false) {
		if (busy || !template) return;
		if (step === 1) {
			if (sessionKey && !answers.apiKey?.trim()) {
				setError({key: 'Enter a valid API key.'});
				return;
			}
			if (!/^[\p{L}\p{N}][\p{L}\p{N} _./():+@-]{0,79}$/u.test(name)) {
				setError('Enter a provider name starting with a letter or number.');
				return;
			}
			if (
				controls.configOptions
					.find(c => c.id === 'provider')
					?.options.some(o => o.value.toLowerCase() === name.toLowerCase())
			) {
				setError('This provider already exists. Choose another name.');
				return;
			}
			if (!endpoint || !validEndpoint(endpoint)) {
				setError(
					'Use HTTPS or a local HTTP address without credentials, a query or a fragment.',
				);
				return;
			}
			if (
				answers.requestTimeout &&
				(!Number.isInteger(Number(answers.requestTimeout)) ||
					Number(answers.requestTimeout) <= 0 ||
					Number(answers.requestTimeout) > 3600000)
			) {
				setError('Use a timeout between 1 and 3600000 ms.');
				return;
			}
		}
		if (step === 2 && modelDraft.trim()) {
			if (addModels(modelDraft)) move(3);
			return;
		}
		if (
			(step === 2 || (quick && !editModels)) &&
			(!models.length ||
				models.length > 100 ||
				models.some(id => !modelId.test(id)))
		) {
			setError('Add between 1 and 100 valid model IDs.');
			return;
		}
		if (finalStep && !editModels) void request('save');
		else move(step + 1);
	}
	const matches = (item: string) =>
		item.toLowerCase().includes(query.trim().toLowerCase());
	const fields = template?.fields ?? [];
	const basic = fields.filter(
		f => f.name === 'providerName' || f.name === 'baseUrl',
	);
	const key = fields.find(f => f.name === 'apiKey');
	const advanced = fields.filter(
		f => !basic.includes(f) && f !== key && f.name !== 'model',
	);
	const renderField = (field: ProviderTemplate['fields'][number]) => (
		<Field key={field.name} field={field} answers={answers} change={change} />
	);
	const visible = templates.filter(
		item => matches(item.name) || matches(item.id),
	);
	const results = found?.filter(matches);
	const availability = (
		<>
			<div className="setup-field">
				<span>Availability</span>
				<Dropdown
					aria-label="Availability"
					value={scope}
					options={Object.entries(scopes).map(([value, label]) => ({
						value,
						label,
					}))}
					onChange={v => setScope(v as Input['scope'])}
				/>
			</div>
			{scope === 'project' && (
				<p>
					You may need to confirm folder trust again after adding a project
					endpoint.
				</p>
			)}
		</>
	);
	return (
		<dialog
			aria-label="Add provider"
			className="provider-dialog setup-dialog"
			ref={dialog}
			onCancel={event => {
				event.preventDefault();
				if (!busy || step === 2) onClose();
			}}
		>
			<form
				onSubmit={event => {
					event.preventDefault();
					advance();
				}}
			>
				<header>
					<strong>{saved ? 'Provider added' : 'Add provider'}</strong>
					{template && !saved && <span>{template.name}</span>}
				</header>
				{!saved && !quick && step !== 0 && (
					<ol>
						{sections.map((label, i) => (
							<li key={label} aria-current={step === i ? 'step' : undefined}>
								{i > 0 && <ChevronRight size={13} aria-hidden />}
								{label}
							</li>
						))}
					</ol>
				)}
				<div className="setup-body" key={step} inert={busy && finalStep}>
					{saved ? (
						<p role="status">
							<Check size={16} aria-hidden />
							{saved}
						</p>
					) : step === 0 ? (
						templates.length ? (
							<>
								<label className="setup-filter">
									<Search size={15} aria-hidden />
									<input
										aria-label="Search providers"
										placeholder="Search providers"
										type="search"
										value={query}
										onChange={e => search(e.target.value)}
									/>
								</label>
								<div className="setup-list">
									{visible.map(item => {
										return (
											<Button key={item.id} onClick={() => select(item)}>
												<ProviderLogo id={item.id} />
												{item.name}
											</Button>
										);
									})}
									{!visible.length && <p>No matching providers</p>}
								</div>
							</>
						) : error ? (
							<Button onClick={loadTemplates}>Try again</Button>
						) : (
							<Loading>Loading providers</Loading>
						)
					) : step === 1 ? (
						<>
							{!preset && (
								<>
									{basic.map(renderField)}
									<div className="setup-field">
										<span>API type</span>
										<Dropdown
											aria-label="API type"
											value={answers.sdkProvider ?? 'openai-compatible'}
											options={[
												{
													value: 'openai-compatible',
													label: 'OpenAI compatible',
												},
												{value: 'anthropic', label: 'Anthropic'},
												{value: 'google', label: 'Google Gemini'},
											]}
											onChange={v => change('sdkProvider', v)}
										/>
									</div>
								</>
							)}
							{template?.login && (
								<p>
									Uses your existing Nanocoder sign-in. Sign in through the CLI
									first if needed.
								</p>
							)}
							{key && template?.available && (
								<label className="setup-check">
									<input
										type="checkbox"
										aria-invalid={keyError ? true : undefined}
										aria-describedby={keyError ? keyErrorId : undefined}
										checked={env}
										onChange={e => {
											setEnv(e.target.checked);
											change('apiKey', '');
										}}
									/>
									Use {template.environment}
								</label>
							)}
							{key && !env && (
								<Field
									field={key}
									answers={answers}
									change={change}
									errorId={keyError ? keyErrorId : undefined}
								/>
							)}
							{keyError && (
								<p role="alert" id={keyErrorId}>
									{keyError}
								</p>
							)}
							{sessionKey && (
								<p>This key stays in memory until Nanocoder stops.</p>
							)}
							{quick && (
								<div className="setup-find setup-default">
									<div>
										<p>First model</p>
										<strong>{models[0]}</strong>
									</div>
									<Button
										disabled={busy}
										onClick={e => {
											if (e.currentTarget.form?.reportValidity()) advance(true);
										}}
									>
										Choose models
									</Button>
								</div>
							)}
							{!preset && !sessionKey && availability}
							{(preset || advanced.length > 0) && (
								<details>
									<summary>Advanced settings</summary>
									{preset && (
										<>
											{basic.map(renderField)}
											{!basic.some(f => f.name === 'baseUrl') && (
												<p>{endpoint}</p>
											)}
											{!sessionKey && availability}
										</>
									)}
									{advanced.map(renderField)}
								</details>
							)}
						</>
					) : step === 2 ? (
						<>
							<div className="model-editor">
								<label htmlFor="setup-models">Model IDs</label>
								<div className="model-tags">
									{models.map(id => (
										<button
											type="button"
											className="model-tag"
											key={id}
											disabled={busy}
											aria-label={'Remove ' + id}
											title={id}
											onClick={() => {
												change('model', models.filter(m => m !== id).join(','));
												modelInput.current?.focus();
											}}
										>
											<span>{id}</span>
											<X size={12} aria-hidden />
										</button>
									))}
									<div className="model-entry">
										<input
											id="setup-models"
											ref={modelInput}
											value={modelDraft}
											disabled={busy}
											maxLength={20100}
											placeholder="Add a model ID"
											autoComplete="off"
											spellCheck={false}
											onKeyDown={event => {
												if (event.nativeEvent.isComposing) return;
												if (
													event.key === 'Enter' ||
													event.key === ',' ||
													event.key === ' '
												) {
													event.preventDefault();
													addModels(modelDraft);
												} else if (
													event.key === 'Backspace' &&
													!modelDraft &&
													models.length
												) {
													change('model', models.slice(0, -1).join(','));
												}
											}}
											onChange={event => {
												const value = event.target.value;
												if (/[,\s]/.test(value))
													addModels(value.replace(/[\s,]+/g, ','));
												else {
													setModelDraft(value);
													setError('');
												}
											}}
											onPaste={event => {
												const text = event.clipboardData.getData('text');
												if (!/[\s,]/.test(text)) return;
												event.preventDefault();
												const {selectionStart, selectionEnd} =
													event.currentTarget;
												const pasted =
													modelDraft.slice(
														0,
														selectionStart ?? modelDraft.length,
													) +
													text +
													modelDraft.slice(selectionEnd ?? modelDraft.length);
												addModels(pasted.replace(/[\s,]+/g, ','));
											}}
										/>
										<Button
											aria-label="Add model ID"
											disabled={busy || !modelDraft.trim()}
											onClick={() => {
												addModels(modelDraft);
												modelInput.current?.focus();
											}}
										>
											<Plus size={14} aria-hidden />
										</Button>
									</div>
								</div>
							</div>
							{!template?.login && (
								<div className="setup-find">
									<p>{models.length} selected</p>
									<Button
										disabled={busy}
										onClick={() => void request('discover')}
									>
										{busy ? 'Finding models…' : 'Find models'}
									</Button>
								</div>
							)}
							{found?.length ? (
								<>
									{found.length > 6 && (
										<input
											type="search"
											aria-label="Filter models"
											placeholder="Filter models"
											value={query}
											onChange={e => search(e.target.value)}
										/>
									)}
									<div className="setup-list setup-results">
										{results?.map(id => (
											<label className="setup-check" key={id}>
												<input
													type="checkbox"
													checked={models.includes(id)}
													disabled={busy}
													onChange={e =>
														change(
															'model',
															(e.target.checked
																? [...models, id]
																: models.filter(m => m !== id)
															).join(', '),
														)
													}
												/>
												{id}
											</label>
										))}
										{!results?.length && <p>No matching models</p>}
									</div>
								</>
							) : (
								found && (
									<p role="status">
										No models returned. Check the connection or enter IDs
										manually.
									</p>
								)
							)}
						</>
					) : (
						<>
							<dl>
								<dt>Provider</dt>
								<dd>{name}</dd>
								<dt>Endpoint</dt>
								<dd>{endpoint}</dd>
								<dt>Availability</dt>
								<dd>{scopes[actualScope]}</dd>
								{(sessionKey || envKey) && (
									<>
										<dt>Credential</dt>
										<dd>{envKey ?? 'In memory'}</dd>
									</>
								)}
								<dt>Models</dt>
								<dd>{models.join(', ')}</dd>
							</dl>
							{models.length > 1 && (
								<div className="setup-field">
									<span>First model</span>
									<Dropdown
										aria-label="First model"
										value={models[0]}
										disabled={busy}
										options={models.map(value => ({value, label: value}))}
										onChange={id =>
											change(
												'model',
												[id, ...models.filter(m => m !== id)].join(','),
											)
										}
									/>
								</div>
							)}
							<p>
								{controls.revision
									? 'This conversation keeps its current model. Choose the new provider on a new thread.'
									: 'The first model will be selected for this draft.'}
							</p>
						</>
					)}
					{typeof error === 'string' && error && <p role="alert">{error}</p>}
				</div>
				<footer>
					{step > 0 && !saved && (
						<Button
							className="setup-back"
							disabled={busy}
							onClick={() => move(step - 1)}
						>
							Back
						</Button>
					)}
					<Button disabled={busy && finalStep} onClick={onClose}>
						{saved ? 'Done' : 'Cancel'}
					</Button>
					{!!step && !saved && (
						<Button type="submit" disabled={busy}>
							{finalStep
								? busy
									? sessionKey || envKey
										? 'Checking…'
										: 'Adding…'
									: 'Add provider'
								: step === 2
									? 'Review'
									: 'Continue'}
						</Button>
					)}
				</footer>
			</form>
		</dialog>
	);
}
