"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import GhostLogo from "@/components/GhostLogo";
import LatencyIndicator from "@/components/LatencyIndicator";

type TerminalHeaderProps = {
  title: string;
  className?: string;
};

export default function TerminalHeader({ title, className = "" }: TerminalHeaderProps) {
  const pathname = usePathname();
  const rootClassName =
    `mb-12 flex flex-col gap-4 border-b border-neutral-900 pb-3 md:flex-row md:items-center md:justify-between ${className}`.trim();

  const navLinkClass = (isActive: boolean) =>
    `text-[10px] tracking-[0.2em] ${
      isActive ? "text-red-500 font-bold" : "text-neutral-500 transition hover:text-red-500"
    }`;

  return (
    <header className={rootClassName}>
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <GhostLogo className="h-5 w-5 shrink-0" />
          <h1 className="text-sm leading-tight tracking-[0.2em] text-neutral-100 md:text-base font-bold">
            {title}
          </h1>
        </div>
        <nav className="flex items-center gap-5 pl-8 -mt-0.5">
          <Link href="/" className={navLinkClass(pathname === "/")}>
            /home
          </Link>
          <Link href="/radar" className={navLinkClass(Boolean(pathname?.startsWith("/radar")))}>
            /radar
          </Link>
          <Link href="/inspector" className={navLinkClass(Boolean(pathname?.startsWith("/inspector")))}>
            /inspector
          </Link>
          <Link
            href="/guides/x402-agent-payment-security"
            className={navLinkClass(Boolean(pathname?.startsWith("/guides")))}
          >
            /guide
          </Link>
        </nav>
      </div>
      <div className="flex items-center gap-4">
        <LatencyIndicator
          labelClassName="text-neutral-600 text-[10px] tracking-[0.16em]"
          valueClassName="text-red-500 font-bold text-[10px] tracking-[0.16em]"
          offlineValueClassName="text-neutral-500 font-bold text-[10px] tracking-[0.16em]"
        />
        <div className="border border-neutral-800 bg-neutral-950 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-neutral-300">
          CHAIN: <span className="text-emerald-400">BASE_8453</span>
        </div>
      </div>
    </header>
  );
}
