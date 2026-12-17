// "Download questions": every earlier record of a company (previous requirements in the app and rows of the
// drill-down history sheets) as one Word document. Word and Google Docs open HTML saved as .doc.
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const isUrl = (v) => /^https?:\/\/\S+$/i.test(String(v || '').trim());
const monthLabel = (m) => (m ? new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : '');
const link = (label, url) => (url ? (isUrl(url) ? `<a href="${esc(url)}">${esc(label)}</a>` : `${esc(label)}: ${esc(url)}`) : '');
const para = (text) => `<p class="pre">${esc(text).replace(/\n/g, '<br>')}</p>`;

// columns already shown in their own section, not repeated under "Other details"
const SHOWN = /^(company ?name|company|companies|date|status|company ?status|references? ?docs?|reference ?documents?|drill ?downs?|rsa|psm ?- ?remarks|remarks|hiring ?intelligence|.*question.*)$/i;

export function questionsDoc(company, past, bank = []) {
  const parts = [];
  if (bank.length) {
    // question bank: grouped by technology (the sheet's Primary Skill), then topic
    const bySkill = new Map();
    for (const q of bank) {
      const k = q.skill || 'Other';
      if (!bySkill.has(k)) bySkill.set(k, []);
      bySkill.get(k).push(q);
    }
    const ordered = [...bySkill.entries()].sort((a, b) => b[1].length - a[1].length);
    parts.push(`<h2>Questions asked in earlier interviews <span class="muted">· ${bank.length} questions</span></h2>` + ordered.map(([skill, qs]) => `
      <h3>${esc(skill)} (${qs.length})</h3>
      <ol>${qs.map((q) => `<li>${esc(q.question)}<br><span class="muted">${esc([q.topic, q.subtopic].filter(Boolean).join(' / '))}${q.round ? ` · ${esc(q.round)}` : ''}${q.date ? ` · ${esc(q.date)}` : ''}${q.difficulty ? ` · ${esc(q.difficulty.toLowerCase())}` : ''}${q.times > 1 ? ` · asked ${q.times} times` : ''}</span></li>`).join('')}</ol>`).join(''));
  }
  for (const p of past.previous) {
    parts.push(`
      <h2>${esc(monthLabel(p.month))} requirement${p.status ? ` <span class="muted">· ${esc(p.status)}</span>` : ''}</h2>
      ${p.placed ? `<p><b>Placed:</b> ${p.placed}</p>` : ''}
      ${p.drill || p.ref ? `<p>${[link('Drill-downs (questions asked)', p.drill), link('Reference document', p.ref)].filter(Boolean).join(' &nbsp;|&nbsp; ')}</p>` : ''}
      ${p.rsa ? `<h3>RSA remarks</h3>${para(p.rsa)}` : ''}`);
  }
  for (const h of past.history) {
    const other = Object.entries(h.data || {}).filter(([k, v]) => v && !SHOWN.test(k.trim()));
    parts.push(`
      <h2>${esc(h.date_text || 'Earlier')}${h.status ? ` <span class="muted">· ${esc(h.status)}</span>` : ''}</h2>
      <p class="muted">From ${esc(h.tab || 'the drill-down history sheet')}</p>
      ${h.questions ? `<h3>Questions asked</h3>${para(h.questions)}` : ''}
      ${h.drilldowns || h.ref_doc ? `<p>${[link('Drill-downs (questions asked)', h.drilldowns), link('Reference document', h.ref_doc)].filter(Boolean).join(' &nbsp;|&nbsp; ')}</p>` : ''}
      ${h.rsa ? `<h3>RSA</h3>${para(h.rsa)}` : ''}
      ${h.hiring_intel ? `<h3>Hiring intelligence</h3>${para(h.hiring_intel)}` : ''}
      ${h.remarks ? `<h3>Remarks</h3>${para(h.remarks)}` : ''}
      ${other.length ? `<h3>Other details</h3><table>${other.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${isUrl(v) ? link(v, v) : esc(v).replace(/\n/g, '<br>')}</td></tr>`).join('')}</table>` : ''}`);
  }
  const body = parts.length ? parts.join('<hr>') : '<p>No earlier records or questions for this company yet.</p>';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(company.name)} - previous questions</title>
<style>
  body { font-family: Calibri, Arial, sans-serif; font-size: 11pt; color: #17202f; }
  h1 { font-family: Georgia, serif; color: #0e1a2e; font-size: 20pt; margin: 0 0 4pt; }
  h2 { color: #1b3358; font-size: 14pt; margin: 18pt 0 4pt; }
  h3 { color: #8a6527; font-size: 11pt; margin: 10pt 0 2pt; text-transform: uppercase; letter-spacing: .5pt; }
  .muted { color: #69707e; font-weight: normal; }
  .pre { white-space: pre-wrap; }
  table { border-collapse: collapse; } th, td { border: 1px solid #e7e2d8; padding: 4pt 6pt; text-align: left; vertical-align: top; }
  th { background: #f7efe1; } hr { border: 0; border-top: 1px solid #e7e2d8; margin: 16pt 0; }
  ol { padding-left: 18pt; } li { margin: 0 0 6pt; }
</style></head><body>
<h1>${esc(company.name)}: previous questions and drill-downs</h1>
<p class="muted">${past.hiredBefore ? 'This company has hired our students before. ' : ''}${bank.length ? `${bank.length} questions from earlier interviews. ` : ''}${past.previous.length + past.history.length} other earlier record(s). Prepared by PSM Tasks on ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}.</p>
${body}
</body></html>`;
}
