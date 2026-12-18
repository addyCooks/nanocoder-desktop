import {Plug} from 'lucide-react';

const marks = new Map(
	Object.entries({
		ollama: 'ollama.svg',
		'llama-cpp': 'llama.svg',
		'mlx-server': 'mlx.png',
		'rapid-mlx': 'rapid-mlx.png',
		lmstudio: 'lmstudio.svg',
		gemini: 'gemini-color.svg',
		openrouter: 'openrouter-color.svg',
		requesty: 'requesty.png',
		runcrate: 'runcrate.png',
		openai: 'openai.svg',
		anthropic: 'anthropic.svg',
		mistral: 'mistral-color.svg',
		groq: 'groq.svg',
		'z-ai': 'zai.svg',
		'z-ai-coding': 'zai.svg',
		'github-models': 'github.svg',
		'github-copilot': 'githubcopilot.svg',
		'kimi-code': 'kimi-color.svg',
		'minimax-coding': 'minimax-color.svg',
		thesean: 'thesean.png',
		poe: 'poe-color.svg',
		'atlas-cloud': 'atlascloud.svg',
		'gmi-cloud': 'gmicloud.svg',
		popnow: 'popnow.png',
		cloudgpu: 'cloudgpu.svg',
		together: 'together-color.svg',
	}),
);

export function ProviderLogo({id}: {id: string}) {
	const file = id.startsWith('chatgpt-') ? 'openai.svg' : marks.get(id);
	if (!file) return <Plug size={17} aria-hidden />;
	const monochrome =
		file.endsWith('.svg') && !file.includes('-color') && id !== 'cloudgpu';
	return (
		<img
			className="provider-logo"
			data-monochrome={monochrome}
			src={new URL(`./assets/providers/${file}`, import.meta.url).href}
			width={17}
			height={17}
			alt=""
		/>
	);
}
