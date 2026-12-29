import fs from "node:fs";
import { pathToFileURL } from "node:url";

// Maintainers are not checked, so legitimate troubleshooting commands aren't deleted.
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

// Direct links to malicious external attachments: GitHub's own domains are excluded; markdown link text ending in a dangerous extension and pointing to an external domain.
const ATTACHMENT_LINK =
  /https?:\/\/(?!(?:github\.com|[^/]*\.githubusercontent\.com)\/)[^\s<>"]+\.zip(?:[?#][^\s<>"]*)?|\[[^\]]*\.(?:zip|7z|exe|scr)\]\((?!(?:https?:)?\/\/(?:github\.com|[^/]*\.githubusercontent\.com)\/)[^)]*\)/iu;

// PowerShell dynamic execution: `iex (...)` / `iex $x` / `... | iex` / `Invoke-Expression ...`.
const POWERSHELL_EXEC = /(?:\|\s*|(?<![\w-]))(?:iex|invoke-expression)\b(?:\s*[(\$"'`]|\s*$|\s+[\w.-]+\s*\()|\|\s*(?:iex|invoke-expression)\b/iu;
// Remote download: irm / iwr / Invoke-RestMethod / Invoke-WebRequest / Net.WebClient.
const POWERSHELL_DOWNLOAD =
  /(?<![\w-])(?:irm|iwr|invoke-restmethod|invoke-webrequest)\b|\bdownload(?:string|file|data)\b|net\.webclient/iu;
// String obfuscation: -f format concatenation, [char] decoding, Base64 decoding, -join concatenation.
const POWERSHELL_OBFUSCATION = /\s-f\s*["'(]|\[char\]\s*\d|frombase64string|\s-join\s*["'(]/iu;

const RULES = [
  {
    reason: "malicious-attachment-link",
    test: (text) => ATTACHMENT_LINK.test(text),
  },
  {
    reason: "powershell-download-and-execute",
    test: (text) => POWERSHELL_EXEC.test(text) && (POWERSHELL_DOWNLOAD.test(text) || POWERSHELL_OBFUSCATION.test(text)),
  },
  {
    reason: "pipe-remote-script-to-shell",
    test: (text) => /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:ba|z|da|k)?sh\b/iu.test(text),
  },
  {
    reason: "powershell-encoded-command",
    test: (text) => /\bpowershell(?:\.exe)?\b[^\n]*\s-(?:e|ec|enc|encodedcommand)\s+[a-z0-9+/=]{20,}/iu.test(text),
  },
  {
    reason: "windows-lolbin-download",
    test: (text) =>
      /\bmshta(?:\.exe)?\s+["']?https?:\/\//iu.test(text) ||
      /\bcertutil(?:\.exe)?\b[^\n]*-urlcache\b/iu.test(text) ||
      /\bbitsadmin(?:\.exe)?\b[^\n]*\/transfer\b/iu.test(text) ||
      /\bregsvr32(?:\.exe)?\b[^\n]*\/i:https?:\/\//iu.test(text),
  },
];

// Strip invisible characters attackers use to split keywords and PowerShell backtick escapes, and apply compatibility normalization (full-width etc.).
export function normalizeForScan(body) {
  return String(body ?? "")
    .normalize("NFKC")
    .replace(/[​-‏⁠﻿­]/gu, "")
    .replace(/`(?=[a-z])/giu, "");
}

export function classifyText(body) {
  const text = normalizeForScan(body);
  const rule = RULES.find((candidate) => candidate.test(text));
  return rule ? { malicious: true, reason: rule.reason } : { malicious: false, reason: null };
}

export function isTrustedActor({ login, type, association }, repositoryOwner) {
  return type === "Bot" || login === repositoryOwner || TRUSTED_ASSOCIATIONS.has(association);
}

async function github(path, token, init = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...init.headers,
    },
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`GitHub API ${init.method || "GET"} ${path} failed: ${response.status} ${await response.text()}`);
  }
  return response;
}

async function deleteIssue(nodeId, token) {
  const response = await github("/graphql", token, {
    method: "POST",
    body: JSON.stringify({
      query: "mutation($id: ID!) { deleteIssue(input: { issueId: $id }) { clientMutationId } }",
      variables: { id: nodeId },
    }),
  });
  const payload = await response.json();
  if (payload.errors?.length) {
    throw new Error(`deleteIssue failed: ${JSON.stringify(payload.errors)}`);
  }
}

export async function run(event, { token, repository, repositoryOwner }) {
  const comment = event.comment;
  const issue = event.issue;
  const target = comment || issue;
  if (!target || (!comment && issue?.pull_request)) {
    return { action: "skip", reason: "unsupported-event" };
  }

  const actor = {
    login: target.user?.login,
    type: target.user?.type,
    association: target.author_association,
  };
  if (isTrustedActor(actor, repositoryOwner)) {
    return { action: "skip", reason: "trusted-actor" };
  }

  const verdict = classifyText(`${comment ? "" : `${issue.title ?? ""}\n`}${target.body ?? ""}`);
  if (!verdict.malicious) {
    return { action: "skip", reason: "clean" };
  }

  if (comment) {
    await github(`/repos/${repository}/issues/comments/${comment.id}`, token, { method: "DELETE" });
  } else {
    await deleteIssue(issue.node_id, token);
  }
  return { action: "deleted", reason: verdict.reason, actor: actor.login, kind: comment ? "comment" : "issue" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const result = await run(event, {
    token: process.env.GH_TOKEN,
    repository: process.env.GITHUB_REPOSITORY,
    repositoryOwner: process.env.GITHUB_REPOSITORY_OWNER,
  });
  console.log(JSON.stringify(result));
}
