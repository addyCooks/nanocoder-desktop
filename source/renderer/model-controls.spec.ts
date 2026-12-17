import test from 'ava';
import {modelControls} from '@/renderer/model-controls';
import type {ProjectConfigSelect} from '@/shared/ipc';

const select = (
	id: ProjectConfigSelect['id'],
	values: string[],
	current = values[0],
): ProjectConfigSelect => ({
	id,
	name: id,
	currentValue: current,
	options: values.map(value => ({
		name: value[0].toUpperCase() + value.slice(1),
		value,
	})),
});

test('orders provider, model and effort whatever order Nanocoder sends (CHAT-10)', t => {
	const controls = modelControls([
		select('reasoning_effort', ['default', 'high']),
		select('model', ['gpt-6-luna']),
		select('provider', ['chatgpt', 'local']),
	]);
	t.deepEqual(
		controls.map(control => control.id),
		['provider', 'model', 'reasoning_effort'],
	);
	t.deepEqual(
		controls.map(control => control.heading),
		['Provider', 'Model', 'Reasoning effort'],
	);
});

test('a single provider keeps the provider picker available for setup (CHAT-10)', t => {
	const controls = modelControls([
		select('provider', ['chatgpt']),
		select('model', ['gpt-6-luna', 'gpt-6-sol']),
	]);
	t.deepEqual(
		controls.map(control => control.id),
		['provider', 'model'],
	);
});

test('effort names its level on the trigger and describes each level (CHAT-10)', t => {
	const [effort] = modelControls([
		select('reasoning_effort', ['default', 'low', 'medium', 'high'], 'high'),
	]);
	t.is(effort.name, 'reasoning effort');
	t.is(effort.value, 'high');
	t.is(effort.valueLabel, 'high effort');
	t.deepEqual(
		effort.options.map(option => [option.label, option.description]),
		[
			['Default', 'the provider decides'],
			['Low', 'quicker, lighter reasoning'],
			['Medium', 'balanced speed and depth'],
			['High', 'deeper, slower reasoning'],
		],
	);
});

test('an effort level Nanocoder adds later is offered without a description (CHAT-10)', t => {
	const [effort] = modelControls([
		select('reasoning_effort', ['low', 'max'], 'max'),
	]);
	t.is(effort.valueLabel, 'max effort');
	t.is(effort.options[1].description, undefined);
});

test('model and provider keep their own labels and no trigger override (CHAT-10)', t => {
	const [model] = modelControls([select('model', ['gpt-6-luna'])]);
	t.is(model.name, 'model');
	t.is(model.valueLabel, undefined);
	t.is(model.options[0].description, undefined);
});
