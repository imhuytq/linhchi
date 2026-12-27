import { resolve } from "node:path";
import { say } from "../i18n/say.ts";
import { type GoogleGroup, me } from "../profile.ts";

/** MCP services and the tools the model may see. Anything a service offers beyond these lists is never exposed. */
export interface Service {
	name: string;
	/** Shown on approval cards. */
	title: string;
	connect:
		| { url: string /** Name of the sign-in; services of one Google account share it. */; account: string }
		| { url: string /** File in secrets/ that holds the key. */; key: string }
		| { url: string /** Uses the service account of the Google Cloud VM. */; vm: true }
		| { command: string; args: string[]; env: Record<string, string>; vm: true };
	/** Only looks. */
	read: readonly string[];
	/** Changes something without asking, by the owner's choice. */
	direct?: readonly string[];
	/** Each call needs the owner's approval. */
	write?: readonly string[];
	/** Only when the owner asks for it in person. */
	ownerOnly?: readonly string[];
}

const GCLOUD_POLICY = resolve(import.meta.dirname, "../../gcloud-policy.json");

/** Read-only by scope as well: Google refuses writes even if a write tool were exposed. */
const GOOGLE_SCOPES: Record<GoogleGroup, string[]> = {
	gmail: ["gmail.readonly"],
	calendar: ["calendar.readonly"],
	files: ["drive.readonly", "documents.readonly", "spreadsheets.readonly"],
};

const GOOGLE_PRODUCTS: { product: string; title: string; group: GoogleGroup; read: string[] }[] = [
	{
		product: "gmail",
		title: "Gmail",
		group: "gmail",
		read: ["search_threads", "get_thread", "get_message", "list_labels"],
	},
	{
		product: "calendar",
		title: "", // in the owner's language
		group: "calendar",
		read: ["list_calendars", "list_events", "search_events", "get_event", "suggest_time"],
	},
	{
		product: "drive",
		title: "Drive",
		group: "files",
		read: ["search_files", "list_recent_files", "get_file_metadata", "read_file_content"],
	},
	{ product: "docs", title: "Docs", group: "files", read: ["read_doc"] },
	{ product: "sheets", title: "Sheets", group: "files", read: ["get_spreadsheet", "get_values"] },
];

const google = (): Service[] =>
	me().google.flatMap(({ name, email, groups }) =>
		GOOGLE_PRODUCTS.filter((p) => groups.includes(p.group)).map(({ product, title, read }) => ({
			name: `${product}_${name}`,
			get title() {
				return `${title || say().services.calendar} (${email})`;
			},
			connect: { url: `https://${product}mcp.googleapis.com/mcp/v1self`, account: `google-${name}` },
			read,
		})),
	);

const slack = (key: string): Service => ({
	name: "slack",
	title: "Slack",
	connect: { url: "https://mcp.slack.com/mcp", key },
	read: [
		"slack_search_public",
		"slack_search_public_and_private",
		"slack_search_channels",
		"slack_search_users",
		"slack_read_channel",
		"slack_read_thread",
		"slack_list_channel_members",
		"slack_list_user_channels",
	],
	// No scheduled messages or drafts.
	write: ["slack_send_message"],
});

const ledger = (url: string): Service => ({
	name: "ezbookkeeping",
	get title() {
		return say().services.ledger;
	},
	connect: { url, key: "ezbookkeeping-mcp-token" },
	read: [
		"query_all_accounts",
		"query_all_accounts_balance",
		"query_all_transaction_categories",
		"query_all_transaction_tags",
		"query_latest_exchange_rates",
		"query_transactions",
	],
	direct: ["add_transaction", "delete_transaction"],
	ownerOnly: ["delete_transaction"],
});

