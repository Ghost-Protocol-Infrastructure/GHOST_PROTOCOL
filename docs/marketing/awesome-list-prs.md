# Ready-to-Submit GitHub "Awesome List" PR Entries

## 1. `punkpeye/awesome-mcp-servers` (Finance & Fintech / Security)

- **Target file:** `README.md` (under `### 💰 Finance & Fintech` or `### 🔒 Security`)
- **Line to insert (alphabetical):**
```markdown
- [Ghost-Protocol-Infrastructure/GHOST_PROTOCOL](https://github.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL) 📇 ☁️ - Read-only MCP server (`check_x402_route`) and EIP-191 signed Base Mainnet `x402` route radar for inspecting observed USDC payment terms, payee wallet rotations, and price spikes before AI agents sign HTTP 402 payments.
```
- **PR Title:** `Add Ghost Protocol x402 Pre-Flight Route Radar MCP server`
- **PR Body:**
```markdown
Adds Ghost Protocol's read-only remote MCP server (`https://ghostprotocol.cc/api/mcp/read-only`, manifest at `https://ghostprotocol.cc/.well-known/mcp.json`) and open-source repo (`Ghost-Protocol-Infrastructure/GHOST_PROTOCOL`).

- **Tool:** `check_x402_route` — inspects observed HTTP 402 (`x402`) payment terms, `payTo` wallet continuity, 7-day USDC price drift, and handshake latency on Base Mainnet before an autonomous agent signs an EIP-3009 payment.
- **Zero custody / read-only:** Requires no wallet keys or auth tokens.
```

---

## 2. `coinbase/x402` (Ecosystem / Community Tooling)

- **Target:** `coinbase/x402` Ecosystem page / README community projects list
- **Entry:**
  - **Name:** Ghost Protocol (`@ghostgate/sdk/guard`)
  - **URL:** `https://ghostprotocol.cc/rank`
  - **Repo:** `https://github.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL`
  - **Description:** Hourly EIP-191 signed Base Mainnet `x402` route radar, MCP server (`check_x402_route`), and pre-signing `x402-fetch` guard (`createGhostGuardedFetch`) that blocks unexpected `payTo` wallet rotations and dynamic price spikes before an agent signs USDC authorizations.
