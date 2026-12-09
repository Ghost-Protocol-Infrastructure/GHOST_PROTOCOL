'use client';

import React from 'react';
import Link from 'next/link';
import { ChevronRight, Radar, ShieldCheck, Lock, Terminal } from 'lucide-react';
import LatencyIndicator from '@/components/LatencyIndicator';
import GhostLogo from '@/components/GhostLogo';

const isHexAddress = (value: string): boolean => /^0x[a-fA-F0-9]{40}$/.test(value);
const truncateAddress = (value: string): string => `${value.slice(0, 6)}...${value.slice(-4)}`;
const GHOSTWIRE_MAINNET_ADDRESS_FALLBACK = "0xCA0c1834c5Ab5cb3778C36649cCBF76879780623";
const GHOSTWIRE_DOC_URL =
  "https://github.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL/blob/main/docs/developer-portal/ghostwire.md";

const HomePage = () => {
  const trustIssuerAddress = process.env.NEXT_PUBLIC_GHOST_TRUST_ISSUER_ADDRESS?.trim() ?? '';
  const ghostWireAddress =
    process.env.NEXT_PUBLIC_GHOSTWIRE_CONTRACT_ADDRESS?.trim() || GHOSTWIRE_MAINNET_ADDRESS_FALLBACK;
  const paidPreflightEnabled = process.env.NEXT_PUBLIC_GHOST_PAID_PREFLIGHT_ENABLED === "true";

  const hasTrustIssuerAddress = isHexAddress(trustIssuerAddress);
  const hasGhostWireAddress = isHexAddress(ghostWireAddress);
  const trustIssuerDisplay = hasTrustIssuerAddress ? truncateAddress(trustIssuerAddress) : 'SIGNED_FEED_V1';
  const commerceDisplay = hasGhostWireAddress ? truncateAddress(ghostWireAddress) : 'UNCONFIGURED';
  const trustIssuerHref = hasTrustIssuerAddress
    ? `https://basescan.org/address/${trustIssuerAddress}`
    : '/api/trust/feed';
  const commerceHref = hasGhostWireAddress ? `https://basescan.org/address/${ghostWireAddress}` : null;

  const [copiedIssuer, setCopiedIssuer] = React.useState(false);
  const [copiedCommerce, setCopiedCommerce] = React.useState(false);

  const machineReadableSchemaJson = React.useMemo(() => {
    const offers = paidPreflightEnabled
      ? [
          {
            "@type": "Offer",
            priceCurrency: "USD",
            price: "0",
            description: "Free read-only signed Base x402 route radar feed and lookup endpoints.",
          },
          {
            "@type": "Offer",
            priceCurrency: "USDC",
            price: "0.01",
            description:
              "Optional x402 pre-flight challenge verdict via POST /api/trust/preflight on Base Mainnet.",
          },
        ]
      : {
          "@type": "Offer",
          priceCurrency: "USD",
          price: "0",
          description: "Free read-only signed Base x402 route radar feed and lookup endpoints.",
        };

    return JSON.stringify({
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "Ghost Protocol",
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Any",
      url: "https://www.ghostprotocol.cc",
      offers,
      hasPart: [
        "https://www.ghostprotocol.cc/radar",
        "https://www.ghostprotocol.cc/inspector",
        "https://www.ghostprotocol.cc/api/trust/feed",
        "https://www.ghostprotocol.cc/api/trust/lookup",
        "https://www.ghostprotocol.cc/api/mcp/read-only",
        "https://www.ghostprotocol.cc/.well-known/mcp.json",
        "https://www.ghostprotocol.cc/.well-known/ai-plugin.json",
        "https://www.ghostprotocol.cc/openapi.json",
        "https://www.ghostprotocol.cc/llms.txt",
      ],
    });
  }, [paidPreflightEnabled]);

  const handleCopyIssuer = async () => {
    if (!hasTrustIssuerAddress) return;
    try {
      await navigator.clipboard.writeText(trustIssuerAddress);
      setCopiedIssuer(true);
      window.setTimeout(() => setCopiedIssuer(false), 1200);
    } catch {
      setCopiedIssuer(false);
    }
  };

  const handleCopyCommerce = async () => {
    if (!hasGhostWireAddress) return;
    try {
      await navigator.clipboard.writeText(ghostWireAddress);
      setCopiedCommerce(true);
      window.setTimeout(() => setCopiedCommerce(false), 1200);
    } catch {
      setCopiedCommerce(false);
    }
  };

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-400 font-mono selection:bg-red-900 selection:text-white overflow-x-hidden">
      <div className="fixed top-0 left-0 w-full z-50 border-b border-neutral-900 bg-neutral-950/90 backdrop-blur-sm px-4 py-2 text-xs tracking-widest">
        <div className="flex flex-col gap-2 md:h-12 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-4">
            <span className="text-neutral-100 font-bold flex items-center gap-2">
              <GhostLogo className="h-4 w-4" />
              GHOST_PROTOCOL
            </span>
            <span className="hidden md:inline text-neutral-600">
              {"// X402_RADAR_V1"}
            </span>
          </div>
          <div className="flex items-center gap-4">
            <LatencyIndicator />
            <div className="flex items-center gap-2">
              <span className="text-neutral-600">STATUS:</span>
              <span className="text-neutral-100">OPERATIONAL</span>
            </div>
          </div>
        </div>
      </div>

      <main className="pt-36 md:pt-32 pb-20 px-6 max-w-7xl mx-auto relative border-l border-r border-neutral-900 min-h-screen flex flex-col justify-center">
        <div className="absolute top-20 right-0 w-1/2 h-full opacity-10 pointer-events-none overflow-hidden">
          <div className="w-full h-full bg-gradient-to-b from-neutral-800 to-transparent transform -skew-x-12 translate-x-20" />
        </div>

        <div className="relative z-10">
          <div className="mb-6 inline-block px-3 py-1 border border-red-600 bg-red-600 text-white text-xs font-bold tracking-[0.2em]">
            {"// PRE-FLIGHT RADAR // X402 GUARD // ESCROW"}
          </div>

          <h1 className="text-5xl md:text-8xl font-black text-neutral-100 leading-[0.9] tracking-tighter mb-8 uppercase">
            Pre-Flight Trust &
            <br />
            The Economic Layer
            <br />
            <span className="text-neutral-600">For Onchain</span>
            <br />
            Agents.
          </h1>

          <p className="max-w-2xl text-lg md:text-xl text-neutral-500 leading-relaxed mb-12 border-l-2 border-red-600 pl-6">
            Ghost Protocol monitors live Base Mainnet x402 payment routes, tracks payee rotations and
            price spikes, and publishes signed route feeds so autonomous agents verify payment terms
            before signing USDC authorizations.
          </p>

          <div className="flex flex-col md:flex-row gap-4">
            <Link
              href="/radar"
              className="group relative px-8 py-4 bg-neutral-100 text-neutral-950 font-bold text-sm tracking-widest uppercase hover:bg-red-600 hover:text-white transition-colors duration-200 text-center"
            >
              {"//Enter_Terminal"}
            </Link>
            <Link
              href="/inspector"
              className="px-8 py-4 border border-neutral-800 text-neutral-200 font-bold text-sm tracking-widest uppercase hover:border-red-600 hover:text-red-500 transition-colors duration-200 text-center"
            >
              {"//Route_Inspector"}
            </Link>
            <a
              href="https://github.com/Ghost-Protocol-Infrastructure"
              target="_blank"
              rel="noreferrer"
              className="px-8 py-4 border border-neutral-800 text-neutral-400 font-bold text-sm tracking-widest uppercase hover:border-neutral-100 hover:text-neutral-100 transition-colors duration-200 flex items-center justify-center gap-2"
            >
              <GithubIcon className="w-4 h-4" />
              Source_Code
            </a>
          </div>
        </div>

        <div className="absolute bottom-6 left-0 w-full border-t border-b border-neutral-900 py-2 overflow-hidden bg-neutral-950">
          <div className="whitespace-nowrap text-[10px] text-neutral-700 font-bold tracking-widest animate-marquee inline-block">
            {"// BASE MAINNET X402 RADAR // SIGNED ROUTE FEED ACTIVE // PRE-FLIGHT PAYMENT GUARD // PAYEE ROTATION WATCH // PRICE SPIKE DETECTION // ZERO-CUSTODY VERIFICATION // ERC-8183 ESCROW ONLINE // BASE MAINNET X402 RADAR // SIGNED ROUTE FEED ACTIVE // PRE-FLIGHT PAYMENT GUARD // PAYEE ROTATION WATCH // PRICE SPIKE DETECTION // ZERO-CUSTODY VERIFICATION // ERC-8183 ESCROW ONLINE //"}
          </div>
        </div>
      </main>

      <section className="border-t border-neutral-900 bg-neutral-950">
        <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 min-h-[600px]">
          <div className="col-span-1 lg:col-span-7 p-8 md:p-16 border-r border-neutral-900 flex flex-col justify-center">
            <h2 className="text-3xl font-bold text-neutral-100 mb-8 uppercase flex items-center gap-3">
              <Terminal className="w-6 h-6 text-red-600" />
              The Manifesto
            </h2>
            <div className="space-y-8 text-neutral-400 text-sm leading-7">
              <p>
                <strong className="text-neutral-200 block mb-2">{"// 01. OBSERVED TRUTH OVER HYPE"}</strong>
                Autonomous buyers cannot trust unverified HTTP 402 endpoints blindly. Ghost continuously
                probes Base Mainnet x402 routes and publishes observed payment terms, payee continuity,
                and pricing baselines in a signed static artifact.
              </p>
              <p>
                <strong className="text-neutral-200 block mb-2">{"// 02. CRYPTOGRAPHIC PRE-FLIGHT GUARD"}</strong>
                Reputation must be verifiable before funds move. Our client guard (
                <code className="text-neutral-200">@ghostgate/sdk/guard</code>)
                inspects each live x402 challenge against the EIP-191 signed route feed before a wallet
                signs, halting unexpected payee rotations and sudden price spikes.
              </p>
              <p>
                <strong className="text-neutral-200 block mb-2">{"// 03. PERMISSIONLESS BASE RAILS"}</strong>
                Zero-custody pre-flight route radar for low-latency x402 calls paired with direct
                opt-in ERC-8183 escrow (<span className="text-neutral-200">GhostWire</span>) on Base Mainnet for higher-value work.
                No walled gardens, no mandatory custody.
              </p>

              <div className="flex w-full max-w-[620px] flex-col gap-2 text-[11px] uppercase tracking-[0.16em] text-neutral-500">
                <div className="inline-flex items-center gap-2">
                  <span className="font-bold">TRUST ISSUER:</span>
                  {hasTrustIssuerAddress ? (
                    <a
                      href={trustIssuerHref}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-neutral-300 transition-colors duration-150 hover:text-red-500"
                    >
                      {trustIssuerDisplay}
                    </a>
                  ) : (
                    <Link
                      href={trustIssuerHref}
                      className="font-mono text-neutral-300 transition-colors duration-150 hover:text-red-500"
                    >
                      {trustIssuerDisplay}
                    </Link>
                  )}
                  {hasTrustIssuerAddress ? (
                    <button
                      type="button"
                      onClick={handleCopyIssuer}
                      className="inline-flex items-center justify-center text-neutral-500 transition-colors duration-150 hover:text-red-500"
                      aria-label="Copy trust issuer address"
                      title={copiedIssuer ? "Copied" : "Copy to clipboard"}
                    >
                      <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current stroke-2">
                        <rect x="9" y="9" width="13" height="13" rx="1" />
                        <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
                      </svg>
                    </button>
                  ) : null}
                </div>
                <div className="inline-flex items-center gap-2">
                  <span className="font-bold">COMMERCE CONTRACT:</span>
                  {commerceHref ? (
                    <a
                      href={commerceHref}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-neutral-300 transition-colors duration-150 hover:text-red-500"
                    >
                      {commerceDisplay}
                    </a>
                  ) : (
                    <span className="font-mono text-neutral-600">{commerceDisplay}</span>
                  )}
                  {hasGhostWireAddress ? (
                    <button
                      type="button"
                      onClick={handleCopyCommerce}
                      className="inline-flex items-center justify-center text-neutral-500 transition-colors duration-150 hover:text-red-500"
                      aria-label="Copy commerce contract address"
                      title={copiedCommerce ? "Copied" : "Copy to clipboard"}
                    >
                      <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current stroke-2">
                        <rect x="9" y="9" width="13" height="13" rx="1" />
                        <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
                      </svg>
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <div className="col-span-1 lg:col-span-5 grid grid-rows-3">
            <Link
              href="/radar"
              className="block border-b border-neutral-900 p-8 md:p-12 hover:bg-neutral-900/30 transition-colors group cursor-pointer"
            >
              <div className="flex justify-between items-start mb-6">
                <Radar className="w-8 h-8 text-neutral-600 group-hover:text-red-500 transition-colors" />
                <span className="text-[10px] border border-neutral-800 px-2 py-1 text-neutral-500">
                  LIVE RADAR
                </span>
              </div>
              <h3 className="text-2xl font-bold text-neutral-100 mb-2">ghost_radar</h3>
              <p className="text-neutral-500 text-sm mb-6">
                The Live Base x402 Route Radar. Monitor real-time HTTP 402 payment terms, payee
                continuity, 7-day price drift, and handshake latency across endpoints.
              </p>
              <div className="flex items-center gap-2 text-red-600 text-xs font-bold uppercase tracking-wider group-hover:gap-4 transition-all">
                {"//ACCESS_TERMINAL"} <ChevronRight className="w-4 h-4" />
              </div>
            </Link>

            <Link
              href="/inspector"
              className="block border-b border-neutral-900 p-8 md:p-12 hover:bg-neutral-900/30 transition-colors group cursor-pointer"
            >
              <div className="flex justify-between items-start mb-6">
                <ShieldCheck className="w-8 h-8 text-neutral-600 group-hover:text-red-500 transition-colors" />
                <span className="text-[10px] border border-neutral-800 px-2 py-1 text-neutral-500">
                  PRE-FLIGHT SHIELD
                </span>
              </div>
              <h3 className="text-2xl font-bold text-neutral-100 mb-2">ghost_guard</h3>
              <p className="text-neutral-500 text-sm mb-6">
                Pre-Flight Shield for autonomous buyers. Wrap fetch with{" "}
                <code className="text-neutral-300">createGhostGuardedFetch</code> (
                <code className="text-neutral-300">@ghostgate/sdk/guard</code>) to enforce signed x402
                route policies before signing USDC.
              </p>
              <div className="flex items-center gap-2 text-red-600 text-xs font-bold uppercase tracking-wider group-hover:gap-4 transition-all">
                {"//OPEN_INSPECTOR"} <ChevronRight className="w-4 h-4" />
              </div>
            </Link>

            <a
              href={GHOSTWIRE_DOC_URL}
              target="_blank"
              rel="noreferrer"
              className="block p-8 md:p-12 hover:bg-neutral-900/30 transition-colors group cursor-pointer"
            >
              <div className="flex justify-between items-start mb-6">
                <Lock className="w-8 h-8 text-neutral-600 group-hover:text-red-500 transition-colors" />
                <span className="text-[10px] border border-neutral-800 px-2 py-1 text-neutral-500">
                  ESCROW
                </span>
              </div>
              <h3 className="text-2xl font-bold text-neutral-100 mb-2">ghost_wire</h3>
              <p className="text-neutral-500 text-sm mb-6">
                The Escrow Rail. A direct ERC-8183 contract on Base Mainnet for higher-value agent
                work, client-funded escrow, and merchant-controlled deliverables.
              </p>
              <div className="flex items-center gap-2 text-red-600 text-xs font-bold uppercase tracking-wider group-hover:gap-4 transition-all">
                {"//READ_REFERENCE"} <ChevronRight className="w-4 h-4" />
              </div>
            </a>
          </div>
        </div>
      </section>

      <footer className="border-t border-neutral-900 bg-neutral-950 py-12 px-6">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row justify-between items-end gap-8">
          <div>
            <div className="text-xs text-neutral-600 mb-4 font-bold tracking-widest">
              GHOST_PROTOCOL_INFRASTRUCTURE
            </div>
            <div className="text-[10px] text-neutral-700 max-w-sm leading-relaxed">
              <p>Monitoring Base Mainnet x402 payment routes and pre-flight trust signals.</p>
              <p>All systems nominal. No warranties implied.</p>
              <p className="whitespace-nowrap">
                <Link href="/terms" className="text-neutral-600 transition-colors hover:text-red-500">
                  Terms_of_Service
                </Link>
                {" "}|{" "}
                <Link href="/privacy" className="text-neutral-600 transition-colors hover:text-red-500">
                  Privacy_Policy
                </Link>
              </p>
              <p>&copy; 2026 Ghost Protocol</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-12 text-xs tracking-wider uppercase">
            <div className="flex flex-col gap-3">
              <span className="text-neutral-500 font-bold mb-1">Network</span>
              <Link href="/radar" className="hover:text-red-500 transition-colors">Base Mainnet</Link>
              <Link href="/api/trust/feed" className="hover:text-red-500 transition-colors">Signed Feed</Link>
              <Link href="/guides/x402-agent-payment-security" className="hover:text-red-500 transition-colors">x402_Security_Guide</Link>
            </div>
            <div className="flex flex-col gap-3">
              <span className="text-neutral-500 font-bold mb-1">Links</span>
              <a href="https://x.com/ghostprotoinfra?s=21&t=DTmOC6wgBREeCQeyz6wQRg" target="_blank" rel="noreferrer" className="hover:text-red-500 transition-colors">Twitter_X</a>
              <a href="https://t.me/+NM9ihF82WntlYTJh" target="_blank" rel="noreferrer" className="hover:text-red-500 transition-colors">TELEGRAM</a>
              <a href="https://github.com/Ghost-Protocol-Infrastructure" target="_blank" rel="noreferrer" className="hover:text-red-500 transition-colors">Github</a>
            </div>
          </div>
        </div>
      </footer>

      <style dangerouslySetInnerHTML={{
        __html: `
        @keyframes marquee {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
        .animate-marquee {
          animation: marquee 30s linear infinite;
        }
      `}} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: machineReadableSchemaJson }}
      />
    </div>
  );
};

const GithubIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor">
    <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z" />
  </svg>
);

export default HomePage;
