// Draws the metro-themed stats in assets/ from the GitHub API:
//   skyline.svg  a city where every lit window stands for contributions
//   journey.svg  tickets for the key numbers and a track for each language
// Each has a -phone version for narrow screens.
// To run it yourself: GITHUB_TOKEN=$(gh auth token) node scripts/update-stats.mjs
import { readFile, writeFile } from 'node:fs/promises';

const LOGIN = process.env.GITHUB_REPOSITORY_OWNER || 'Shubhgoyal-1';
const TOKEN = process.env.GITHUB_TOKEN;
if (!TOKEN) throw new Error('Set GITHUB_TOKEN before running this script.');

const query = `query($login: String!, $prs: String!) {
  user(login: $login) {
    contributionsCollection {
      startedAt
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
      totalCount
      nodes { languages(first: 20) { edges { size node { name } } } }
    }
  }
  search(type: ISSUE, query: $prs) { issueCount }
}`;

async function ask(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'user-agent': 'readme-stats' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json();
  if (!res.ok || body.errors || !body.data?.user) {
    throw new Error(`GitHub API returned ${res.status}: ${JSON.stringify(body.errors ?? body)}`);
  }
  return body.data;
}

const { user, search } = await ask(query, { login: LOGIN, prs: `is:pr is:public author:${LOGIN}` });
const { contributionsCollection, repositories } = user;
const listDays = (collection) => collection.contributionCalendar.weeks.flatMap((week) => week.contributionDays);
let days = listDays(contributionsCollection);

// GitHub's yearly total starts up to a week before the first day it lists, so fetch those days as well.
// startedAt is midnight in the account's time zone, so noon that day gives the right date in UTC.
const HALF_DAY = 12 * 60 * 60 * 1000;
const startDate = new Date(Date.parse(contributionsCollection.startedAt) + HALF_DAY).toISOString().slice(0, 10);
if (startDate < days[0].date) {
  const early = await ask(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          contributionCalendar { weeks { contributionDays { date contributionCount } } }
        }
      }
    }`,
    { login: LOGIN, from: `${startDate}T00:00:00Z`, to: `${days[0].date}T00:00:00Z` },
  );
  days = [...listDays(early.user.contributionsCollection).filter((day) => day.date >= startDate && day.date < days[0].date), ...days];
}

// ---- numbers ----

const total = days.reduce((sum, day) => sum + day.contributionCount, 0);
const pullRequests = search.issueCount;
const githubTotal = contributionsCollection.contributionCalendar.totalContributions;
if (total !== githubTotal) console.warn(`The days add up to ${total}, but GitHub reports ${githubTotal}.`);

const byMonth = new Map();
let run = 0;
let longestStreak = 0;
for (const { date, contributionCount } of days) {
  const month = date.slice(0, 7);
  byMonth.set(month, (byMonth.get(month) ?? 0) + contributionCount);
  run = contributionCount > 0 ? run + 1 : 0;
  longestStreak = Math.max(longestStreak, run);
}
const months = [...byMonth].map(([month, count]) => ({
  name: new Date(`${month}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }),
  count,
}));

const bytes = {};
for (const { node, size } of repositories.nodes.flatMap((repo) => repo.languages.edges)) {
  bytes[node.name] = (bytes[node.name] ?? 0) + size;
}
const totalBytes = Object.values(bytes).reduce((a, b) => a + b, 0) || 1;
const languages = Object.entries(bytes)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 4)
  .map(([name, size]) => ({ name, share: size / totalBytes }));

// ---- drawing helpers ----

const NIGHT = '#121A3E';
const INK = '#101828';
const WALL = '#0F1739';
const TRACK = '#33446B';
const LIGHT = '#FFCB3D';
const CREAM = '#FFF3D0';
const MUTED = '#B9C4E4';
const BLUE = '#1D4FB8';
const VIOLET = '#B85CC8';
const GREEN = '#4DB38A';
const RED = '#C8281E';

