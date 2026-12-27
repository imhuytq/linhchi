import { texts } from "../../plugin.ts";

export const words = texts({
	en: {
		merged: "merged",
		closed: "closed",
		approvedBy: (people: string) => `approved by ${people}`,
		notApproved: "not approved yet",
		brief: (number: string, title: string, author: string, files: number, plus: number, minus: number, state: string) =>
			`PR #${number} “${title}” by ${author}: ${files} ${files === 1 ? "file" : "files"}, +${plus} −${minus}, ${state}`,
		ended: (number: string, merged: boolean) => `PR #${number} was ${merged ? "merged" : "closed"}`,
		reviewed: (number: string) => `you reviewed PR #${number}`,
	},
	vi: ({ owner }) => ({
		merged: "đã merge",
		closed: "đã đóng",
		approvedBy: (people) => `${people} đã approve`,
		notApproved: "chưa ai approve",
		brief: (number, title, author, files, plus, minus, state) =>
			`PR #${number} “${title}” của ${author}: ${files} file, +${plus} −${minus}, ${state}`,
		ended: (number, merged) => `PR #${number} đã ${merged ? "merge" : "đóng"}`,
		reviewed: (number) => `${owner} đã review PR #${number}`,
	}),
});
