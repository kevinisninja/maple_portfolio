import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { SignInButton } from "@/components/sign-in-button";
import { NxSummary } from "@/components/nx-summary";
import { DEFAULT_SERVER } from "@/lib/servers";

export default async function Home() {
  const user = await getSessionUser();
  if (user) redirect("/dashboard");

  return (
    <div className="space-y-12">
      <section className="mx-auto max-w-2xl py-10 text-center">
        <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">Your MapleStory Classic net worth, tracked daily.</h1>
        <p className="mt-4 text-lg text-[var(--muted)]">
          List what you own, see what it&apos;s worth in mesos, and watch your portfolio move like a stock chart.
          Share your profile, and follow Mystery Fashion Crate prices with crate indices.
        </p>
        <div className="mt-8 flex justify-center gap-3">
          <SignInButton />
          <Link href="/indices" className="btn-ghost px-4 py-2">View crate indices</Link>
        </div>
      </section>
      <NxSummary server={DEFAULT_SERVER} />
    </div>
  );
}