const font = JSON.parse(await readFile(new URL('sign-font.json', import.meta.url), 'utf8'));
const glyph = (char) => font.glyphs[char] ?? font.glyphs['-'];
const n = (value) => +value.toFixed(1);
const fmt = (value) => value.toLocaleString('en-US');
const percent = (share) => (share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const textWidth = (content, size) => ([...content].reduce((sum, char) => sum + glyph(char).w, 0) * size) / 1000;

function text(content, x, y, size, fill, anchor = 'start') {
  const left = x - textWidth(content, size) * { start: 0, middle: 0.5, end: 1 }[anchor];
  let advance = 0;
  let paths = '';
  for (const char of content) {
    const { d, w } = glyph(char);
    if (d) paths += `<path transform="translate(${advance})" d="${d}"/>`;
    advance += w;
  }
  return `<g fill="${fill}" transform="translate(${n(left)} ${n(y)}) scale(${size / 1000})">${paths}</g>`;
}

const image = (width, height, title, desc, style, inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="t d">
<title id="t">${esc(title)}</title>
<desc id="d">${esc(desc)}</desc>
<style>
${style}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
</style>
${inner.join('\n')}
</svg>
`;

// ---- skyline: one building per month ----

function skyline({ width, height, pad, cols, pitch, pane, heading, note, small, textBottom }) {
  const ground = height - 70;
  const slot = (width - 2 * pad) / months.length;
  const wall = cols * pitch + 5;
  const maxRows = Math.floor((ground - textBottom - 34) / pitch);
  const peak = Math.max(...months.map((m) => m.count), 1);
  const steps = [1, 2, 3, 4, 5, 10, 20, 25, 50, 100, 200, 500];
  const perWindow = steps.find((step) => peak / step / cols <= maxRows) ?? Math.ceil(peak / cols / maxRows);

  const buildings = months.map(({ name, count }, i) => {
    const middle = pad + slot * (i + 0.5);
    const label = text(name, middle, ground + 21, small, MUTED, 'middle');
    if (count === 0) {
      // A quiet month is a park.
      return `<path fill="#2F7A62" d="M${n(middle - 8)} ${ground - 7}a8 8 0 1 1 16 0z"/><path stroke="#6B4A2F" stroke-width="2.5" d="M${n(middle)} ${ground}v-9"/>${label}`;
    }
    const lit = Math.ceil(count / perWindow);
    const rows = Math.ceil(lit / cols);
    const left = middle - wall / 2;
    const top = ground - rows * pitch - 7;
    let on = '';
    let off = '';
    for (let k = 0; k < rows * cols; k++) {
      const x = left + 2.5 + (pitch - pane) / 2 + (k % cols) * pitch;
      const y = ground - 3 - (Math.floor(k / cols) + 1) * pitch;
      const window = `M${n(x)} ${n(y)}h${pane}v${pane}h-${pane}z`;
      if (k < lit) on += window;
      else off += window;
    }
    return `<path fill="${WALL}" d="M${n(left)} ${ground}V${n(top)}h${n(wall)}V${ground}z"/><path fill="#4C5F9E" d="M${n(left - 2)} ${n(top - 3)}h${n(wall + 4)}v3h-${n(wall + 4)}z"/>
${off ? `<path fill="#2A3B7E" d="${off}"/>` : ''}<path class="lit" style="animation-delay:${(0.3 + i * 0.16).toFixed(2)}s" fill="${LIGHT}" d="${on}"/>
${text(fmt(count), middle, top - 9, small, CREAM, 'middle')}${label}`;
  });

  let stars = '';
  for (let i = 0; i < width / 16; i++) stars += `M${(i * 97 + 31) % width} ${8 + ((i * 53) % Math.round(ground * 0.55))}h0`;

  const tunnel = height - 36;
  const cars = [RED, GREEN, BLUE]
    .map((color, i) => {
      const x = i * 40;
      const shape = i === 2 ? `M${x} ${tunnel + 4}h26q10 0 11 14h-37z` : `M${x} ${tunnel + 4}h37v14h-37z`;
      return `<path fill="#fff" d="${shape}"/><path fill="${color}" d="M${x} ${tunnel + 14}h37v5h-37z"/><path fill="${INK}" d="M${x + 5} ${tunnel + 7}h7v5h-7zM${x + 15} ${tunnel + 7}h7v5h-7z"/>`;
    })
    .join('');

  const windowNote = perWindow === 1 ? 'Every lit window is one contribution' : `Every lit window is up to ${perWindow} contributions`;
  return image(
    width,
    height,
    `${fmt(total)} contributions in the past year`,
    `A city skyline with one building per month. ${months.map((m) => `${m.name}: ${m.count}`).join(', ')}.`,
    `.lit{animation:lit .8s linear both}
.metro{animation:metro 16s linear infinite}
@keyframes lit{0%{opacity:0}30%{opacity:.8}45%{opacity:.3}100%{opacity:1}}
@keyframes metro{from{transform:translateX(-140px)}to{transform:translateX(${width + 20}px)}}`,
    [
      `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${NIGHT}"/><stop offset=".55" stop-color="#22347C"/><stop offset="1" stop-color="#3D63CC"/></linearGradient><clipPath id="frame"><rect width="${width}" height="${height}" rx="4"/></clipPath></defs>`,
      '<g clip-path="url(#frame)">',
      `<rect width="${width}" height="${ground}" fill="url(#sky)"/>`,
      `<path d="${stars}" stroke="#fff" stroke-opacity=".6" stroke-width="2" stroke-linecap="round"/>`,
      `<rect y="${ground}" width="${width}" height="${height - ground}" fill="${INK}"/><rect y="${ground}" width="${width}" height="3" fill="#8A97AE"/>`,
      ...heading.map(([content, y, size]) => text(content, pad, y, size, CREAM)),
      text(windowNote, pad, note.y, note.size, MUTED),
      ...buildings,
      `<rect y="${tunnel}" width="${width}" height="26" fill="#070C22"/><rect y="${tunnel + 20}" width="${width}" height="3" fill="${TRACK}"/>`,
      `<g class="metro">${cars}</g>`,
      '</g>',
    ],
  );
}

