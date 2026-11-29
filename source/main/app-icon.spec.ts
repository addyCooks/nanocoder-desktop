import {readFileSync} from 'node:fs';
import path from 'node:path';
import test from 'ava';
import {parse} from 'yaml';
import {resolveAppIconPath, setDevelopmentDockIcon} from './app-icon';

const root = path.resolve(import.meta.dirname, '../..');

test('the app icon has a 1024-pixel source and standard Linux PNG sizes', t => {
	const pngs = [
		['build/icon.png', 1024],
		...[16, 32, 48, 64, 128, 256, 512].map(
			size => [`build/icons/${size}x${size}.png`, size] as const,
		),
	] as const;
	for (const [file, size] of pngs) {
		const png = readFileSync(path.join(root, file));
		t.is(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', file);
		t.deepEqual(
			[png.readUInt32BE(16), png.readUInt32BE(20)],
			[size, size],
			file,
		);
	}
});

test('the macOS ICNS and Windows ICO have valid containers', t => {
	const icns = readFileSync(path.join(root, 'build/icon.icns'));
	t.is(icns.toString('ascii', 0, 4), 'icns');
	t.is(icns.readUInt32BE(4), icns.length);

	const ico = readFileSync(path.join(root, 'build/icon.ico'));
	t.is(ico.readUInt32LE(0), 0x00010000);
	const frames = Array.from({length: ico.readUInt16LE(4)}, (_, index) => {
		const entry = 6 + index * 16;
		return [ico.readUInt8(entry) || 256, ico.readUInt8(entry + 1) || 256];
	});
	t.deepEqual(
		frames,
		[16, 24, 32, 48, 64, 128, 256].map(size => [size, size]),
	);
});

test('electron-builder wires the native icons and copies the runtime PNG', t => {
	const config = parse(
		readFileSync(path.join(root, 'electron-builder.yml'), 'utf8'),
	);
	t.is(config.mac.icon, 'build/icon.icns');
	t.is(config.win.icon, 'build/icon.ico');
	t.is(config.linux.icon, 'build/icons');
	t.true(
		config.extraResources.some(
			(resource: {from?: string; to?: string}) =>
				resource.from === 'build/icon.png' && resource.to === 'app-icon.png',
		),
	);
});

test('the icon resolves from development output and packaged resources', t => {
	const resourcesPath = path.join(root, 'Packaged App', 'resources');
	t.is(
		resolveAppIconPath({
			isPackaged: true,
			resourcesPath,
			mainDirectory: path.join(resourcesPath, 'app.asar', 'out', 'main'),
		}),
		path.join(resourcesPath, 'app-icon.png'),
	);
	t.is(
		resolveAppIconPath({
			isPackaged: false,
			resourcesPath,
			mainDirectory: path.join(root, 'out', 'main'),
		}),
		path.join(root, 'build', 'icon.png'),
	);
});

test('only visible macOS development launches set a Dock icon', t => {
	const icon = path.join(root, 'build', 'icon.png');
	const calls: string[] = [];
	const dock = {setIcon: (value: string) => calls.push(value)};

	setDevelopmentDockIcon(dock, icon, false, true);
	setDevelopmentDockIcon(dock, icon, true, false);
	setDevelopmentDockIcon(undefined, icon, false, false);
	t.deepEqual(calls, []);

	setDevelopmentDockIcon(dock, icon, false, false);
	t.deepEqual(calls, [icon]);
});
