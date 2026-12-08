const { keyOk, norm } = require("../lib/key");
const V = "2022-06-28";
// Notion laat ongeveer 3 aanvragen per seconde toe: we werken in groepjes van 3 tegelijk.
async function inBatches(items, size, fn) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}
module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST vereist" });
  const token = process.env.NOTION_TOKEN;
  const { db, key, updates } = req.body || {};
  if (!token) return res.status(500).json({ error: "NOTION_TOKEN ontbreekt" });
  if (!keyOk(db, key)) return res.status(401).json({ error: "Geen toegang om aan te passen" });
  if (!Array.isArray(updates) || updates.length === 0 || updates.length > 60)
    return res.status(400).json({ error: "Ongeldige wijzigingen" });
  const H = { Authorization: "Bearer " + token, "Notion-Version": V, "Content-Type": "application/json" };
  try {
    for (const u of updates) {
      if (!u || !/^[0-9a-f-]{32,36}$/i.test(u.id) || !u.date || !/^\d{4}-\d{2}-\d{2}/.test(u.date.start || ""))
        return res.status(400).json({ error: "Ongeldige post of datum" });
    }
    // Controle in 1 keer: alle posts moeten bij deze kalender horen (geen aparte aanvraag per post)
    const ids = new Set();
    let cursor;
    for (let i = 0; i < 6; i++) {
      const r = await fetch("https://api.notion.com/v1/databases/" + norm(db) + "/query", {
        method: "POST", headers: H, body: JSON.stringify({ page_size: 100, start_cursor: cursor }),
      });
      const d = await r.json();
      if (!r.ok) return res.status(r.status).json({ error: d.message || "Notion-fout" });
      d.results.forEach((p) => ids.add(norm(p.id)));
      if (!d.has_more) break;
      cursor = d.next_cursor;
    }
    if (updates.some((u) => !ids.has(norm(u.id)))) return res.status(403).json({ error: "Post hoort niet bij deze kalender" });
    let failed = null;
    await inBatches(updates, 3, async (u) => {
      const date = { start: u.date.start, end: u.date.end || null, time_zone: u.date.time_zone || null };
      for (let t = 0; t < 3; t++) {
        const r = await fetch("https://api.notion.com/v1/pages/" + u.id, {
          method: "PATCH", headers: H, body: JSON.stringify({ properties: { Date: { date } } }),
        });
        if (r.ok) return;
        if (r.status === 429) { await new Promise((s) => setTimeout(s, 1000)); continue; }
        const d = await r.json().catch(() => ({}));
        failed = failed || d.message || "Notion-fout bij opslaan";
        return;
      }
      failed = failed || "Notion is even druk, probeer opnieuw";
    });
    if (failed) return res.status(500).json({ error: failed });
    return res.status(200).json({ ok: true, changed: updates.length });
  } catch (e) {
    return res.status(500).json({ error: String(e) });
  }
};
