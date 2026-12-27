import { resolve } from "node:path";
import { bearerFetch, definePlugin, type Tokens } from "../../plugin.ts";

const GCLOUD_POLICY = resolve(import.meta.dirname, "../../../gcloud-policy.json");

/** Token of the service account attached to the Google Cloud VM this runs on; nothing is stored on disk. */
export function vmToken(account: string, fetchFn: typeof fetch = fetch): Tokens {
	const get = async (path: string) => {
		const response = await fetchFn(
			`http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/${path}`,
			{
				headers: { "metadata-flavor": "Google" },
				signal: AbortSignal.timeout(5000),
			},
		);
		if (!response.ok) throw new Error("Metadata server error");
		return response;
	};
	let held: { token: string; until: number } | undefined;
	return async (rejected) => {
		if (held && held.token !== rejected && held.until > Date.now()) return held.token;
		if ((await (await get("email")).text()).trim() !== account)
			throw new Error("The VM runs as another service account");
		const { access_token, expires_in } = await (await get("token")).json();
		held = { token: access_token, until: Date.now() + (expires_in - 60) * 1000 };
		return access_token;
	};
}

/** The boundary is IAM: the service account can read and nothing else. */
export default definePlugin({
	api: 1,
	id: "gcp",
	title: "Google Cloud",
	about: {
		en: "Reads clusters, logs and metrics. Only on a virtual machine of Google Cloud",
		vi: "Đọc cluster, log và số liệu. Chỉ chạy trên máy ảo của Google Cloud",
	},
	help: {
		en: "Uses the service account attached to the machine. Give it reading roles only.",
		vi: "Dùng service account gắn với máy ảo. Chỉ cấp cho nó các quyền đọc.",
	},
	version: 1,
	fields: [
		{ key: "project", type: "text", label: { en: "Project ID", vi: "Mã project" }, pattern: /[a-z][a-z0-9-]{4,29}/ },
		{
			key: "service_account",
			type: "text",
			label: { en: "Address of the service account", vi: "Địa chỉ service account" },
			pattern: /[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com/,
		},
	],
	unusable: () =>
		process.env.LINHCHI_VM === "1"
			? undefined
			: {
					en: "Works only on a virtual machine of Google Cloud, with LINHCHI_VM=1.",
					vi: "Chỉ dùng được trên máy ảo của Google Cloud, với LINHCHI_VM=1.",
				},
	open(account) {
		const project = String(account.settings.project);
		const tokens = vmToken(String(account.settings.service_account));
		return {
			services: [
				{
					name: account.name("gcp_gke"),
					title: `GKE (${account.title})`,
					connect: {
						url: "https://container.googleapis.com/mcp/read-only",
						fetch: bearerFetch("https://container.googleapis.com/mcp/read-only", tokens),
					},
					read: [
						"list_k8s_api_resources",
						"check_k8s_auth",
						"describe_k8s_resource",
						"list_k8s_events",
						"get_k8s_resource",
						"get_k8s_cluster_info",
						"get_k8s_version",
						"get_k8s_rollout_status",
						"list_clusters",
						"get_cluster",
						"list_operations",
						"get_operation",
						"list_node_pools",
						"get_node_pool",
						"get_k8s_logs",
						"diagnose_k8s_workload",
						"get_k8s_cluster_health",
						"get_k8s_log_summary",
						"list_k8s_cluster_issues",
					],
				},
				{
					name: account.name("gcp_logging"),
					title: `Cloud Logging (${account.title})`,
					connect: {
						url: "https://logging.googleapis.com/mcp",
						fetch: bearerFetch("https://logging.googleapis.com/mcp", tokens),
					},
					read: ["list_log_entries", "list_log_names", "get_bucket", "list_buckets", "get_view", "list_views"],
				},
				{
					name: account.name("gcp_monitoring"),
					title: `Cloud Monitoring (${account.title})`,
					connect: {
						url: "https://monitoring.googleapis.com/mcp",
						fetch: bearerFetch("https://monitoring.googleapis.com/mcp", tokens),
					},
					read: [
						"list_timeseries",
						"query_range",
						"get_alert_policy",
						"list_alert_policies",
						"get_alert",
						"list_alerts",
						"list_metric_descriptors",
						"list_dashboards",
						"get_dashboard",
					],
				},
				{
					name: account.name("gcloud"),
					title: `gcloud (${account.title})`,
					connect: {
						command: "npx",
						// gcloud-mcp.json keeps tokens and local configuration out of reach.
						args: ["-y", "@google-cloud/gcloud-mcp@0.5.3", "-c", GCLOUD_POLICY],
						env: {
							CLOUDSDK_CORE_PROJECT: project,
							CLOUDSDK_CORE_DISABLE_PROMPTS: "1",
							CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK: "1",
						},
					},
					read: ["run_gcloud_command"],
				},
			],
		};
	},
	guide: (accounts) =>
		`Google Cloud (${accounts.map((a) => `project ${a.settings.project}`).join(", ")}): read only. With gcloud run only list, describe, get and read commands; when one is refused, do not look for a way around it. When something should change, propose the exact command for the owner to run and say what it does. Never copy environment variables, connection strings or anything that looks like a secret; when you see one, say that it is exposed.`,
});
