import { useTheme } from "next-themes";
import { Pick, Rows } from "@/components/form";
import { Card, CardContent } from "@/components/ui/card";
import { say } from "@/i18n/say";

const THEMES = ["system", "light", "dark"] as const;
type Theme = (typeof THEMES)[number];

/** Light or dark. Belongs to this browser, not to the profile, so there is nothing to save. */
export function ThemeForm() {
	const words = say().settings;
	const { theme = "system", setTheme } = useTheme();
	return (
		<Card>
			<CardContent>
				<Rows>
					<Pick
						label={words.theme}
						hint={words.themeHint}
						value={theme as Theme}
						all={THEMES.map((t) => ({ value: t, label: words.themes[t] }))}
						onChange={setTheme}
					/>
				</Rows>
			</CardContent>
		</Card>
	);
}
