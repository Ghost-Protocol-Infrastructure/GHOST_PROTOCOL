#!/usr/bin/env node

import fs from "node:fs";

const TIMEOUT_MS = 15_000;
const DRY_RUN = process.argv.includes("--dry-run");
const REPO = process.env.GITHUB_REPOSITORY || "Ghost-Protocol-Infrastructure/GHOST_PROTOCOL";
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || "";
const NOTIFY_HANDLE = process.env.CHECKIN_NOTIFY_USER || "ghostprotoinfra";
const ISSUE_TITLE = "Weekly Monetization & Traction Check-In";
const ISSUE_LABEL = "monetization-checkin";

async function fetchJson(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const headers = {
      "user-agent": "ghost-protocol-cloud-checkin/1.0",
      accept: "application/json",
      ...(init.headers || {}),
    };
    if (url.startsWith("https://api.github.com/") && GITHUB_TOKEN) {
      headers.authorization = `Bearer ${GITHUB_TOKEN}`;
      headers["x-github-api-version"] = "2022-11-28";
    }
    const res = await fetch(url, {
      ...init,
      headers,
      signal: controller.signal,
    });
    const text = await res.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text.slice(0, 400);
    }
    return { ok: res.ok, status: res.status, body };
  } catch (error) {
    return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

function formatDelta(current, previous) {
  if (typeof current !== "number" || typeof previous !== "number") return "";
  const diff = current - previous;
  if (diff === 0) return " (`0` WoW)";
  return diff > 0 ? ` (**+${diff}** WoW)` : ` (${diff} WoW)`;
}

function parseEmbeddedSnapshot(text) {
  if (typeof text !== "string") return null;
  const match = text.match(/<!--\s*ghost-checkin-json:\s*(\{[\s\S]*?\})\s*-->/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

async function findOrCreateTrackingIssue() {
  if (!GITHUB_TOKEN || DRY_RUN) return { issueNumber: null, previousSnapshot: null };

  // Ensure label exists (ignore 422 if already exists)
  await fetchJson(`https://api.github.com/repos/${REPO}/labels`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: ISSUE_LABEL,
      color: "dc2626",
      description: "Automated weekly monetization readiness check-in",
    }),
  });

  const existing = await fetchJson(
    `https://api.github.com/repos/${REPO}/issues?state=open&labels=${encodeURIComponent(ISSUE_LABEL)}&per_page=5`,
  );

  if (existing.ok && Array.isArray(existing.body) && existing.body.length > 0) {
    const issue = existing.body[0];
    const commentsRes = await fetchJson(
      `https://api.github.com/repos/${REPO}/issues/${issue.number}/comments?per_page=100`,
    );
    let previousSnapshot = parseEmbeddedSnapshot(issue.body || "");
    if (commentsRes.ok && Array.isArray(commentsRes.body)) {
      for (let i = commentsRes.body.length - 1; i >= 0; i -= 1) {
        const parsed = parseEmbeddedSnapshot(commentsRes.body[i]?.body || "");
        if (parsed) {
          previousSnapshot = parsed;
          break;
        }
      }
    }
    return { issueNumber: issue.number, previousSnapshot };
  }

  const created = await fetchJson(`https://api.github.com/repos/${REPO}/issues`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: ISSUE_TITLE,
      body: `Automated cloud tracking thread for **Ghost Protocol** weekly traction and \`$0.01 USDC\` pre-flight monetization readiness.\n\nRuns every Friday at **9:00 AM EST (\`14:00 UTC\`)** via GitHub Actions (runs 100% in the cloud even when local workstations are powered off) and emails @${NOTIFY_HANDLE} with week-over-week metrics.`,
      labels: [ISSUE_LABEL],
      assignees: [NOTIFY_HANDLE],
    }),
  });

  if (!created.ok || !created.body?.number) {
    throw new Error(`Failed to create tracking issue (${created.status}): ${JSON.stringify(created.body)}`);
  }

  return { issueNumber: created.body.number, previousSnapshot: null };
}