// ---- journey: tickets and language tracks ----

const ICONS = {
  pull: '<circle cx="6" cy="5" r="3"/><circle cx="6" cy="19" r="3"/><circle cx="18" cy="19" r="3"/><path d="M6 8v8M18 16V9q0-4-4-4h-3M14 1.5 10.5 5 14 8.5"/>',
  repo: '<path d="M5 20V4.5Q5 2 7.500 2H20v20H7a2 2 0 0 1 0-5h13M9.500 6.500h6"/>',
  streak: '<path d="M12 22c-4.500 0-7.500-3-7.500-7 0-5 5-6.500 5-13 4 2 5 5 5 7.500 1-.5 1.700-1.500 2-2.500 2 2.500 3 5 3 8 0 4-3 7-7.500 7z"/>',
};

function ticket(x, y, width, height, { icon, color, value, label }, stacked) {
  const stub = 62;
  const left = x + stub + 18;
  const words = stacked
    ? text(value, left, y + height / 2 + 1, 38, INK) + text(label, left, y + height - 17, 16, '#4A5673')
    : text(value, left, y + height / 2 + 11, 32, INK) + text(label, left + textWidth(value, 32) + 12, y + height / 2 + 10, 17, '#4A5673');
  return `<rect x="${n(x)}" y="${y}" width="${n(width)}" height="${height}" rx="8" fill="${CREAM}"/><path fill="${color}" d="M${n(x + stub)} ${y}H${n(x + 8)}a8 8 0 0 0-8 8V${y + height - 8}a8 8 0 0 0 8 8H${n(x + stub)}z"/>
<path stroke="${CREAM}" stroke-width="2" stroke-dasharray="4 5" d="M${n(x + stub)} ${y + 10}V${y + height - 8}"/><circle cx="${n(x + stub)}" cy="${y}" r="7" fill="${NIGHT}"/><circle cx="${n(x + stub)}" cy="${y + height}" r="7" fill="${NIGHT}"/>
<g transform="translate(${n(x + stub / 2 - 15)} ${y + height / 2 - 15}) scale(1.25)" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${ICONS[icon]}</g>
${words}`;
}

