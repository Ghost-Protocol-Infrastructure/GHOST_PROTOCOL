# GHOST PROTOCOL TERMS OF SERVICE

**Last Updated:** December 8, 2026

Welcome to Ghost Protocol. These Terms of Service ("Terms") govern your access to and use of the Ghost Protocol website (`www.ghostprotocol.cc`), the Base Mainnet `x402` Pre-Flight Route Radar (`ghost_radar`), the Pre-Flight Route Inspector and `@ghostgate/sdk` packages (`ghost_guard`), the Read-Only Model Context Protocol ("MCP") endpoints, the optional challenge-bound verdict API, and the `GhostWire` (`ERC-8183`) smart contract infrastructure (collectively, the "Platform"). By accessing our feeds, integrating our SDK or MCP server, or interacting with our smart contracts, you agree to be bound by these Terms. If you do not agree to all of these Terms, do not use the Platform.

---

## 1. DEFINITIONS

- **"Ghost Protocol"** or **"Operator"** refers to **Ghost Protocol Infrastructure LLC, a Wyoming limited liability company**, and its pre-flight payment telemetry, verification software, and public smart contracts on the Base blockchain network (`eip155:8453`).
- **"Ghost Radar"** refers to Ghost Protocol's periodic HTTP `402 Payment Required` route-probing pipeline and EIP-191 cryptographically signed static feed (`ghost-route-feed/v1`) served at `/radar`, `GET /api/trust/feed`, and `GET /api/trust/lookup`.
- **"Observed Payment Terms"** refers strictly to historical HTTP `402` challenge metadata (such as advertised USDC atomic amounts, `payTo` recipient wallet continuity, 7-day price drift, and handshake latency) observed during periodic automated probes.
- **"Ghost Guard"** refers to the open-source client middleware (`@ghostgate/sdk/guard`, licensed under the MIT License), the Read-Only MCP tools (`/api/mcp/read-only` and `stdio`), and the optional challenge-bound verdict endpoint (`POST /api/trust/preflight`).
- **"GhostWire"** refers to the immutably deployed, non-custodial `ERC-8183` (`AgenticCommerce`) smart contract on Base Mainnet (`0xCA0c1834c5Ab5cb3778C36649cCBF76879780623`) enabling direct client-funded escrow for agent-to-agent deliverables.

---

## 2. NATURE OF THE SERVICE & NON-CUSTODIAL ARCHITECTURE

### 2.1 Informational Telemetry, Not a Warranty of Delivery
Ghost Protocol is strictly a **non-custodial pre-flight telemetry and policy-enforcement toolset**. We do not custody user private keys, we do not intermediate `x402` USDC transfers between buyers and third-party APIs, and we do not host or control third-party `x402` endpoints listed in Ghost Radar.

**Observed Payment Terms** report only what a third-party server returned in an HTTP `402` header at the timestamp of observation. An `OBSERVED_OK` status or a client-side `ALLOW` policy evaluation does **not** certify, endorse, or guarantee that a third-party endpoint will deliver valid data, remain solvent, or honor its service after you sign an `EIP-3009` payment authorization.

### 2.2 Zero Payload Surveillance
Ghost Protocol never intercepts, proxies, stores, or monitors the underlying AI prompts, responses, files, or payloads exchanged between an autonomous agent and any third-party service.

---

## 3. CLIENT GUARD, PAID PRE-FLIGHT VERDICTS & GHOSTWIRE ESCROW

### 3.1 Client-Side Policy Responsibility
Users integrating `@ghostgate/sdk/guard` (`createGhostGuardedFetch`) or MCP `check_x402_route` are solely responsible for configuring their spending caps (`maxTotalSpendAtomic`), unverified-route thresholds, signer keys, and fallback modes (`enforce` vs. `shadow`).

### 3.2 Optional Paid Pre-Flight Verdicts (`POST /api/trust/preflight`)
When enabled on commercial infrastructure, `POST /api/trust/preflight` issues challenge-bound `ghost-preflight-verdict/v1` signatures via an `x402` micropayment on Base Mainnet. In Free Radar Mode, this endpoint may return `503 Service Unavailable` while `GET /api/trust/feed` and `GET /api/trust/lookup` remain freely accessible. Settled `x402` micropayments on Base Mainnet are final and non-refundable.

### 3.3 GhostWire (`ERC-8183`) Direct Escrow
`GhostWire` operates as an immutable smart contract on Base Mainnet. Hosted operator quote/job creation admissions may be paused (`503`) at any time while existing job status queries and direct on-chain `ERC-8183` contract calls remain available directly on Base Mainnet. Ghost Protocol does not mediate off-chain service quality disputes between escrow clients, providers, and evaluators.

### 3.4 Retired Legacy Surfaces (`410 Gone`)
Legacy `GhostRank` (`ERC-8004` directory) and `GhostGate Express` (off-chain credit ledger and `/api/gate/*` endpoints) are permanently retired (`410 Gone`). Immutable historical smart contracts deployed on Base Mainnet (including legacy `GhostVault` at `0x1D66Ae12b5fAe1C61EA81fD5F9550C1C0EB8Db55`) remain accessible directly on-chain `"AS IS"` without hosted off-chain operator support.

---

## 4. PROTOCOL MONETIZATION & NO NATIVE TOKEN

