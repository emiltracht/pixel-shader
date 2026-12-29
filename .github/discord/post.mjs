// Posts a merged pull request to the Discord as a short update, so people can see the work going
// on. Gemini Neon reads the PR, decides whether users would notice the change (internal work is
// skipped) and writes the title and a sentence or two. Run by .github/workflows/discord-pr.yml.
//
//   PR=166 GITHUB_REPOSITORY=owner/repo GITHUB_TOKEN=… GEMINI_API_KEY=… \
//   DISCORD_WEBHOOK_URL=… [DRY_RUN=1] node .github/discord/post.mjs
//
// DRY_RUN=1 prints the message instead of posting it. A PR labelled `no-discord` is never posted.

import { GoogleGenAI } from "@google/genai";

const MODEL = "gemini-4-neon";
const SITE = "https://www.pixel-shader.com";
const MINT = 0x0fe69e;
const AREAS = ["Modes", "Editor", "Export", "Desktop app", "Aseprite", "Website"];

const { PR, GITHUB_REPOSITORY: REPO, GITHUB_TOKEN, GEMINI_API_KEY, DISCORD_WEBHOOK_URL } = process.env;
const DRY_RUN = process.env.DRY_RUN === "1" || process.env.DRY_RUN === "true";

if (!PR || !REPO) throw new Error("Set PR and GITHUB_REPOSITORY");
// Without the secrets there's nothing to do, which isn't a failure.
for (const [name, value] of [["GEMINI_API_KEY", GEMINI_API_KEY], ["DISCORD_WEBHOOK_URL", DISCORD_WEBHOOK_URL || DRY_RUN]]) {
  if (!value) {
    console.log(`::warning::No ${name} secret: not posting.`);
    process.exit(0);
  }
}

async function github(path) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      ...(GITHUB_TOKEN ? { Authorization: `Bearer ${GITHUB_TOKEN}` } : {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const pr = await github(`pulls/${PR}`);
if (!pr.merged_at) {
  console.log(`#${PR} isn't merged: not posting.`);
  process.exit(0);
}
if (pr.labels.some((l) => l.name === "no-discord")) {
  console.log(`#${PR} is labelled no-discord: not posting.`);
  process.exit(0);
}
const files = await github(`pulls/${PR}/files?per_page=100`);

const SYSTEM = `You write the update posts in the Discord of Pixel Shader, a tool that turns pixel art \
into calm, seamless animated loops. It is a web app, a desktop app and an Aseprite extension. The \
readers are pixel artists who use it or are curious about it. Each post is about one change that \
was just merged.

First decide whether they would notice the change: a new or better mode, a feature, a fix they \
would feel, a faster app, the website or gallery. Internal work (instructions for coding agents, \
CI, tests, refactors with nothing visible, dependency updates) gets post: false.

Then write:
- title: names the change in a few words, sentence case, no full stop.
- summary: one or two short sentences, at most 35 words, on what is different for them and why it is nice. Leave out how it works inside.
- area: where it shows up.

Write plainly, like the maker telling friends what they shipped. No hype, no emoji, no exclamation \
marks, no "we're excited". No file names, branch names or talk of PRs and reviews. Don't add \
anything the pull request doesn't say.`;

const input = `Pull request title: ${pr.title}

Description:
${pr.body ?? "(none)"}

Files changed:
${files.map((f) => f.filename).join("\n")}`;

const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
const interaction = await ai.interactions.create({
  model: MODEL,
  system_instruction: SYSTEM,
  input,
  store: false,
  generation_config: { thinking_level: "low" },
  response_format: {
    type: "text",
    mime_type: "application/json",
    schema: {
      type: "object",
      properties: {
        post: { type: "boolean", description: "Whether users would notice this change" },
        title: { type: "string" },
        summary: { type: "string" },
        area: { type: "string", enum: AREAS },
      },
      required: ["post", "title", "summary", "area"],
      additionalProperties: false,
    },
  },
});

if (interaction.status !== "completed" || !interaction.output_text) {
  throw new Error(`Gemini didn't finish (${interaction.status}): ${JSON.stringify(interaction)}`);
}
const update = JSON.parse(interaction.output_text);
console.log(`#${PR} ${pr.title}\n→ ${JSON.stringify(update, null, 2)}`);

if (!update.post) {
  console.log("Internal change: not posting.");
  process.exit(0);
}

const message = {
  username: "Pixel Shader",
  avatar_url: `${SITE}/icon-192.png`,
  // Text from a PR never pings anyone.
  allowed_mentions: { parse: [] },
  embeds: [
    {
      title: update.title.slice(0, 256),
      description: update.summary.slice(0, 4096),
      url: SITE,
      color: MINT,
      footer: { text: update.area },
      timestamp: pr.merged_at,
    },
  ],
};

if (DRY_RUN) {
  console.log(`Dry run, would post:\n${JSON.stringify(message, null, 2)}`);
  process.exit(0);
}

const res = await fetch(DISCORD_WEBHOOK_URL, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(message),
});
if (!res.ok) throw new Error(`Discord: ${res.status} ${await res.text()}`);
console.log("Posted.");
