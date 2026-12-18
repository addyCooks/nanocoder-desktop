import {ChevronRight, type LucideIcon} from 'lucide-react';
import type {ReactNode} from 'react';

export function TaskSection({
	title,
	icon: Icon,
	children,
	onToggle,
}: {
	title: string;
	icon: LucideIcon;
	children: ReactNode;
	onToggle?: (open: boolean) => void;
}) {
	return (
		<details
			className="task-section"
			onToggle={e => onToggle?.(e.currentTarget.open)}
		>
			<summary>
				<Icon size={16} aria-hidden="true" />
				{title}
				<ChevronRight size={14} aria-hidden="true" />
			</summary>
			<div className="task-content">{children}</div>
		</details>
	);
}