async function main() {
  const [
    npmWeek,
    npmMonth,
    ghRepo,
    prX402,
    prAwesomeMcp,
    prAwesomeRemoteMcp,
    devtoArticle,
    glamaBadge,
    trustFeed,
    mcpRpc,
  ] = await Promise.all([
    fetchJson("https://api.npmjs.org/downloads/point/last-week/@ghostgate/sdk"),
    fetchJson("https://api.npmjs.org/downloads/point/last-month/@ghostgate/sdk"),
    fetchJson(`https://api.github.com/repos/${REPO}`),
    fetchJson("https://api.github.com/repos/x402-foundation/community-tools/pulls/113"),
    fetchJson("https://api.github.com/repos/punkpeye/awesome-mcp-servers/pulls/22191"),
    fetchJson("https://api.github.com/repos/punkpeye/awesome-remote-mcp-servers/pulls/7679"),
    fetchJson(
      "https://dev.to/api/articles/ghostprotoinfra/how-to-protect-x402-fetch-ai-agents-from-wallet-swap-and-price-spike-attacks-on-base-2cg",
    ),
    fetchJson("https://glama.ai/mcp/servers/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL/badges/score.svg", {
      headers: { accept: "image/svg+xml,*/*" },
    }),
    fetchJson("https://www.ghostprotocol.cc/api/trust/feed"),
    fetchJson("https://www.ghostprotocol.cc/api/mcp/read-only", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05" },
      }),
    }),
  ]);

  const summarizePr = (res, url) => {
    if (!res.ok || !res.body || typeof res.body !== "object") {
      return { url, state: "unknown", merged: false, comments: 0, labels: [] };
    }
    return {
      url,
      state: res.body.merged ? "merged" : res.body.state,
      merged: Boolean(res.body.merged),
      comments: (res.body.comments ?? 0) + (res.body.review_comments ?? 0),
      labels: Array.isArray(res.body.labels) ? res.body.labels.map((l) => l.name) : [],
    };
  };

  const feedPayload = trustFeed.body?.artifact?.payload || {};
  const downloads7d = npmWeek.body?.downloads ?? 0;
  const downloads30d = npmMonth.body?.downloads ?? 0;
  const stars = ghRepo.ok ? (ghRepo.body?.stargazers_count ?? 0) : 0;
  const forks = ghRepo.ok ? (ghRepo.body?.forks_count ?? 0) : 0;
  const devtoReactions = devtoArticle.ok ? (devtoArticle.body?.public_reactions_count ?? 0) : 0;
  const devtoComments = devtoArticle.ok ? (devtoArticle.body?.comments_count ?? 0) : 0;

  const prs = {
    x402: summarizePr(prX402, "https://github.com/x402-foundation/community-tools/pull/113"),
    awesomeMcp: summarizePr(prAwesomeMcp, "https://github.com/punkpeye/awesome-mcp-servers/pull/22191"),
    awesomeRemoteMcp: summarizePr(
      prAwesomeRemoteMcp,
      "https://github.com/punkpeye/awesome-remote-mcp-servers/pull/7679",
    ),
  };

  const mergedPrCount = Object.values(prs).filter((p) => p.merged).length;
  const radarHealthy =
    trustFeed.status === 200 &&
    Boolean(trustFeed.body?.ok) &&
    trustFeed.body?.isExpired === false &&
    mcpRpc.status === 200;

  // Decision logic: Vercel Pro costs $20/mo (= 2,000 paid $0.01 USDC verdicts/mo break-even).
  // Signal readiness when weekly SDK downloads >= 250 or 30d downloads >= 800 (indicating active agent fleets).
  const readyToFlip = downloads7d >= 250 || downloads30d >= 800;

  const snapshot = {
    checkedAtUtc: new Date().toISOString(),
    downloads7d,
    downloads30d,
    stars,
    forks,
    devtoReactions,
    mergedPrCount,
    feedSequence: feedPayload.sequence ?? null,
    totalRoutes: feedPayload.totalRoutes ?? null,
    liveObservedRoutes: feedPayload.liveObservedRoutes ?? null,
  };

  const { issueNumber, previousSnapshot } = await findOrCreateTrackingIssue();

  const verdictBadge = readyToFlip
    ? "🟢 **READY TO EVALUATE FLIPPING MONETIZATION ON** (`GHOST_PAID_PREFLIGHT_ENABLED=true` + Vercel Pro `$20/mo`)"
    : "⏸️ **STAY AT `$0/MO` (FREE RADAR MODE)** — Let passive distribution compound";

  const prRow = (label, pr) => {
    const icon = pr.merged ? "✅ Merged" : pr.state === "open" ? "🟡 Open" : `⚪ ${pr.state}`;
    const tags = pr.labels.length ? ` (${pr.labels.map((l) => `\`${l}\``).join(", ")})` : "";
    return `| ${label} | [${icon}](${pr.url})${tags} | ${pr.comments} |`;
  };

  const markdown = [
    `### 📊 Ghost Protocol Weekly Monetization Check-In — \`${snapshot.checkedAtUtc.slice(0, 10)}\``,
    "",
    `cc @${NOTIFY_HANDLE}`,
    "",
    `**Verdict:** ${verdictBadge}`,
    "",
    "#### 1. Adoption & Distribution Metrics",
    `- **\`@ghostgate/sdk\` Downloads (7d):** **${downloads7d}**${formatDelta(downloads7d, previousSnapshot?.downloads7d)}`,
    `- **\`@ghostgate/sdk\` Downloads (30d):** **${downloads30d}**${formatDelta(downloads30d, previousSnapshot?.downloads30d)}`,
    `- **GitHub Repo Stars / Forks:** **${stars}** stars${formatDelta(stars, previousSnapshot?.stars)} · **${forks}** forks`,
    `- **Dev.to Canonical Guide:** **${devtoReactions}** reactions${formatDelta(devtoReactions, previousSnapshot?.devtoReactions)} · **${devtoComments}** comments`,
    `- **Glama Score Badge:** HTTP \`${glamaBadge.status}\``,
    "",
    "#### 2. Ecosystem Pull Requests",
    "| Repository | Status & Labels | Comments |",
    "| :--- | :--- | :---: |",
    prRow("`x402-foundation/community-tools#113`", prs.x402),
    prRow("`punkpeye/awesome-mcp-servers#22191`", prs.awesomeMcp),
    prRow("`punkpeye/awesome-remote-mcp-servers#7679`", prs.awesomeRemoteMcp),
    "",
    "#### 3. Live Infrastructure Health (`ghostprotocol.cc`)",
    `- **Overall Health:** ${radarHealthy ? "✅ Healthy (`200 OK`, feed fresh)" : "⚠️ Attention needed — check feed or MCP endpoint!"}`,
    `- **Signed Route Feed:** \`sequence=${snapshot.feedSequence ?? "n/a"}\` · \`${snapshot.totalRoutes ?? "n/a"}\` tracked Base \`x402\` routes (\`${snapshot.liveObservedRoutes ?? "n/a"}\` live \`402\` handshakes) · issued \`${feedPayload.issuedAt ?? "n/a"}\``,
    `- **MCP Server (\`/api/mcp/read-only\`):** HTTP \`${mcpRpc.status}\` (\`v${mcpRpc.body?.result?.serverInfo?.version ?? "unknown"}\`)`,
    "",
    "#### 4. Monetization Break-Even Reminder",
    "- **Current Cost:** `$0.00/mo` (Vercel Hobby + 15 MB Neon Free Tier + GitHub Actions hourly feed).",
    "- **Switch Threshold:** Upgrading to Vercel Pro (`$20/mo` commercial ToS) + setting `GHOST_PAID_PREFLIGHT_ENABLED=true` (`$0.01 USDC` per verdict to `0x6D1F2814fC91971dB8b58A124eBfeB8bC7504c6f`) breaks even at **2,000 paid verdicts/month** (also check Vercel Analytics request volume on `/api/trust/feed`, `/api/trust/lookup`, and `/api/mcp/read-only`).",
    "",
    `<!-- ghost-checkin-json: ${JSON.stringify(snapshot)} -->`,
  ].join("\n");

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, "utf8");
  }

  if (DRY_RUN || !GITHUB_TOKEN || !issueNumber) {
    console.log(markdown);
    return;
  }

  const commentRes = await fetchJson(`https://api.github.com/repos/${REPO}/issues/${issueNumber}/comments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ body: markdown }),
  });

  if (!commentRes.ok) {
    throw new Error(`Failed to post check-in comment (${commentRes.status}): ${JSON.stringify(commentRes.body)}`);
  }

  console.log(`Posted weekly monetization check-in to issue #${issueNumber}: ${commentRes.body?.html_url}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
