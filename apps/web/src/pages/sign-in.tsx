import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { say } from "@/i18n/say";
import { ApiError } from "@/lib/api";
import { signIn } from "@/lib/data";

export function SignIn({ by }: { by: "token" | "access" }) {
	const words = say().signIn;
	const [token, setToken] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			await signIn(token);
		} catch (e) {
			const status = e instanceof ApiError ? e.status : 0;
			setError(status === 403 ? words.wrong : status === 429 ? words.tooMany : say().noServer);
			setBusy(false);
		}
	};
	return (
		<main className="flex min-h-dvh items-center justify-center p-6">
			<div className="flex w-full max-w-sm flex-col gap-4">
				<h1 className="text-xl font-medium">{say().title}</h1>
				{by === "access" ? (
					<>
						<p className="text-sm text-muted-foreground">{words.expired}</p>
						<Button onPress={() => location.reload()}>{words.again}</Button>
					</>
				) : (
					<form onSubmit={submit} className="flex flex-col gap-3">
						<label htmlFor="token" className="text-sm text-muted-foreground">
							{words.keyBefore} <code>secrets/api-token</code> {words.keyAfter}
						</label>
						<Input
							id="token"
							type="password"
							autoComplete="current-password"
							value={token}
							aria-invalid={!!error}
							aria-describedby="token-error"
							onChange={(event) => setToken(event.target.value)}
						/>
						<p id="token-error" aria-live="polite" className="text-sm text-destructive">
							{error}
						</p>
						<Button type="submit" isDisabled={busy || !token.trim()}>
							{words.enter}
						</Button>
					</form>
				)}
			</div>
		</main>
	);
}
