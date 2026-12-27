import { XIcon } from "lucide-react";
import { Link } from "react-router";
import { Chat } from "@/components/chat";
import { Button } from "@/components/ui/button";
import { say } from "@/i18n/say";
import { useTopic } from "@/lib/data";

/** The conversation of a piece of work: beside the page where there is room, over it on a phone. */
export function TopicChat({ topic, request, onClose }: { topic: number; request?: number; onClose: () => void }) {
	const { data } = useTopic(topic);
	return (
		<aside className="absolute inset-0 z-10 flex min-h-0 flex-col border-s bg-background lg:static lg:w-[26rem] xl:w-[32rem]">
			<header className="flex items-center gap-2 border-b px-4 py-2">
				<Link to={`/work/${topic}`} className="min-w-0 flex-1 truncate font-medium hover:underline">
					{data?.topic.title ?? ""}
				</Link>
				<Button size="icon-sm" variant="ghost" aria-label={say().chat.close} onClick={onClose}>
					<XIcon />
				</Button>
			</header>
			<div className="min-h-0 flex-1">
				{data && <Chat thread={data.thread} request={request} placeholder={say().chat.writeAbout} />}
			</div>
		</aside>
	);
}
