import { createClient } from "@linhchi/api";

/** Where the server is; an installed app that is not served by it sets VITE_API_URL. */
export const API: string = import.meta.env.VITE_API_URL ?? "/api";
export const { get, post } = createClient(API);
export { ApiError, signedOut } from "@linhchi/api";
