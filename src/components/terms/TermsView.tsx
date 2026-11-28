import Link from "next/link";
import { Tag } from "@/components/primitives/Tag";

const LAST_UPDATED = { iso: "2026-11-28", label: "28 November 2026" };

const SITE = "polyswap.lucasl.dev";
const REPO_URL = "https://github.com/PolyswapLabs/polyswap-dapp";
const CONTRACTS_URL = "https://github.com/PolyswapLabs/polyswap-contracts";
const ISSUES_URL = `${REPO_URL}/issues/new`;

interface SectionMeta {
  id: string;
  title: string;
}

const SECTIONS: SectionMeta[] = [
  { id: "about", title: "About these Terms" },
  { id: "interface", title: "What the Interface does, and what it does not do" },
  { id: "beta", title: "Beta status" },
  { id: "eligibility", title: "Eligibility" },
  { id: "how-it-works", title: "How conditional swaps work" },
  { id: "risks", title: "Risks" },
  { id: "fees", title: "Fees" },
  { id: "no-advice", title: "No advice and default settings" },
  { id: "responsibilities", title: "Your responsibilities" },
  { id: "privacy", title: "Privacy and data" },
  { id: "third-parties", title: "Third-party services" },
  { id: "source-code", title: "Source code" },
  { id: "warranties", title: "Disclaimer of warranties" },
  { id: "liability", title: "Limitation of liability" },
  { id: "changes", title: "Changes" },
  { id: "contact", title: "Contact" },
];

const QUICK_LINKS: SectionMeta[] = [
  { id: "summary", title: "Summary" },
  { id: "risks", title: "Risks" },
  { id: "fees", title: "Fees" },
  { id: "privacy", title: "Privacy" },
  { id: "contact", title: "Contact" },
];

const SUMMARY: React.ReactNode[] = [
  <>
    Polyswap is <strong className="font-semibold text-ink">beta software</strong>, provided
    &ldquo;as is&rdquo;. Start with small amounts.
  </>,
  <>
    It is a <strong className="font-semibold text-ink">non-custodial</strong> interface. Your tokens
    stay in your wallet until a swap settles. We never hold your funds or your keys.
  </>,
  <>
    Polyswap is a personal project run by two individuals, Lucas Leclerc and Baptiste Florentin. It
    is not a company.
  </>,
  <>
    A trigger firing does not guarantee that your swap executes, or at what price. With the default
    &ldquo;Auto&rdquo; slippage, there is no minimum amount you receive.
  </>,
  <>
    Polymarket, CoW Protocol, Safe and Polygon are third parties. We do not control them and are not
    affiliated with them.
  </>,
  <>
    There is no Polyswap fee today. You pay network gas, and CoW Protocol fees apply when a swap
    settles.
  </>,
  <>Nothing on Polyswap is financial, investment, legal or tax advice.</>,
];

