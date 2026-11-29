import path from 'node:path';

interface IconPathOptions {
	isPackaged: boolean;
	resourcesPath: string;
	mainDirectory: string;
}

export function resolveAppIconPath(options: IconPathOptions): string {
	return options.isPackaged
		? path.join(options.resourcesPath, 'app-icon.png')
		: path.resolve(options.mainDirectory, '../../build/icon.png');
}

export function setDevelopmentDockIcon(
	dock: {setIcon(icon: string): void} | undefined,
	iconPath: string,
	isPackaged: boolean,
	hiddenWindows: boolean,
): void {
	if (!isPackaged && !hiddenWindows) dock?.setIcon(iconPath);
}
