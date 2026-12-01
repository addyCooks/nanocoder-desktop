// A choice the user makes while the saved panel is still loading wins over the saved one.
export function inspectorPersistence<T>(io: {
	load(): Promise<T | null>;
	save(value: T | null): void;
	restore(value: T): void;
}) {
	let loaded = false;
	let choice: {value: T | null} | null = null;
	const settle = (saved: T | null) => {
		loaded = true;
		if (choice) io.save(choice.value);
		else if (saved !== null) io.restore(saved);
	};
	const ready = io.load().then(settle, () => settle(null));
	return {
		ready,
		changed(value: T | null) {
			if (loaded) io.save(value);
			else choice = {value};
		},
	};
}
