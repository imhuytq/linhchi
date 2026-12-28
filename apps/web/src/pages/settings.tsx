import { useSearchParams } from "react-router";
import { ModelForm } from "@/components/models-form";
import { Page, Problem } from "@/components/page";
import { ProfileForm } from "@/components/profile-form";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { say } from "@/i18n/say";
import { useModels, useProfile, useSettings } from "@/lib/data";

const TABS = ["profile", "writer", "decider"] as const;

export function SettingsPage() {
	const { data, isError, refetch } = useSettings();
	const profile = useProfile();
	const models = useModels();
	const [params, setParams] = useSearchParams();
	const names = { profile: say().settings.profile, writer: say().models.writer, decider: say().models.decider };
	// Kept while another tab is open, so that nothing typed is lost.
	const kept = { shouldForceMount: true, className: "data-inert:hidden" };
	return (
		<Page title={say().nav.settings} {...(data ? { note: say().settings.model(data.model) } : {})}>
			{(isError || profile.isError || models.isError) && (
				<Problem retry={() => Promise.all([refetch(), profile.refetch(), models.refetch()])} />
			)}
			<Tabs
				className="gap-4"
				selectedKey={TABS.find((t) => t === params.get("tab")) ?? TABS[0]}
				onSelectionChange={(tab) => setParams({ tab: String(tab) }, { replace: true })}
			>
				<div className="overflow-x-auto">
					<TabsList aria-label={say().nav.settings}>
						{TABS.map((tab) => (
							<TabsTrigger key={tab} id={tab} className="px-3">
								{names[tab]}
							</TabsTrigger>
						))}
					</TabsList>
				</div>
				<TabsContent id="profile" {...kept}>
					{profile.data && <ProfileForm profile={profile.data} />}
				</TabsContent>
				{(["writer", "decider"] as const).map((part) => (
					<TabsContent key={part} id={part} {...kept}>
						{models.data && <ModelForm part={part} info={models.data} />}
					</TabsContent>
				))}
			</Tabs>
		</Page>
	);
}
