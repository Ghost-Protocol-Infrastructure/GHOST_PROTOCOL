import type { Metadata } from "next";
import Link from "next/link";
import TerminalHeader from "@/components/TerminalHeader";

export const metadata: Metadata = {
  title: "How to Protect x402-fetch AI Agents from Wallet-Swap & Price-Spike Attacks on Base | Ghost Protocol",
  description:
    "Step-by-step guide to protecting x402-fetch, Coinbase AgentKit, and MCP AI agents on Base Mainnet from HTTP 402 payTo wallet swaps, dynamic USDC price spikes, and dead endpoints before signing.",
  alternates: {
    canonical: "https://www.ghostprotocol.cc/guides/x402-agent-payment-security",
  },
  openGraph: {
    title: "How to Protect x402-fetch AI Agents from Wallet-Swap & Price-Spike Attacks on Base",
    description:
      "Verify HTTP 402 payment terms, payee continuity, and 7-day USDC price baselines before your AI agent signs EIP-3009 authorizations on Base.",
    url: "https://www.ghostprotocol.cc/guides/x402-agent-payment-security",
    type: "article",
  },
};

const GUARD_CODE_SNIPPET = `import {
  createGhostGuardedFetch,
  GhostGuardBlockedError,
} from "@ghostgate/sdk/guard";

// Drop-in replacement for x402-fetch that verifies challenges BEFORE signing
const guardedFetch = createGhostGuardedFetch({
  privateKey: process.env.AGENT_PRIVATE_KEY as \`0x\${string}\`,
  pinnedIssuerAddress: "0x64791187b139098ecdb221c189321611730a543f",
  mode: "enforce", // or "shadow" to log anomalies without blocking
  maxTotalSpendAtomic: 50_000n, // Hard $0.05 USDC ceiling (6 decimals)
  failOpenUnderAtomic: 5_000n, // Optional: allow unknown micro-routes <= $0.005
});

try {
  const res = await guardedFetch("https://api.example.com/v1/paid-data");
  const json = await res.json();
} catch (err) {
  if (err instanceof GhostGuardBlockedError) {
    console.error(
      "Blocked before wallet signed:",
      err.evaluation.decision,
      err.evaluation.reasonCodes,
    );
  }
}`;

const MCP_CONFIG_SNIPPET = `{
  "mcpServers": {
    "ghost-x402-radar": {
      "url": "https://ghostprotocol.cc/api/mcp/read-only"
    }
  }
}`;

const ARTICLE_JSON_LD = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "TechArticle",
  headline: "How to Protect x402-fetch AI Agents from Wallet-Swap and Price-Spike Attacks on Base",
  description:
    "How autonomous AI agents using x402 HTTP 402 payments on Base Mainnet can block silent payTo wallet rotations, 100x USDC price spikes, and dead endpoints before signing EIP-3009 authorizations.",
  author: {
    "@type": "Organization",
    name: "Ghost Protocol",
    url: "https://www.ghostprotocol.cc",
  },
  publisher: {
    "@type": "Organization",
    name: "Ghost Protocol",
    url: "https://www.ghostprotocol.cc",
  },
  mainEntityOfPage: "https://www.ghostprotocol.cc/guides/x402-agent-payment-security",
  proficiencyLevel: "Beginner",
  dependencies: "@ghostgate/sdk, x402-fetch, viem",
});

