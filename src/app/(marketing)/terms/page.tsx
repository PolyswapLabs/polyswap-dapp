import { TermsView } from "@/components/terms/TermsView";
import { publicPageMetadata } from "@/server/seo";

export const metadata = publicPageMetadata({
  title: "Terms of use | Polyswap",
  description:
    "The terms for using Polyswap, a beta, non-custodial interface for conditional token swaps on Polygon triggered by Polymarket odds. Covers risks, fees and privacy.",
  path: "/terms",
});

export default function TermsPage() {
  return (
    <main className="page-container w-full flex-1">
      <TermsView />
    </main>
  );
}
