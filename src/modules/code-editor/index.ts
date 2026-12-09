import { lazyComponent } from '@/shared/lazyComponent';

export { default as EditorSidebar } from '@/modules/code-editor/EditorSidebar';
export { useEditorSidebar } from '@/modules/code-editor/hooks/useEditorSidebar';

// KaTeX and Prism ride with the preview: a chunk of its own, off the first screen.
export const MarkdownPreview = lazyComponent(() => import('@/modules/code-editor/markdown/MarkdownPreview'), { preload: 'render' });
export { default as MermaidDiagram } from '@/modules/code-editor/markdown/MermaidDiagram';