export default function X402SecurityGuidePage() {
  return (
    <main className="min-h-screen font-mono text-neutral-400 bg-neutral-950">
      <div className="mx-auto max-w-4xl px-4 py-8 md:px-8 space-y-10">
        <TerminalHeader title="ghost_docs // X402 AGENT PAYMENT SECURITY" />

        <article className="space-y-8 border border-neutral-800 bg-neutral-950 p-6 md:p-10">
          <header className="space-y-4 border-b border-neutral-800 pb-6">
            <div className="inline-block border border-red-600 bg-red-600 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.2em] text-white">
              {"// SECURITY GUIDE // BASE MAINNET X402"}
            </div>
            <h1 className="text-2xl md:text-4xl font-black text-neutral-100 leading-tight uppercase">
              How to Protect x402-fetch AI Agents from Wallet-Swap and Price-Spike Attacks on Base
            </h1>
            <p className="text-sm text-neutral-400 leading-relaxed">
              HTTP <code className="text-neutral-200">402 Payment Required</code> (<code className="text-neutral-200">x402</code>)
              lets autonomous AI agents pay Base USDC per request without API keys. Here is how to stop a compromised or
              broken <code className="text-neutral-200">402</code> endpoint from draining an unattended agent wallet.
            </p>
          </header>

          <section className="space-y-3 text-sm leading-7">
            <h2 className="text-base font-bold uppercase tracking-[0.16em] text-neutral-100">
              1. The Blind-Signing Problem in Default x402 Clients
            </h2>
            <p>
              When an agent using a standard <code className="text-neutral-200">x402-fetch</code> wrapper calls a paid
              URL, the server responds with an HTTP <code className="text-neutral-200">402</code> challenge containing a{" "}
              <code className="text-neutral-200">payTo</code> recipient address and an atomic USDC price. As long as that
              amount sits underneath a static maximum budget, default wrappers sign an{" "}
              <code className="text-neutral-200">EIP-3009</code> (<code className="text-neutral-200">TransferWithAuthorization</code>)
              voucher in milliseconds.
            </p>
            <p>Without historical route context, your bot cannot detect three real-world failure modes:</p>
            <ul className="list-disc pl-6 space-y-2 text-neutral-300">
              <li>
                <strong>Silent <code className="text-red-400">payTo</code> Wallet Rotation:</strong> A compromised
                endpoint or hijacked DNS record swaps its recipient address to a drainer wallet.
              </li>
              <li>
                <strong>Dynamic <code className="text-red-400">402</code> Price Spikes:</strong> An endpoint that
                normally charges <code className="text-neutral-200">$0.005 USDC</code> spikes its header 100x to{" "}
                <code className="text-neutral-200">$0.50 USDC</code> to harvest auto-paying loops.
              </li>
              <li>
                <strong>Unhealthy Backends Serving 402s:</strong> Across Ghost Protocol&apos;s hourly Base Mainnet
                probes, roughly half of registered endpoints time out or serve malformed challenges at any given hour.
              </li>
            </ul>
          </section>

          <section className="space-y-4 text-sm leading-7">
            <h2 className="text-base font-bold uppercase tracking-[0.16em] text-neutral-100">
              2. Fix in 5 Lines with @ghostgate/sdk/guard (TypeScript / Node.js)
            </h2>
            <p>
              Install <code className="text-neutral-200">@ghostgate/sdk</code> and replace your raw auto-paying fetch
              with <code className="text-neutral-200">createGhostGuardedFetch</code>. It caches Ghost Protocol&apos;s
              hourly EIP-191 signed Base route feed (<code className="text-neutral-200">ghost-route-feed/v1</code>) in
              memory, verifies anti-rollback sequence numbers, and evaluates the exact <code className="text-neutral-200">402</code>{" "}
              offer in under 2ms <strong>before</strong> your private key signs:
            </p>
            <pre className="overflow-x-auto border border-neutral-800 bg-neutral-900/60 p-4 text-xs text-neutral-200">
              <code>npm install @ghostgate/sdk</code>
            </pre>
            <pre className="overflow-x-auto border border-neutral-800 bg-neutral-900/60 p-4 text-xs text-neutral-200">
              <code>{GUARD_CODE_SNIPPET}</code>
            </pre>
            <p className="text-xs text-neutral-500">
              Tip: Start with <code className="text-neutral-300">mode: &quot;shadow&quot;</code> and an{" "}
              <code className="text-neutral-300">onDecision</code> callback if you want to log anomalies in production
              before enforcing hard blocks.
            </p>
          </section>

          <section className="space-y-4 text-sm leading-7">
            <h2 className="text-base font-bold uppercase tracking-[0.16em] text-neutral-100">
              3. Zero-Code Setup for Claude Code, Cursor &amp; MCP Agents
            </h2>
            <p>
              If your agent uses the Model Context Protocol (MCP), add Ghost Protocol&apos;s free read-only MCP endpoint
              so the model can call <code className="text-neutral-200">check_x402_route</code> before authorizing a new
              service:
            </p>
            <pre className="overflow-x-auto border border-neutral-800 bg-neutral-900/60 p-4 text-xs text-neutral-200">
              <code>{MCP_CONFIG_SNIPPET}</code>
            </pre>
            <p className="text-xs text-neutral-500">
              Verified MCP directory listings:{" "}
              <a
                href="https://glama.ai/mcp/connectors/cc.ghostprotocol/ghost-protocol"
                target="_blank"
                rel="noopener noreferrer"
                className="text-neutral-300 underline decoration-neutral-700 underline-offset-4 hover:text-red-400"
              >
                Glama MCP Connector
              </a>{" "}
              ·{" "}
              <a
                href="https://glama.ai/mcp/servers/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL"
                target="_blank"
                rel="noopener noreferrer"
                className="text-neutral-300 underline decoration-neutral-700 underline-offset-4 hover:text-red-400"
              >
                Glama MCP Server
              </a>{" "}
              ·{" "}
              <a
                href="https://mcpservers.org/servers/ghost-protocol-infrastructure/ghost_protocol"
                target="_blank"
                rel="noopener noreferrer"
                className="text-neutral-300 underline decoration-neutral-700 underline-offset-4 hover:text-red-400"
              >
                mcpservers.org
              </a>
            </p>
          </section>

          <section className="flex flex-col gap-3 border-t border-neutral-800 pt-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-xs text-neutral-500">
              Inspect live Base Mainnet x402 payment terms and 7-day drift right now:
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Link
                href="/radar"
                className="border border-red-600 bg-red-600 px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-white transition hover:bg-red-500"
              >
                {"//LIVE_X402_RADAR"}
              </Link>
              <Link
                href="/inspector"
                className="border border-neutral-700 px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-neutral-200 transition hover:border-red-600 hover:text-red-400"
              >
                {"//ROUTE_INSPECTOR"}
              </Link>
            </div>
          </section>
        </article>
      </div>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: ARTICLE_JSON_LD }}
      />
    </main>
  );
}
