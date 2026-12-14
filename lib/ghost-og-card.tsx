import type { ReactElement } from "react";

export const GHOST_OG_SIZE = {
  width: 1200,
  height: 630,
} as const;

export const GHOST_OG_ALT =
  "Ghost Protocol — Base Mainnet x402 Pre-Flight Route Radar & Guard SDK";

export function renderGhostOgCard(): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        width: "100%",
        height: "100%",
        backgroundColor: "#0a0a0a",
        color: "#e5e5e5",
        fontFamily: "monospace",
        padding: "56px 64px",
        borderLeft: "10px solid #dc2626",
        borderTop: "1px solid #262626",
        borderRight: "1px solid #262626",
        borderBottom: "1px solid #262626",
      }}
    >
      {/* Top Status Bar */}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          width: "100%",
          borderBottom: "1px solid #262626",
          paddingBottom: "24px",
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "row",
            alignItems: "center",
          }}
        >
          <svg
            width="44"
            height="44"
            viewBox="0 0 100 100"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            style={{ marginRight: "18px" }}
          >
            <path d="M35 85 L55 15 L70 15 L50 85 Z" fill="#E5E5E5" />
            <path d="M10 85 L30 15 L45 15 L25 85 Z" fill="#E5E5E5" />
            <rect x="75" y="65" width="20" height="20" fill="#DC2626" />
          </svg>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
            }}
          >
            <div
              style={{
                display: "flex",
                fontSize: "24px",
                fontWeight: 700,
                letterSpacing: "4px",
                color: "#f5f5f5",
              }}
            >
              GHOST_PROTOCOL
            </div>
            <div
              style={{
                display: "flex",
                fontSize: "13px",
                letterSpacing: "3px",
                color: "#737373",
                marginTop: "4px",
              }}
            >
              INFRASTRUCTURE // BASE MAINNET (8453)
            </div>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "row",
            alignItems: "center",
            border: "1px solid #7f1d1d",
            backgroundColor: "#1c0a0a",
            padding: "10px 18px",
            fontSize: "14px",
            fontWeight: 700,
            letterSpacing: "2px",
            color: "#fca5a5",
          }}
        >
          <div
            style={{
              display: "flex",
              width: "10px",
              height: "10px",
              borderRadius: "9999px",
              backgroundColor: "#dc2626",
              marginRight: "10px",
            }}
          />
          <div style={{ display: "flex" }}>LIVE X402 ROUTE RADAR</div>
        </div>
      </div>

      {/* Main Headline */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          marginTop: "24px",
          marginBottom: "24px",
        }}
      >
        <div
          style={{
            display: "flex",
            fontSize: "15px",
            fontWeight: 700,
            letterSpacing: "4px",
            color: "#dc2626",
            marginBottom: "14px",
          }}
        >
          {"// PRE-FLIGHT AGENT PAYMENT SAFETY"}
        </div>
        <div
          style={{
            display: "flex",
            fontSize: "52px",
            fontWeight: 700,
            lineHeight: 1.12,
            letterSpacing: "-1px",
            color: "#fafafa",
          }}
        >
          Inspect x402 Payment Terms Before Agents Sign USDC.
        </div>
        <div
          style={{
            display: "flex",
            fontSize: "20px",
            lineHeight: 1.45,
            color: "#a3a3a3",
            marginTop: "18px",
          }}
        >
          EIP-191 signed route baselines, live HTTP 402 handshake probing, wallet rotation alerts,
          and pre-signing guardrails on Base Mainnet.
        </div>
      </div>

      {/* 3 Brutalist Pillar Tiles */}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          width: "100%",
          border: "1px solid #262626",
          backgroundColor: "#111111",
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            flex: 1,
            padding: "20px 24px",
            borderRight: "1px solid #262626",
          }}
        >
          <div
            style={{
              display: "flex",
              fontSize: "12px",
              fontWeight: 700,
              letterSpacing: "2px",
              color: "#737373",
            }}
          >
            01 // SIGNED STATIC FEED
          </div>
          <div
            style={{
              display: "flex",
              fontSize: "20px",
              fontWeight: 700,
              color: "#34d399",
              marginTop: "8px",
            }}
          >
            OBSERVED TERMS · 0ms DB
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            flex: 1,
            padding: "20px 24px",
            borderRight: "1px solid #262626",
          }}
        >
          <div
            style={{
              display: "flex",
              fontSize: "12px",
              fontWeight: 700,
              letterSpacing: "2px",
              color: "#737373",
            }}
          >
            02 // LIVE 402 PROBER
          </div>
          <div
            style={{
              display: "flex",
              fontSize: "20px",
              fontWeight: 700,
              color: "#f5f5f5",
              marginTop: "8px",
            }}
          >
            GET &amp; POST HANDSHAKES
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            flex: 1,
            padding: "20px 24px",
          }}
        >
          <div
            style={{
              display: "flex",
              fontSize: "12px",
              fontWeight: 700,
              letterSpacing: "2px",
              color: "#737373",
            }}
          >
            03 // GUARD SDK &amp; MCP
          </div>
          <div
            style={{
              display: "flex",
              fontSize: "20px",
              fontWeight: 700,
              color: "#f87171",
              marginTop: "8px",
            }}
          >
            ALLOW / HOLD / STOP
          </div>
        </div>
      </div>

      {/* Footer Strip */}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          width: "100%",
          marginTop: "24px",
          fontSize: "14px",
          letterSpacing: "2px",
          color: "#737373",
        }}
      >
        <div style={{ display: "flex", color: "#d4d4d4", fontWeight: 700 }}>
          WWW.GHOSTPROTOCOL.CC
        </div>
        <div style={{ display: "flex" }}>
          @GHOSTGATE/SDK/GUARD · MCP v0.5.0 · BASE USDC
        </div>
      </div>
    </div>
  );
}
