import { ModelsForm } from "@/components/models-form";
import { Page, Problem } from "@/components/page";
import { ProfileForm } from "@/components/profile-form";
import { say } from "@/i18n/say";
import { useModels, useProfile, useSettings } from "@/lib/data";

export function SettingsPage() {
	const { data, isError, refetch } = useSettings();
	const profile = useProfile();
	const models = useModels();
	return (
		<Page title={say().nav.settings} {...(data ? { note: say().settings.model(data.model) } : {})}>
			{(isError || profile.isError || models.isError) && (
				<Problem retry={() => Promise.all([refetch(), profile.refetch(), models.refetch()])} />
			)}
			{profile.data && <ProfileForm profile={profile.data} />}
			{models.data && <ModelsForm info={models.data} />}
		</Page>
	);
}