export function TermsView() {
  return (
    <div className="py-10 lg:py-16">
      <header className="border-b border-ink pb-10">
        <div className="flex flex-wrap items-center gap-3">
          <Tag>Beta</Tag>
          <p className="text-sm text-ink-3">
            Last updated{" "}
            <time dateTime={LAST_UPDATED.iso} className="num text-ink-2">
              {LAST_UPDATED.label}
            </time>
          </p>
        </div>
        <h1 className="display mt-6 text-5xl sm:text-6xl lg:text-[80px]">
          Terms of <span className="display-italic">use.</span>
        </h1>
        <p className="mt-6 max-w-2xl font-serif text-lg leading-snug text-ink-2 sm:text-xl">
          The rules for using Polyswap, written to be read. The summary below is the short version;
          the numbered sections are the agreement.
        </p>

        <nav aria-label="Jump to" className="mt-8 flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {QUICK_LINKS.map((l) => (
            <a
              key={l.id}
              href={`#${l.id}`}
              className="underline underline-offset-4 hover:text-ink-2"
            >
              {l.title}
            </a>
          ))}
        </nav>
      </header>

      <div className="grid gap-10 pt-10 lg:grid-cols-12 lg:gap-12 lg:pt-14">
        <aside className="hidden lg:col-span-3 lg:block">
          <nav aria-label="Contents" className="sticky top-8">
            <p className="mb-4 text-sm font-semibold">Contents</p>
            <ol className="space-y-2 text-sm">
              {SECTIONS.map((s, i) => (
                <li key={s.id}>
                  <a href={`#${s.id}`} className="group flex gap-3 text-ink-2 hover:text-ink">
                    <span className="num w-6 shrink-0 text-xs leading-5 text-ink-4">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <span className="group-hover:underline">{s.title}</span>
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        </aside>

        <div className="min-w-0 lg:col-span-9">
          <section
            id="summary"
            aria-labelledby="summary-title"
            className="border border-ink bg-paper-2 p-6 sm:p-8"
            style={{ scrollMarginTop: "2rem" }}
          >
            <h2 id="summary-title" className="font-serif text-2xl sm:text-3xl">
              Summary <span className="display-italic text-ink-3">(TL;DR)</span>
            </h2>
            <ul className="mt-5 space-y-3 text-[15px] leading-relaxed text-ink-2">
              {SUMMARY.map((item, i) => (
                // Static, never reordered list.
                // eslint-disable-next-line react/no-array-index-key
                <li key={i} className="flex gap-3">
                  <span aria-hidden className="mt-[0.6em] size-1.5 shrink-0 bg-accent" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </section>

          <div className="mt-12 space-y-12">
            <Section n={1}>
              <P>
                These Terms govern your use of the Polyswap website at {SITE}, its web app and its
                public API (together, the &ldquo;Interface&rdquo;).
              </P>
              <P>
                Polyswap is an independent project built and operated by two individuals, Lucas
                Leclerc and Baptiste Florentin (&ldquo;we&rdquo;, &ldquo;us&rdquo;,
                &ldquo;our&rdquo;). Polyswap is not a company, partnership or other legal entity.
                These Terms form an agreement between you and the two of us, acting in our personal
                capacity.
              </P>
              <P>
                By using the Interface, you agree to these Terms. If you do not agree, do not use
                it.
              </P>
            </Section>

            <Section n={2}>
              <P>
                The Interface lets you create, view and cancel conditional swap orders on Polygon.
                Each order links a token swap to an outcome of a Polymarket market and a probability
                threshold that you choose.
              </P>
              <List>
                <li>
                  <Term>With a Safe.</Term> When you create an order, your Safe signs a transaction
                  that creates a conditional order on CoW Protocol&rsquo;s ComposableCoW contract.
                  If needed, the same transaction approves the sell token and installs CoW
                  Protocol&rsquo;s ExtensibleFallbackHandler on your Safe.
                </li>
                <li>
                  <Term>With a regular wallet.</Term> The order is created by your CoW Shed, a
                  personal proxy contract that only your wallet controls. Your first order deploys
                  it. Your wallet approves CoW Protocol&rsquo;s ComposableCowPoller to spend the
                  sell token, and your sell tokens stay in your wallet. When the swap settles, the
                  poller moves exactly the sell amount into your CoW Shed, and the bought tokens go
                  straight to your wallet.
                </li>
                <li>
                  To detect your threshold, we place a small buy limit order on Polymarket at your
                  threshold price, from our own wallet and at our own cost (the &ldquo;trigger
                  order&rdquo;). Orders with the same market, outcome, price and expiry share one
                  trigger order.
                </li>
                <li>
                  When the trigger order fills, the Polyswap handler contract treats your condition
                  as met. CoW Protocol&rsquo;s watch tower can then post your order, and independent
                  solvers can settle it in a batch auction. We then sell the shares that the trigger
                  order bought.
                </li>
                <li>
                  You do not need a Polymarket account, and you never hold Polymarket shares through
                  Polyswap.
                </li>
              </List>
              <P>
                We do not execute swaps, hold or manage your assets, or create accounts. Safe
                accounts are supported through the Safe App or WalletConnect. Where the Interface
                offers it, regular wallets (browser wallets or WalletConnect) are supported too.
                Other smart accounts are not.
              </P>
            </Section>

            <Section n={3}>
              <P>
                Polyswap is in beta. Features, markets, tokens, networks and settings can change
                without notice.
              </P>
              <List>
                <li>
                  We can pause order creation, or the whole Interface, at any time, for example for
                  maintenance, after a bug, or for legal reasons. We can also stop running Polyswap
                  altogether.
                </li>
                <li>
                  Orders already created stay on-chain. You can always cancel one by calling{" "}
                  <Code>ComposableCoW.remove()</Code> from your Safe, or through your CoW Shed for a
                  regular wallet, even if the Interface is down.
                </li>
                <li>
                  Trigger orders depend on our backend and our Polymarket wallet. If we pause or
                  stop them, pending orders may never trigger and will expire. Your funds do not
                  move in that case.
                </li>
              </List>
            </Section>

            <Section n={4}>
              <P>To use the Interface, you must:</P>
              <List>
                <li>
                  be at least 18 years old, or the age of majority where you live if that is higher;
                </li>
                <li>
                  not be a resident, citizen or national of a country or region subject to
                  comprehensive sanctions, and not be listed on, or owned or controlled by someone
                  listed on, a sanctions list;
                </li>
                <li>
                  be allowed by the laws that apply to you to use token swaps and prediction market
                  data. Checking this is your responsibility.
                </li>
              </List>
            </Section>

            <Section n={5}>
              <List>
                <li>
                  <Term>Threshold.</Term> The probability you choose for an outcome (YES or NO). The
                  trigger order is a buy limit order at that price, so it fills only when the
                  market&rsquo;s price falls to your threshold. The threshold must be below the
                  current price.
                </li>
                <li>
                  <Term>Trigger.</Term> Your swap becomes executable the first time the trigger
                  order fills. This means at least one trade happened at your price on Polymarket.
                  That trade can be brief, small, and followed by an immediate recovery.
                </li>
                <li>
                  <Term>Expiry.</Term> You choose 7 days, 30 days, or until the market resolves,
                  with a maximum of 365 days. If the trigger does not fire before expiry, the order
                  expires and nothing moves.
                </li>
                <li>
                  <Term>Minimum received.</Term> With the default &ldquo;Auto&rdquo; slippage, the
                  order has no minimum receive amount: solvers settle at the best price available at
                  that moment, which can be far below the estimate shown when you created it. Set a
                  custom slippage to enforce a floor.
                </li>
                <li>
                  <Term>No edits.</Term> You cannot edit an order after it is created. Cancel it and
                  create a new one.
                </li>
              </List>
            </Section>

            <Section n={6}>
              <P>Using Polyswap involves risks, including the following:</P>
              <ol className="space-y-4 text-[15px] leading-relaxed text-ink-2">
                {RISKS.map((r, i) => (
                  <li key={r.title} className="flex gap-4">
                    <span className="num w-6 shrink-0 pt-px text-xs leading-6 text-ink-4">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <span>
                      <Term>{r.title}.</Term> {r.body}
                    </span>
                  </li>
                ))}
              </ol>
            </Section>

            <Section n={7}>
              <List>
                <li>
                  There is no Polyswap fee today. If we introduce a fee on executed swaps, it will
                  be shown before you sign. Cancelled and expired swaps will stay free.
                </li>
                <li>
                  You pay the Polygon network gas for creating and cancelling orders, from your
                  wallet. With a regular wallet, the first order also pays to deploy your CoW Shed.
                </li>
                <li>CoW Protocol fees apply when a swap settles. CoW DAO sets them, not us.</li>
                <li>
                  We pay for trigger orders. Selling the shares they buy can give us a small gain or
                  loss; it does not change your swap.
                </li>
                <li>
                  We receive no payments from solvers, token issuers, Polymarket or CoW Protocol.
                </li>
              </List>
            </Section>

            <Section n={8}>
              <P>
                Nothing on the Interface is financial, investment, legal or tax advice, and we owe
                you no fiduciary duty. Market odds come from Polymarket; they are not our
                predictions. &ldquo;Recommended&rdquo; markets are chosen automatically from market
                activity, not endorsed by us.
              </P>
              <P>The form starts with these defaults. Check them before you sign:</P>
              <List>
                <li>
                  Slippage: Auto, meaning no minimum receive amount (you can set a percentage).
                </li>
                <li>
                  Expiry: until the market resolves (you can choose 7 or 30 days; 365 days maximum).
                </li>
                <li>Threshold: 70% on YES (you can change the outcome and the threshold).</li>
              </List>
            </Section>

            <Section n={9}>
              <List>
                <li>
                  Keep your keys, seed phrases and Safe signers secure. Nobody can recover them for
                  you, and we will never ask for them. Your CoW Shed is controlled by your wallet,
                  so losing the wallet also means losing access to it.
                </li>
                <li>
                  Review every transaction before you sign it: the token approval, the fallback
                  handler on a Safe, the CoW Shed setup on a regular wallet, and the order
                  parameters.
                </li>
                <li>Use the Interface only for lawful purposes.</li>
                <li>
                  Do not attack, overload, or interfere with the Interface, its API, or the people
                  who use it.
                </li>
              </List>
            </Section>

            <Section n={10}>
              <List>
                <li>
                  <Term>On-chain data.</Term> Transactions on Polygon are public and permanent. We
                  cannot change or delete them.
                </li>
                <li>
                  <Term>Order data.</Term> To run the service, we store your wallet address (and
                  your CoW Shed address for a regular wallet), your order parameters, their status,
                  the related transaction hashes and the linked trigger order in our database.
                </li>
                <li>
                  <Term>Analytics.</Term> In production, we use PostHog for product analytics. It
                  records pages viewed and product events, such as wallet connections and order
                  creation or cancellation, and uses your connected wallet address as an identifier.
                </li>
                <li>
                  <Term>Error monitoring.</Term> We use Sentry to record errors and performance
                  data. It also records session replays for a sample of visits and for sessions
                  where an error occurs. Text and form inputs are masked by default. Sentry may
                  receive your IP address.
                </li>
                <li>
                  <Term>Browser storage.</Term> Your browser keeps your wallet connection, whether
                  you dismissed the beta notice, and analytics identifiers in local storage.
                </li>
                <li>
                  <Term>Your rights.</Term> We do not sell your data. Depending on where you live
                  (for example under the GDPR), you can ask us to access, correct or delete the
                  off-chain data linked to your address. Contact us as described in section 16.
                </li>
              </List>
            </Section>

            <Section n={11}>
              <P>
                The Interface relies on services we do not control, each with its own terms:
                Polymarket (market data and trigger orders), CoW Protocol and CoW DAO (conditional
                orders, watch tower, solvers and settlement), CoW Shed and the ComposableCowPoller
                (orders from regular wallets), Safe (smart accounts), Polygon (the network),
                WalletConnect, RPC providers, CoW Protocol token lists, PostHog, Sentry and our
                database host.
              </P>
              <P>
                Polyswap is not affiliated with, endorsed by, or sponsored by Polymarket, CoW DAO,
                Safe or Polygon. Market information is shown as Polymarket provides it.
              </P>
            </Section>

            <Section n={12}>
              <P>
                The source code is public on GitHub:{" "}
                <ExternalLink href={REPO_URL}>polyswap-dapp</ExternalLink> (app, API and listener)
                and <ExternalLink href={CONTRACTS_URL}>polyswap-contracts</ExternalLink> (Solidity).
                Public code does not mean the code is free of bugs or has been audited.
              </P>
            </Section>

            <Section n={13}>
              <P>
                The Interface is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;, free
                of charge, by two individuals. To the extent the law allows, we disclaim all
                warranties, express or implied, including merchantability, fitness for a particular
                purpose, non-infringement, and that the Interface will be available, secure or
                error-free.
              </P>
            </Section>

            <Section n={14}>
              <P>
                To the fullest extent the law allows, neither of us, individually or together, is
                liable for any loss or damage arising from your use of the Interface. This includes
                losses from market movements, trigger behaviour, slippage, failures of smart
                contracts, oracles or Polymarket, third-party services, network conditions, or the
                Interface being unavailable, and any indirect or consequential loss or lost profits.
              </P>
              <P>
                Nothing in these Terms limits liability that cannot be limited by law, such as
                liability for gross negligence or wilful misconduct, or your rights under mandatory
                consumer protection law.
              </P>
            </Section>

            <Section n={15}>
              <P>
                We may update these Terms. The &ldquo;Last updated&rdquo; date at the top shows the
                current version. If you keep using the Interface after a change, you accept the new
                Terms.
              </P>
            </Section>

            <Section n={16}>
              <P>
                For questions, bug reports or data requests, open an issue on{" "}
                <ExternalLink href={ISSUES_URL}>GitHub</ExternalLink>, or reach us through the links
                on the <InternalLink href="/creators">creators page</InternalLink>.
              </P>
            </Section>
          </div>
        </div>
      </div>
    </div>
  );
}

const RISKS: { title: string; body: string }[] = [
  {
    title: "Execution risk",
    body: "A trigger firing does not guarantee that a solver settles your swap. Low liquidity, a large size or an unusual token can delay or prevent settlement.",
  },
  {
    title: "Price and slippage risk",
    body: "The price at settlement can differ a lot from the estimate shown when you created the order. With Auto slippage, there is no minimum receive amount.",
  },
  {
    title: "Trigger risk",
    body: "Polymarket prices can be thin, volatile or moved on purpose. One trade at your threshold can fire your swap even if the market recovers right after. A trade can also reach your price without filling the trigger order, if other orders at that price are ahead of it.",
  },
  {
    title: "Prediction market risk",
    body: "Polymarket can pause, change or remove markets, change its rules, or resolve markets in ways you disagree with. If a market resolves before the trigger fires, your order expires.",
  },
  {
    title: "Operator risk",
    body: "Trigger orders are placed and kept by our backend and our wallet. If they fail, or our access to Polymarket fails, a trigger order may not be placed, may be cancelled, or may fill late.",
  },
  {
    title: "Smart contract risk",
    body: "The Polyswap handler, ComposableCoW, CoW Protocol's settlement contracts, CoW Shed, the ComposableCowPoller, Safe and token contracts can contain bugs or be exploited.",
  },
  {
    title: "Approval risk",
    body: "Creating an order can grant an unlimited allowance on your sell token: to CoW Protocol's Vault Relayer from a Safe, or to the ComposableCowPoller from a regular wallet (your CoW Shed also grants one to the Vault Relayer). The allowance stays after you cancel or an order expires. Revoke it yourself if you no longer want it.",
  },
  {
    title: "Regular wallet funding risk",
    body: "With a regular wallet, the sell amount is only taken from your wallet when the swap settles. If your balance or your allowance to the ComposableCowPoller drops below the sell amount, the swap cannot settle. If tokens were moved into your CoW Shed for a swap that did not settle, they stay there until you cancel the order or withdraw them.",
  },
  {
    title: "Safe configuration risk",
    body: "The ExtensibleFallbackHandler installed on your Safe stays installed after you cancel. Check that it is compatible with any other modules or tools you use.",
  },
  {
    title: "Cancellation timing risk",
    body: "A cancellation takes effect only once your transaction executes on-chain. If your Safe needs several signers, it takes effect only once enough of them sign. An order can settle before that.",
  },
  {
    title: "Infrastructure risk",
    body: "Outages or congestion on Polygon, RPC providers, the CoW watch tower or Polymarket's API can delay or prevent a trigger or a settlement.",
  },
  {
    title: "Governance and upgrade risk",
    body: "CoW DAO, Polymarket and Safe can change their contracts, fees or rules at any time, which can affect existing orders.",
  },
  {
    title: "Token risk",
    body: "Tokens can lose value, lose their peg, be paused or frozen, or charge transfer fees.",
  },
  {
    title: "Phishing risk",
    body: `Only use ${SITE}. We will never ask for your seed phrase or private keys.`,
  },
  {
    title: "Regulatory and tax risk",
    body: "Laws on crypto assets and prediction markets vary by country and can change. You are responsible for your taxes and for complying with the laws that apply to you.",
  },
];

function Section({ n, children }: { n: number; children: React.ReactNode }) {
  const meta = SECTIONS[n - 1];
  if (!meta) throw new Error(`Unknown terms section ${n}`);
  const { id, title } = meta;
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="border-t border-ink pt-6"
      style={{ scrollMarginTop: "2rem" }}
    >
      <h2
        id={`${id}-title`}
        className="flex items-baseline gap-4 font-serif text-2xl sm:text-[28px]"
      >
        <span className="num text-sm text-ink-4">{String(n).padStart(2, "0")}</span>
        <span>{title}</span>
      </h2>
      <div className="mt-5 max-w-[720px] space-y-4">{children}</div>
    </section>
  );
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="text-[15px] leading-relaxed text-ink-2">{children}</p>;
}

function List({ children }: { children: React.ReactNode }) {
  return (
    <ul className="space-y-3 text-[15px] leading-relaxed text-ink-2 [&>li]:relative [&>li]:pl-5 [&>li]:before:absolute [&>li]:before:top-[0.7em] [&>li]:before:left-0 [&>li]:before:h-px [&>li]:before:w-2.5 [&>li]:before:bg-ink">
      {children}
    </ul>
  );
}

function Term({ children }: { children: React.ReactNode }) {
  return <strong className="font-semibold text-ink">{children}</strong>;
}

function Code({ children }: { children: React.ReactNode }) {
  return <code className="num bg-paper-2 px-1 py-0.5 text-[13px] text-ink">{children}</code>;
}

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-ink underline underline-offset-4 hover:text-ink-2"
    >
      {children}
    </a>
  );
}

function InternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="text-ink underline underline-offset-4 hover:text-ink-2">
      {children}
    </Link>
  );
}
