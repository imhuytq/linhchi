import { useSyncExternalStore } from "react";

const query = matchMedia("(min-width: 48rem)");
/** Whether the list of channels has room beside the page. On a phone it is a page of its own. */
export const useWide = () =>
	useSyncExternalStore(
		(changed) => {
			query.addEventListener("change", changed);
			return () => query.removeEventListener("change", changed);
		},
		() => query.matches,
	);
