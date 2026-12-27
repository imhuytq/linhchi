import { Page, Problem } from "@/components/page";
import { ProfileForm } from "@/components/profile-form";
import { say } from "@/i18n/say";
import { useProfile, useSettings } from "@/lib/data";

export function SettingsPage() {
	const { data, isError, refetch } = useSettings();
	const profile = useProfile();
	return (
		<Page title={say().nav.settings} {...(data ? { note: say().settings.model(data.model) } : {})}>
			{(isError || profile.isError) && <Problem retry={() => Promise.all([refetch(), profile.refetch()])} />}
			{profile.data && <ProfileForm profile={profile.data} />}
		</Page>
	);
}