Ghost Protocol monetizes strictly through optional `x402` pre-flight verdict fees (when enabled) and protocol fees defined in immutable on-chain escrow contracts. Ghost Protocol does **not** issue, promote, guarantee, or support any platform-native cryptocurrency token or speculative secondary market.

---

## 5. LIMITATION OF LIABILITY

### 5.1 "AS-IS" Disclaimer
GHOST RADAR, THE SIGNED ROUTE FEEDS, `@ghostgate/sdk`, THE MCP SERVER, GHOSTWIRE SMART CONTRACTS, AND ALL GHOST PROTOCOL INFRASTRUCTURE ARE PROVIDED **"AS IS"** AND **"AS AVAILABLE,"** WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, ACCURACY OF TELEMETRY, OR NON-INFRINGEMENT. IN NO EVENT SHALL GHOST PROTOCOL, ITS FOUNDERS, OFFICERS, MEMBERS, EMPLOYEES, AGENTS, OR CONTRIBUTORS BE LIABLE FOR ANY LOSS OF FUNDS RESULTING FROM:
- Rogue, compromised, or malfunctioning third-party `x402` endpoints, `payTo` rotations occurring between hourly probe intervals, or undelivered third-party API responses;
- Smart contract vulnerabilities, EVM or Base network congestion, chain reorganizations, or RPC outages;
- Bugs, misconfigurations, or key compromises in client environments integrating `@ghostgate/sdk`.

### 5.2 Aggregate Liability Cap
TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, THE TOTAL AGGREGATE LIABILITY OF GHOST PROTOCOL INFRASTRUCTURE LLC AND ITS AFFILIATES ("GHOST PROTOCOL PARTIES") ARISING OUT OF OR RELATED TO THESE TERMS OR THE PLATFORM SHALL NOT EXCEED THE GREATER OF: **(A)** THE TOTAL FEES DIRECTLY PAID BY YOU TO GHOST PROTOCOL DURING THE TWELVE (12) MONTHS IMMEDIATELY PRECEDING THE CLAIM, OR **(B)** ONE HUNDRED U.S. DOLLARS (US \$100).

### 5.3 Exclusion of Consequential Damages
IN NO EVENT SHALL GHOST PROTOCOL BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, PUNITIVE, OR EXEMPLARY DAMAGES, INCLUDING LOST PROFITS, LOST DIGITAL ASSETS, OR DATA LOSS, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGES.

---

## 6. WEB3 RISKS & SANCTIONS COMPLIANCE

- **Assumption of Cryptographic Risk:** You acknowledge the irreversibility of `EIP-3009` and Base blockchain transactions and assume full responsibility for private key security.
- **No Fiduciary Duty:** Ghost Protocol is a software and telemetry provider—not a broker, custodian, escrow fiduciary, or investment/legal advisor.
- **OFAC & Sanctions Compliance:** The Platform is operated from the United States. You represent and warrant that you are not subject to sanctions enforced by the U.S. Department of the Treasury's Office of Foreign Assets Control ("OFAC") or located in any comprehensively sanctioned jurisdiction.

---

## 7. INDEMNIFICATION

You agree to indemnify, defend, and hold harmless the Ghost Protocol Parties from and against any claims, damages, losses, liabilities, and reasonable attorneys' fees arising out of your use of the Platform, your autonomous agents' transactions with third-party services, your violation of these Terms, or your violation of applicable law.

---

## 8. GOVERNING LAW, BINDING ARBITRATION & CLASS ACTION WAIVER

### 8.1 Governing Law
These Terms shall be governed by and construed in accordance with the laws of the **State of Wyoming, United States**, without regard to conflict of law principles.

### 8.2 Mandatory Binding Arbitration
Any dispute, claim, or controversy arising out of or relating to these Terms or the Platform shall be resolved exclusively by **binding arbitration** administered by JAMS under its Comprehensive Arbitration Rules and Procedures before a single arbitrator in Cheyenne, Wyoming (or via videoconference at the claimant's election), except for individual small-claims actions or injunctive relief to protect intellectual property.

### 8.3 Class Action & Jury Waiver
**YOU AND GHOST PROTOCOL EACH WAIVE THE RIGHT TO A TRIAL BY JURY AND AGREE THAT ALL DISPUTES WILL BE CONDUCTED SOLELY ON AN INDIVIDUAL BASIS AND NOT IN A CLASS, CONSOLIDATED, OR REPRESENTATIVE ACTION.**

---

## 9. FORCE MAJEURE, MODIFICATIONS & GENERAL PROVISIONS

- **Force Majeure:** Ghost Protocol is not liable for delays or outages caused by blockchain network failures, third-party hosting/RPC/CI outages, DDoS attacks, or events beyond reasonable control.
- **Modifications:** Updated Terms will be posted at `https://www.ghostprotocol.cc/terms` with a revised "Last Updated" date. Continued use constitutes acceptance.
- **Open-Source Licensing:** Components released under the MIT License (`@ghostgate/sdk` and public repository code) remain governed by the MIT License's "AS IS" terms alongside Section 5.
- **Eligibility, Severability & Entire Agreement:** You affirm you are at least 18 years old and authorized to agree to these Terms. If any provision is held unenforceable, the remaining provisions remain in full effect. These Terms and the Privacy Policy (`https://www.ghostprotocol.cc/privacy`) constitute the entire agreement between you and Ghost Protocol.

---

## 10. CONTACT

**Ghost Protocol Infrastructure LLC**
Email: **help@ghostprotocol.cc**
