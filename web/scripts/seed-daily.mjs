// Sends the next sample claim(s) to the live site the same way a visitor's browser does: one POST
// to /api/relay (the site pays the fee within its daily limit), then /api/ingest until the result
// is mirrored. Claims already checked on the current contracts are skipped, so each run moves on
// to the next unused one in the list. Needs no key and no token.
//
//   node scripts/seed-daily.mjs [site] [count]        defaults: https://outvoted.xyz 1 (count 1 or 2)
//   node scripts/seed-daily.mjs --dry                 only say which claim would be sent
//
// The list is plain general knowledge: no politics, no living private people, a mix of true,
// false and misleading statements.

const CLAIMS = [
  "Humans share about 60 percent of their DNA with bananas.",
  "The Sahara is the largest desert on Earth.",
  "Cracking your knuckles causes arthritis.",
  "Albert Einstein failed mathematics at school.",
  "A bolt of lightning is hotter than the surface of the Sun.",
  "Bats are blind.",
  "The Great Pyramid of Giza was built by slaves.",
  "Water drains in opposite directions in the northern and southern hemispheres because of the Coriolis effect.",
  "Chameleons change colour mainly to blend in with their surroundings.",
  "Sound travels faster in water than in air.",
  "Humans have only five senses.",
  "The tongue has separate zones for sweet, sour, salty and bitter tastes.",
  "Cleopatra lived closer in time to the Moon landing than to the building of the Great Pyramid.",
  "Bulls are angered by the colour red.",
  "Oxford University is older than the Aztec Empire.",
  "You lose most of your body heat through your head.",
  "A group of flamingos is called a flamboyance.",
  "Glass is a slow-moving liquid, which is why old windows are thicker at the bottom.",
  "Wombats produce cube-shaped droppings.",
  "Shaving makes hair grow back thicker.",
  "Hot water can freeze faster than cold water under some conditions.",
  "Ostriches bury their heads in the sand when they are frightened.",
  "The Eiffel Tower grows taller in summer because of thermal expansion.",
  "Sugar makes children hyperactive.",
  "There are more trees on Earth than stars in the Milky Way.",
  "Dogs see only in black and white.",
  "A day on Mercury lasts longer than its year.",
  "Carrots improve your night vision.",
  "Scotland's national animal is the unicorn.",
  "People swallow eight spiders a year in their sleep.",
  "Antarctica is the driest continent on Earth.",
  "Touching a baby bird makes its mother reject it.",
  "The human body contains enough iron to make a small nail.",
  "Mount Kilimanjaro is the tallest free-standing mountain in the world.",
  "Camels store water in their humps.",
  "Pineapples take about two years to grow.",
  "The Atlantic Ocean is saltier than the Pacific Ocean.",
  "Dropping a coin from a skyscraper can kill a person on the ground.",
  "Tomatoes are botanically a fruit.",
  "It takes seven years to digest swallowed chewing gum.",
];

const argv = process.argv.slice(2);
const dry = argv.includes("--dry");
const rest = argv.filter((a) => !a.startsWith("--"));
const site = (rest.find((a) => /^https?:\/\//.test(a)) || "https://outvoted.xyz").replace(/\/+$/, "");
const count = Math.min(2, Math.max(1, Number(rest.find((a) => /^\d+$/.test(a)) || 1)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const headers = { "content-type": "application/json", origin: site };

async function call(path, body) {
  const res = await fetch(site + path, body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers: { origin: site } });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data };
}

async function unused() {
  const out = [];
  for (const claim of CLAIMS) {
    const r = await call(`/api/find?claim=${encodeURIComponent(claim)}`);
    if (r.status !== 200) throw new Error(`find answered ${r.status}`);
    if (!r.data?.item) out.push(claim);
    if (out.length >= count) break;
    await sleep(400);
  }
  return out;
}

async function send(claim) {
  let r;
  for (let i = 0; i < 20; i++) {
    r = await call("/api/relay", { method: "check_claim", args: [claim, [], false] });
    if (r.status === 409 && r.data?.error === "in_progress") {
      await sleep(4000);
      continue;
    }
    break;
  }
  if (r.status !== 200 || !/^0x[0-9a-f]{64}$/i.test(String(r.data?.hash || ""))) {
    return { claim, ok: false, why: `relay ${r.status} ${r.data?.error || ""} ${r.data?.message || ""}`.trim() };
  }
  const hash = r.data.hash.toLowerCase();
  // The validators need a few minutes; ingest answers with the item once it is mirrored.
  for (let i = 0; i < 40; i++) {
    await sleep(15000);
    const g = await call("/api/ingest", { hash });
    const d = g.data || {};
    if (g.status === 200 && d.id) return { claim, ok: true, hash, id: d.id, kind: d.kind || "v", verdict: d.item?.verdict || d.verdict || "" };
    if (g.status === 422 || d.error === "failed") return { claim, ok: false, hash, why: d.message || "refused" };
  }
  return { claim, ok: false, hash, why: "no result after 10 minutes; the site's own cron will pick it up" };
}

const todo = await unused();
if (!todo.length) {
  console.log("Every claim in the list has been checked. Add new ones to CLAIMS in scripts/seed-daily.mjs.");
  process.exit(0);
}
if (dry) {
  console.log(`Would send to ${site}:\n` + todo.map((c) => `  - ${c}`).join("\n"));
  process.exit(0);
}
let failed = 0;
for (const claim of todo) {
  const r = await send(claim);
  if (r.ok) console.log(`OK   ${site}/${r.kind}/${r.id} ${r.verdict}  ${claim}`);
  else {
    failed++;
    console.log(`FAIL ${r.why}  ${claim}${r.hash ? `  (${site}/t/${r.hash})` : ""}`);
  }
  await sleep(12000); // stay under the relay's rate limit between sends
}
process.exit(failed ? 1 : 0);
