import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "@/app";
import { Broken } from "@/components/broken";
import { Toaster } from "@/components/ui/sonner";
import { client } from "@/lib/data";
import "./index.css";

const dark = matchMedia("(prefers-color-scheme: dark)");
const follow = () => document.documentElement.classList.toggle("dark", dark.matches);
dark.addEventListener("change", follow);
follow();

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<QueryClientProvider client={client}>
			<BrowserRouter>
				<Broken>
					<App />
				</Broken>
			</BrowserRouter>
			<Toaster position="top-center" />
		</QueryClientProvider>
	</StrictMode>,
);
