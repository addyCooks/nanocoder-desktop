import type {DropdownOption} from '@/renderer/dropdown';
import type {ProjectConfigSelect} from '@/shared/ipc';

export interface ModelControl {
	id: ProjectConfigSelect['id'];
	name: string;
	heading: string;
	value: string;
	valueLabel?: string;
	options: DropdownOption[];
}

const order: ProjectConfigSelect['id'][] = [
	'provider',
	'model',
	'reasoning_effort',
];

const headings: Record<ProjectConfigSelect['id'], string> = {
	provider: 'Provider',
	model: 'Model',
	reasoning_effort: 'Reasoning effort',
};

const effortDescriptions: Record<string, string> = {
	default: 'the provider decides',
	low: 'quicker, lighter reasoning',
	medium: 'balanced speed and depth',
	high: 'deeper, slower reasoning',
};

export function modelControls(
	selects: readonly ProjectConfigSelect[],
): ModelControl[] {
	return [...selects]

		.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
		.map(select => {
			const effort = select.id === 'reasoning_effort';
			const current = select.options.find(
				option => option.value === select.currentValue,
			);
			return {
				id: select.id,
				name: effort ? 'reasoning effort' : select.id,
				heading: headings[select.id],
				value: select.currentValue,
				valueLabel:
					effort && current
						? `${current.name.toLowerCase()} effort`
						: undefined,
				options: select.options.map(option => ({
					value: option.value,
					label: option.name,
					description: effort ? effortDescriptions[option.value] : undefined,
				})),
			};
		});
}
