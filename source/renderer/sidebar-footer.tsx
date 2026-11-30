import * as React from 'react';
import {Icon} from '@/renderer/icons';
import {Button} from '@/renderer/ui';

interface SidebarFooterProps {
	runtimeError?: string;
	onCheckRuntime?(): void;
	onOpenUsage?(opener: HTMLElement): void;
	onOpenSettings?(opener: HTMLElement): void;
}

export function SidebarFooter({
	runtimeError,
	onCheckRuntime,
	onOpenUsage,
	onOpenSettings,
}: SidebarFooterProps): React.ReactElement {
	return (
		<div className="sidebar-footer">
			<div className="footer-navigation">
				{onOpenUsage && (
					<Button
						className="footer-icon-button"
						aria-label="usage and stats"
						aria-haspopup="dialog"
						title="Usage and stats"
						onClick={event => onOpenUsage?.(event.currentTarget)}
					>
						<Icon name="usage" /> Usage
					</Button>
				)}
				{onOpenSettings && (
					<Button
						className="footer-icon-button"
						aria-label="settings"
						aria-haspopup="dialog"
						title="Settings"
						onClick={event => onOpenSettings?.(event.currentTarget)}
					>
						<Icon name="settings" />
					</Button>
				)}
			</div>
			{runtimeError && (
				<div className="footer-alert">
					<p role="alert">{runtimeError}</p>
					{onCheckRuntime && (
						<Button className="footer-text-button" onClick={onCheckRuntime}>
							check again
						</Button>
					)}
				</div>
			)}
		</div>
	);
}
