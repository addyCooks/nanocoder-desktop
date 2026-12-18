// Service and shared workers send with no webContents id; apply every tab’s policy in the partition (BRW-13).
export function fromView(
	webContentsId: number | undefined,
	viewId: number,
): boolean {
	return webContentsId === undefined || webContentsId === viewId;
}
