import { ExternalLinkIcon } from "lucide-react";
import type { RequestInfo } from "@/lib/data";

/** Where a request can be seen: the message, pull requests. */
export const Links = ({ links }: { links: RequestInfo["links"] }) =>
	links.length > 0 && (
		<div className="flex flex-wrap gap-x-4 gap-y-1">
			{links.map((link) => (
				<a
					key={link.url}
					href={link.url}
					target="_blank"
					rel="noopener noreferrer"
					className="inline-flex items-center gap-1 underline underline-offset-3"
				>
					{link.label}
					<ExternalLinkIcon className="size-3.5" aria-hidden />
				</a>
			))}
		</div>
	);