const COMMON: readonly Service[] = [
	{
		name: "notion",
		title: "Notion",
		connect: { url: "https://mcp.notion.com/mcp", account: "notion" },
		read: [
			"notion-search",
			"notion-fetch",
			"notion-get-comments",
			"notion-get-users",
			"notion-get-teams",
			"notion-get-self",
			"notion-query-data-sources",
			"notion-query-meeting-notes",
			"notion-list-pages",
			"notion-list-page-backlinks",
			"notion-get-file-content",
			"notion-get-suggested-edit",
		],
		// No delete, move, restore, database or file changes.
		write: ["notion-create-pages", "notion-update-page", "notion-create-comment"],
	},
	{
		name: "linear",
		title: "Linear",
		connect: { url: "https://mcp.linear.app/mcp", key: "linear-api-key" },
		read: [
			"SearchEntities",
			"RetrieveEntities",
			"DescribeEntityTypes",
			"ListIssues",
			"QueryIssueActivity",
			"ListIssueLabels",
			"ListProjects",
			"ListProjectUpdates",
			"QueryProjectActivity",
			"ListTeams",
			"ListTeamMembers",
			"ListUsers",
			"GetCurrentUser",
			"ListCycles",
			"ListDocuments",
			"ListInitiativesInView",
			"ListInitiativeUpdates",
			"QueryInitiativeActivity",
			"ListInboxNotifications",
		],
		// Issues and comments only: no delete, bulk change, sharing, projects, documents or automations.
		write: ["CreateIssue", "UpdateIssue", "PostComment", "EditComment"],
	},
	{
		name: "github",
		title: "GitHub",
		connect: { url: "https://api.githubcopilot.com/mcp/", account: "github" },
		read: [
			"get_me",
			"search_repositories",
			"search_code",
			"search_issues",
			"search_pull_requests",
			"search_commits",
			"search_users",
			"get_file_contents",
			"get_commit",
			"list_commits",
			"list_branches",
			"list_tags",
			"get_tag",
			"list_releases",
			"get_latest_release",
			"get_release_by_tag",
			"issue_read",
			"list_issues",
			"list_issue_types",
			"list_issue_fields",
			"get_label",
			"pull_request_read",
			"list_pull_requests",
		],
		// No merge, push, branch, file, fork or repository changes.
		write: [
			"add_issue_comment",
			"update_issue_comment",
			"issue_write",
			"sub_issue_write",
			"create_pull_request",
			"update_pull_request",
			"pull_request_review_write",
			"add_comment_to_pending_review",
			"add_reply_to_pull_request_comment",
		],
	},
];

/** On the VM only. The boundary is IAM: the service account can read and nothing else. */
const cloud = (project: string): Service[] => [
	{
		name: "gcp_gke",
		title: "GKE",
		connect: { url: "https://container.googleapis.com/mcp/read-only", vm: true },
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
		name: "gcp_logging",
		title: "Cloud Logging",
		connect: { url: "https://logging.googleapis.com/mcp", vm: true },
		read: ["list_log_entries", "list_log_names", "get_bucket", "list_buckets", "get_view", "list_views"],
	},
	{
		name: "gcp_monitoring",
		title: "Cloud Monitoring",
		connect: { url: "https://monitoring.googleapis.com/mcp", vm: true },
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
		name: "gcloud",
		title: "gcloud",
		connect: {
			command: "npx",
			// gcloud-mcp.json keeps tokens and local configuration out of reach.
			args: ["-y", "@google-cloud/gcloud-mcp@0.5.3", "-c", GCLOUD_POLICY],
			env: {
				CLOUDSDK_CORE_PROJECT: project,
				CLOUDSDK_CORE_DISABLE_PROMPTS: "1",
				CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK: "1",
			},
			vm: true,
		},
		read: ["run_gcloud_command"],
	},
];

/** Everything that can be connected, by the profile. */
export function allServices(): Service[] {
	const { slackKey, ledger: books, cloud: project } = me();
	return [
		...google(),
		slack(slackKey),
		...COMMON,
		...(books ? [ledger(books.url)] : []),
		...(project ? cloud(project.project) : []),
	];
}

export function googleScope(account: string): { email: string; scope: string } | undefined {
	const entry = me().google.find((g) => account === `google-${g.name}`);
	if (!entry) return undefined;
	const scope = entry.groups
		.flatMap((g) => GOOGLE_SCOPES[g].map((s) => `https://www.googleapis.com/auth/${s}`))
		.join(" ");
	return { email: entry.email, scope };
}
