import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
	CodeBlock,
	CodeBlockActions,
	CodeBlockContent,
	CodeBlockCopyButton,
	CodeBlockLine,
} from "@/components/ui/code-block";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";
import { say } from "@/i18n/say";

/** Code with colours and a button to copy it. */
export function Code({ code, language }: { code: string; language: string }) {
	const lines = useHighlightedCode(code, language);
	return (
		<CodeBlock>
			<CodeBlockActions>
				<CodeBlockCopyButton value={code} />
			</CodeBlockActions>
			<CodeBlockContent>
				{lines.map((line, i) => (
					<CodeBlockLine key={i}>{line}</CodeBlockLine>
				))}
			</CodeBlockContent>
		</CodeBlock>
	);
}

const textOf = (node: ReactNode): string =>
	typeof node === "string" ? node : Array.isArray(node) ? node.map(textOf).join("") : "";

/**
 * An answer may repeat what others wrote. HTML in it stays text, pictures are not fetched as their address could carry
 * data away, and a link shows where it leads.
 */
const components: Components = {
	pre({ children }) {
		const code = Array.isArray(children) ? children[0] : children;
		const props = (code as { props?: { className?: string; children?: ReactNode } } | undefined)?.props;
		return (
			<Code code={textOf(props?.children)} language={/language-([\w-]+)/.exec(props?.className ?? "")?.[1] ?? "text"} />
		);
	},
	a: ({ href, children }) =>
		/^(https?|mailto):/i.test(href ?? "") ? (
			<a href={href} title={href} target="_blank" rel="noopener noreferrer">
				{children}
			</a>
		) : (
			<span>{children}</span>
		),
	img: ({ alt }) => <span>{`[${say().chat.image}${alt ? `: ${alt}` : ""}]`}</span>,
	table: ({ children }) => (
		<div className="overflow-x-auto">
			<table>{children}</table>
		</div>
	),
};

export function Markdown({ text }: { text: string }) {
	return (
		<div className="answer">
			<ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
				{text}
			</ReactMarkdown>
		</div>
	);
}
