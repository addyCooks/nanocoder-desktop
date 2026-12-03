import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import test from 'ava';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const builder = createRequire(require.resolve('electron-builder/package.json'));
const appBuilder = createRequire(
	builder.resolve('app-builder-lib/package.json'),
);
const rebuild = createRequire(appBuilder.resolve('@electron/rebuild'));
const nodeGyp = createRequire(rebuild.resolve('node-gyp/package.json'));
const tar = nodeGyp('tar');

const installHeaders = test.macro(async (t, options) => {
	const {matchingChecksum = true, incompleteLocalArchive = false} = options;
	const directory = await mkdtemp(path.join(tmpdir(), 'headers-install-'));
	t.teardown(() => rm(directory, {recursive: true, force: true}));
	const source = path.join(directory, 'headers');
	await mkdir(source);
	await writeFile(path.join(source, 'test.h'), '/* test header */\n');
	const archivePath = path.join(directory, 'headers.tar.gz');
	await tar.create({file: archivePath, cwd: directory, gzip: true}, [
		'headers',
	]);
	const archive = await readFile(archivePath);
	if (incompleteLocalArchive)
		await writeFile(archivePath, archive.subarray(0, -8));
	const version = '24.1.0';
	const archiveName = `node-v${version}-headers.tar.gz`;
	const nodeLib = 'test library';
	const digest = value => createHash('sha256').update(value).digest('hex');
	const server = createServer((request, response) => {
		if (request.url.endsWith(archiveName)) {
			response.write(archive.subarray(0, -8), () => {
				response.end(archive.subarray(-8));
			});
			return;
		}
		if (request.url.endsWith('/node.lib')) {
			response.end(nodeLib);
			return;
		}
		if (request.url.endsWith('/SHASUMS256.txt')) {
			response.end(
				`${digest(matchingChecksum ? archive : 'other download')}  ${archiveName}\n` +
					`${digest(nodeLib)}  win-${process.arch}/node.lib\n`,
			);
			return;
		}
		response.writeHead(404).end();
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	t.teardown(() => server.close());
	const cache = path.join(directory, 'cache');
	const installation = run(
		process.execPath,
		[
			nodeGyp.resolve('node-gyp/bin/node-gyp.js'),
			'install',
			version,
			`--devdir=${cache}`,
			`--dist-url=http://127.0.0.1:${server.address().port}`,
			'--noproxy=127.0.0.1',
			'--verbose',
			...(incompleteLocalArchive ? [`--tarball=${archivePath}`] : []),
		],
		{cwd: directory, timeout: 10_000},
	);
	if (incompleteLocalArchive) {
		await t.throwsAsync(installation, {message: /unexpected end of file/});
		return;
	}
	if (!matchingChecksum) {
		const error = await t.throwsAsync(installation, {
			message: /local checksum .* not match remote/,
		});
		t.notRegex(error.stderr, /extracted file from tarball/);
		return;
	}
	await installation;
	t.is(
		await readFile(path.join(cache, version, 'test.h'), 'utf8'),
		'/* test header */\n',
	);
});

test(
	'node-gyp installs headers from a complete chunked download',
	installHeaders,
	{},
);
test('node-gyp checks the download before unpacking headers', installHeaders, {
	matchingChecksum: false,
});
test('node-gyp refuses an incomplete local gzip archive', installHeaders, {
	incompleteLocalArchive: true,
});