function journey(phone) {
  const width = phone ? 410 : 840;
  const height = phone ? 512 : 350;
  const pad = phone ? 22 : 28;
  const tickets = [
    { icon: 'pull', color: BLUE, value: fmt(pullRequests), label: `public pull request${pullRequests === 1 ? '' : 's'}` },
    { icon: 'repo', color: RED, value: fmt(repositories.totalCount), label: `original repo${repositories.totalCount === 1 ? '' : 's'}` },
    { icon: 'streak', color: VIOLET, value: `${longestStreak} day${longestStreak === 1 ? '' : 's'}`, label: 'longest streak' },
  ];
  const ticketWidth = phone ? width - 2 * pad : (width - 2 * pad - 32) / 3;
  const ticketSvg = tickets.map((t, i) =>
    phone ? ticket(pad, 22 + i * 74, ticketWidth, 62, t, false) : ticket(pad + i * (ticketWidth + 16), 26, ticketWidth, 92, t, true),
  );

  // Trains sit on top of their track with the nose at the value, so the colored track is the true length.
  const start = phone ? pad + 46 : 226;
  const end = phone ? width - pad : width - pad - 62;
  const first = phone ? 328 : 200;
  const step = phone ? 51 : 40;
  const tracks = languages.map(({ name, share }, i) => {
    const y = first + i * step;
    const reach = Math.max((end - start) * share, 2);
    const nose = start + reach;
    const train = `<path fill="#fff" d="M${n(nose - 44)} ${y - 21}h32q9 1 12 16h-44z"/><path fill="${GREEN}" d="M${n(nose - 44)} ${y - 9}h43.200l.8 4h-44z"/><path fill="${INK}" d="M${n(nose - 39)} ${y - 17}h7v5h-7zM${n(nose - 28)} ${y - 17}h7v5h-7zM${n(nose - 15)} ${y - 17}h5l3 5h-8z"/>`;
    const labels = phone
      ? text(name, pad, y - 27, 17, CREAM) + text(percent(share), width - pad, y - 27, 17, CREAM, 'end')
      : text(name, pad, y + 3, 19, CREAM) + text(percent(share), width - pad, y + 3, 19, CREAM, 'end');
    return `${labels}<path stroke="${TRACK}" stroke-width="6" stroke-linecap="round" d="M${start} ${y}H${end}"/><path class="run" stroke="${LIGHT}" stroke-width="6" d="M${start} ${y}h${n(reach)}"/>
<g class="roll" style="--from:-${n(reach)}px">${train}</g>`;
  });
  const headingY = phone ? 262 : 158;

  return image(
    width,
    height,
    'Pull requests, repositories, streak and languages',
    `${tickets.map((t) => `${t.value} ${t.label}`).join(', ')}. Languages in my public repos: ${languages.map((l) => `${l.name} ${percent(l.share)}`).join(', ')}.`,
    `.roll{animation:roll 2.6s .4s cubic-bezier(.2,.7,.2,1) both}
.run{transform-box:fill-box;transform-origin:0 50%;animation:run 2.6s .4s cubic-bezier(.2,.7,.2,1) both}
@keyframes roll{from{transform:translateX(var(--from))}}
@keyframes run{from{transform:scaleX(0)}}`,
    [
      `<rect width="${width}" height="${height}" rx="4" fill="${NIGHT}"/>`,
      ...ticketSvg,
      text('Languages in my public repos', pad, headingY, 17, MUTED),
      ...tracks,
    ],
  );
}

const files = {
  'skyline.svg': skyline({
    width: 840, height: 420, pad: 28, cols: 8, pitch: 6, pane: 4, small: 15, textBottom: 78,
    heading: [[`${fmt(total)} contributions in the past year`, 46, 29]], note: { y: 72, size: 17 },
  }),
  'skyline-phone.svg': skyline({
    width: 410, height: 400, pad: 20, cols: 4, pitch: 5.6, pane: 3.8, small: 12.5, textBottom: 92,
    heading: [[`${fmt(total)} contributions`, 42, 28], ['in the past year', 64, 17]], note: { y: 87, size: 15 },
  }),
  'journey.svg': journey(false),
  'journey-phone.svg': journey(true),
};
for (const [name, svg] of Object.entries(files)) {
  await writeFile(new URL(`../assets/${name}`, import.meta.url), svg);
}
console.log(`${total} contributions, ${pullRequests} PRs, ${repositories.totalCount} repos, ${longestStreak}-day streak`);
console.log(months.map((m) => `${m.name} ${m.count}`).join(', '));
