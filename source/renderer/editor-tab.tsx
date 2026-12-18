import * as React from 'react';
import {FilePreview, FilePreviewHeader} from '@/renderer/file-preview';
import {useFiles, useFilesView} from '@/renderer/use-files';

export function EditorTab({
	projectId,
	path,
	attachReason,
	onAttach,
	onOpenEditor,
	onReveal,
	onClose,
	guards,
}: {
	projectId: string;
	path: string;
	attachReason: string | null;
	onAttach(path: string): void;
	onOpenEditor(path: string, line?: number): void;
	onReveal(path: string): void;
	onClose(): void;
	guards: Map<string, () => boolean>;
}) {
	const {controller, open, save, edit, closePreview} = useFiles(
		projectId,
		true,
	);
	const {state} = useFilesView(controller);
	const editor = React.useRef<{save(): void}>(null);
	const [wrap, setWrap] = React.useState(false);
	React.useEffect(() => {
		open(path);
	}, [path, open]);
	React.useEffect(() => {
		guards.set(path, closePreview);
		return () => {
			guards.delete(path);
		};
	}, [path, guards, closePreview]);
	if (!state.preview) return null;
	return (
		<>
			<FilePreviewHeader
				preview={state.preview}
				wrap={wrap}
				onWrap={() => setWrap(value => !value)}
				onSave={() => editor.current?.save()}
				attachReason={attachReason}
				onAttach={onAttach}
				onOpenEditor={onOpenEditor}
				onReveal={onReveal}
				onClose={onClose}
			/>
			<FilePreview
				preview={state.preview}
				editorRef={editor}
				wrap={wrap}
				attachReason={attachReason}
				onDirty={edit}
				onSave={text => void save(text)}
			/>
		</>
	);
}
