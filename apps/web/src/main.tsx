import { QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "@/app";
import { Broken } from "@/components/broken";
import { Toaster } from "@/components/ui/sonner";
import { client } from "@/lib/data";
import "./index.css";

// Its script is for pages drawn on a server. Marked as data, since the page allows no scripts within it.
const NO_SCRIPT = { type: "application/json" };

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<ThemeProvider attribute="class" disableTransitionOnChange scriptProps={NO_SCRIPT}>
			<QueryClientProvider client={client}>
				<BrowserRouter>
					<Broken>
						<App />
					</Broken>
				</BrowserRouter>
				<Toaster position="top-center" />
			</QueryClientProvider>
		</ThemeProvider>
	</StrictMode>,
);
