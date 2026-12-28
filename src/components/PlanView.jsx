import { Fragment, useState, useEffect, useMemo, useRef } from 'react';
import { sankey, sankeyLinkHorizontal, sankeyJustify } from 'd3-sankey';
import { buildFlow, monthly, bucketName, CADENCES, BUCKETS, OWE, todayNY } from '../flow';
import { fmt, fmtDate, fmtDateYear, type, Header, Field, Dot, Disclosure, Problem, Skeleton } from '../ui';

// A what-if lives only on this device. It never touches the saved plan.
const WHAT_IF = 'flip.whatif';
const readWhatIf = () => { try { return JSON.parse(localStorage.getItem(WHAT_IF)) || {}; } catch { return {}; } };

// ─── Plan: where each month's paychecks go, drawn from flow_lines ────────────
// One bar, one row per bucket. Open a row to see and edit its lines.
// The Live lines here are also the Live plan on the Spending screen.
const whole = n => (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const ORDER = { income: 0, danger: 1, give: 2, save: 3, live: 4, person: 5 };
const hue = n => n.id.split(':')[0] === 'person2' ? 'person2' : n.group;   // Mara's money keeps her color
const cadenceName = c => CADENCES.find(([k]) => k === c)?.[1] || c;

export default function PlanView({ theme, s, api, session, config, supabase, personNames: names, showToast, go, route, payNews, loadPay }) {
  const [savedLines, setLines] = useState(null);
  const trying = route.query.whatif === '1';
  const [wi, setWi] = useState(readWhatIf);          // { raise1, raise2, keep, give, save, changes: { id: row }, added: [rows] }
  const change = patch => setWi(w => { const next = typeof patch === 'function' ? patch(w) : { ...w, ...patch }; try { localStorage.setItem(WHAT_IF, JSON.stringify(next)); } catch {} return next; });
  const [error, setError] = useState(false);
  const [edit, setEdit] = useState(null);
  const [open, setOpen] = useState('');            // the bucket (or extra) that is unfolded
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setError(false);
    const { data, error: e } = await supabase.from('flow_lines').select('*').order('bucket').order('sort').order('id');
    if (e) { console.error('flow_lines', e); setError(true); return; }
    setLines((data || []).filter(l => l.bucket !== OWE));
  };
  useEffect(() => { load(); }, []);

  const nowPct = { give: Math.round(Number(config?.split_give ?? 0.2) * 1000) / 10, save: Math.round(Number(config?.split_save ?? 0.15) * 1000) / 10 };
  const pick = (v, fallback) => v === undefined || v === '' ? fallback : Number(v) || 0;
  const tryPct = { give: pick(wi.give, nowPct.give), save: pick(wi.save, nowPct.save) }, keep = pick(wi.keep, 70);
  const lines = useMemo(() => !savedLines || !trying ? savedLines : [
    ...savedLines.map(l => wi.changes?.[l.id] || l), ...(wi.added || []),
    ...[1, 2].filter(n => Number(wi[`raise${n}`])).map(n => ({ id: `raise${n}`, bucket: `income_person${n}`, name: 'Raise, after taxes', amount: Math.round(Number(wi[`raise${n}`]) * keep / 26) / 100, cadence: 'biweekly', active: true, sort: 99 })),
  ], [savedLines, trying, wi, keep]);
  const plan = trying ? { ...config, split_give: tryPct.give / 100, split_save: tryPct.save / 100 } : config;
  const flow = useMemo(() => lines ? buildFlow(lines, plan, names) : null, [lines, plan?.split_give, plan?.split_save, names.person1, names.person2]);
  const today = useMemo(() => savedLines && trying ? buildFlow(savedLines, config, names).totals : null, [savedLines, trying, config, names.person1, names.person2]);
  const colorOf = g => ({ income: theme.textMuted, danger: theme.danger, give: theme.give, save: theme.save, live: theme.live, person: theme.mat, person1: theme.mat, person2: theme.mara, accent: theme.accent, success: theme.success })[g] || theme.accent;

  const save = async (row) => {
    if (trying) {
      const r = { ...row, amount: Number(row.amount) || 0 };
      change(w => row.id && !String(row.id).startsWith('new') ? { ...w, changes: { ...w.changes, [row.id]: r } }
        : { ...w, added: [...(w.added || []).filter(x => x.id !== row.id), { ...r, id: row.id || `new${Date.now()}` }] });
      return setEdit(null);
    }
    setSaving(true);
    const r = { ...row, user_id: session.user.id, updated_at: new Date().toISOString(), amount: Number(row.amount) || 0 };
    ['next_due', 'start_date', 'end_date'].forEach(k => { if (!r[k]) r[k] = null; });
    delete r.created_at;
    const { error: e } = row.id ? await supabase.from('flow_lines').update(r).eq('id', row.id) : await supabase.from('flow_lines').insert(r);
    setSaving(false);
    if (e) return showToast(`Couldn't save. ${e.message}`);
    setEdit(null); await load(); showToast(`${row.name} saved`);
  };
  const remove = async (row) => {
    if (trying) { change(w => String(row.id).startsWith('new') ? { ...w, added: w.added.filter(x => x.id !== row.id) } : { ...w, changes: { ...w.changes, [row.id]: { ...row, active: false } } }); return setEdit(null); }
    if (!window.confirm(`Remove ${row.name}?`)) return;
    const { error: e } = await supabase.from('flow_lines').delete().eq('id', row.id);
    if (e) return showToast(`Couldn't remove it. ${e.message}`);
    setEdit(null); await load(); showToast(`${row.name} removed`);
  };
  const toggle = k => { setEdit(null); setOpen(open === k ? '' : k); };
  const newLine = (b, n) => ({ bucket: b, name: '', amount: '', cadence: b.startsWith('income') ? 'biweekly' : 'monthly', category: '', sort: n, active: true });
  // The editable lines of one bucket.
  const lineList = (b) => {
    const rows = lines.filter(l => l.bucket === b);
    const editor = (row, onDelete) => <Editor key={row.id || 'new'} row={edit} setRow={setEdit} saving={saving} onSave={() => save(edit)} onCancel={() => setEdit(null)} onDelete={onDelete} theme={theme} s={s} names={names} />;
    return <>
      {rows.map(l => edit?.id === l.id ? editor(l, () => remove(l)) : <LineRow key={l.id} l={l} theme={theme} s={s} onEdit={String(l.id).startsWith('raise') ? null : () => setEdit({ ...l })}
        onDrop={trying && !String(l.id).startsWith('raise') ? () => change(w => { const c = { ...w.changes }; if (c[l.id]) delete c[l.id]; else c[l.id] = { ...l, active: false }; return { ...w, changes: c }; }) : null} changed={!!wi.changes?.[l.id]} />)}
      {edit && !edit.id && edit.bucket === b ? editor(edit) : <div><button style={s.linkBtn} onClick={() => setEdit(newLine(b, rows.length))}>{b.startsWith('income') ? `Add to ${bucketName(b, names)}` : 'Add a line'}</button></div>}
    </>;
  };

  const t = flow?.totals;
  const pct = v => Math.round(Number(v) * 1000) / 10;
  const each = t ? Math.max(0, t.personal / 2) : 0;
  const parts = t ? [
    ['give', 'Give', t.give, `${pct(plan?.split_give ?? 0.2)}%`], ['save', 'Save', t.save, `${pct(plan?.split_save ?? 0.15)}%`],
    ['live', 'Live', t.live], ['person1', names.person1, each], ['person2', names.person2, each],
  ] : [];
  const planned = b => lines.filter(l => l.bucket === b && flow.active(l)).reduce((sum, l) => sum + monthly(l.amount, l.cadence), 0);
  const left = b => b === 'live' ? 0 : parts.find(p => p[0] === b)[2] - planned(b);

  return (
    <>
      <Header title="Plan" theme={theme} s={s} go={go} />
      {error && <Problem s={s} onRetry={load}>Couldn't load your plan.</Problem>}
      {!lines && !error && <Skeleton theme={theme} heights={[110, 330]} />}
      {t && !trying && payNews.map(n => <PayCard key={`${n.kind}${n.line_id}${n.date || ''}`} {...{ n, theme, s, api, names, showToast }} onDone={async () => { await Promise.all([load(), loadPay()]); }} />)}
      {t && trying && today && <WhatIf {...{ theme, s, names, wi, change, nowPct, keep, today, t }} onClear={() => { change(() => ({})); setEdit(null); }} onLeave={() => { setEdit(null); go('/plan', {}, { replace: true }); }} />}
      {t && <div className="cols">
        <div>
          <section style={{ marginBottom: '1.25rem' }}>
            <div style={{ color: theme.textMuted }}>{trying ? 'What if: coming in each month' : 'Coming in each month'}</div>
            <div style={{ fontSize: type.hero, fontWeight: 700, lineHeight: 1.15, fontVariantNumeric: 'tabular-nums' }}>{whole(t.income)}</div>
            {t.income > 0 && <div role="img" aria-label={parts.map(p => `${p[1]} ${whole(p[2])}`).join(', ')} style={{ display: 'flex', gap: 3, height: 20, marginTop: '0.75rem' }}>
              {parts.filter(p => p[2] > 0).map(([b, , v]) => <div key={b} style={{ flex: `${v} 1 0`, minWidth: 4, borderRadius: 5, background: colorOf(b) }} />)}
            </div>}
          </section>
          {t.income > 0 && t.personal < -0.5 && <div role="alert" style={s.error}>This plan spends {fmt(-t.personal)} more than comes in each month.</div>}
          {t.saveGap > 0.5 && <div role="alert" style={s.error}>Save is short {fmt(t.saveGap)} a month. {fmt(t.saveOut)} goes out and {fmt(t.save)} comes in.</div>}

          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            {parts.map(([b, label, amount, share]) => (
              <Fragment key={b}>
                <Disclosure theme={theme} s={s} open={open === b} onToggle={() => toggle(b)}>
                  <Dot color={colorOf(b)} /><span style={{ ...s.grow, fontWeight: 600 }}>{label}{share && <span style={{ fontWeight: 400, color: theme.textMuted, marginLeft: 8 }}>{share}</span>}</span><span style={{ ...s.num, fontWeight: 600 }}>{fmt(amount)}</span>
                </Disclosure>
                {open === b && lineList(b)}
                {open === b && left(b) > 0.5 && <div style={{ ...s.row, color: theme.textMuted }}><span style={s.grow}>{b.startsWith('person') ? 'Free to spend' : 'Not spoken for'}</span><span style={s.num}>{fmt(left(b))}</span></div>}
              </Fragment>
            ))}
          </div>
        </div>

        <div>
          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            <Disclosure theme={theme} s={s} open={open === 'pay'} onToggle={() => toggle('pay')}><span style={s.grow}>Paychecks</span></Disclosure>
            {open === 'pay' && <>{lineList('income_person1')}{lineList('income_person2')}</>}
            {!trying && <Disclosure theme={theme} s={s} open={open === 'ask'} onToggle={() => toggle('ask')}><span style={s.grow}>Describe a change</span></Disclosure>}
            {!trying && open === 'ask' && <Ask theme={theme} s={s} api={api} onChanged={load} />}
            <Disclosure theme={theme} s={s} open={open === 'map'} onToggle={() => toggle('map')}><span style={s.grow}>Full flow diagram</span></Disclosure>
            {open === 'map' && (flow.links.length ? <div style={{ margin: '0 -0.75rem', padding: '0.5rem 0' }}><Sankey flow={flow} theme={theme} colorOf={colorOf} /></div> : <p style={s.hint}>Add a paycheck to draw it.</p>)}
          </div>
          {!trying && <button onClick={() => { setEdit(null); go('/plan', { whatif: 1 }); }} style={{ ...s.secondaryBtn, width: '100%', marginBottom: '0.5rem' }}>Try a what-if</button>}
          {!trying && <button onClick={() => go('/settings')} style={s.linkBtn}>Change the Give and Save percentages</button>}
        </div>
      </div>}
    </>
  );
}

export const payHeadline = (n, label) => n.kind === 'change'
  ? `${label(n.person)}'s paycheck is ${fmt(Math.abs(n.difference))} ${n.difference > 0 ? 'more' : 'less'} than your plan`
  : `${label(n.person)} got ${fmt(n.amount)} extra on ${fmtDate(n.date)}`;

// A new paycheck amount, or something extra, and what it means for Give and Save.
function PayCard({ n, theme, s, api, names, showToast, onDone }) {
  const [busy, setBusy] = useState(false);
  const send = async (update) => {
    setBusy(true);
    try { await api('pay', { line_id: n.line_id, kind: n.kind, date: n.date, update }); if (update) showToast('Plan updated'); await onDone(); }
    catch (e) { console.error(e); showToast("That didn't save. Try again."); }
    setBusy(false);
  };
  const parts = `${fmt(n.each.give)} to Give and ${fmt(n.each.save)} to Save`;
  const change = n.kind === 'change';
  return (
    <section style={s.card}>
      <h2 style={s.title}>{payHeadline(n, p => names[p])}</h2>
      {change && <p style={{ margin: '0 0 0.5rem' }}>The last two were about {fmt(n.usual)}. Your plan says {fmt(n.before)}.</p>}
      {!change && <p style={{ margin: '0 0 0.5rem' }}>A bonus, or work paying you back{n.maybeRaise ? ', or the start of a raise. If the next paycheck matches, Flip will offer to update your plan' : ''}.</p>}
      <p style={{ ...s.hint, margin: '0 0 0.75rem' }}>{n.divided ? 'Your paycheck already splits this between accounts.' : change ? `Each paycheck should now send ${parts}. Change those transfers at your bank.` : `Keep it as is, or split it like a paycheck: ${parts}.`}</p>
      <div style={{ display: 'flex', gap: 8 }}>
        {change && <button disabled={busy} style={s.primaryBtn} onClick={() => send(true)}>Update the plan</button>}
        <button disabled={busy} style={change ? { ...s.linkBtn, margin: 0 } : s.secondaryBtn} onClick={() => send(false)}>{change ? 'Keep my plan' : 'Got it'}</button>
      </div>
    </section>
  );
}

// The dials for a what-if, and what they do to each month.
function WhatIf({ theme, s, names, wi, change, nowPct, keep, today, t, onClear, onLeave }) {
  const num = (label, key, fallback, extra) => <Field label={label} theme={theme}><input style={s.input} type="number" inputMode="decimal" min="0" value={wi[key] ?? fallback} onChange={e => change({ [key]: e.target.value })} {...extra} /></Field>;
  const rows = [['Coming in', 'income'], ['Give', 'give'], ['Save', 'save'], ['Live', 'live'], [`${names.person1} and ${names.person2}`, 'personal'], ['Save after its bills', 'spare']];
  const at = (x, k) => k === 'spare' ? x.save - x.saveOut : x[k];
  const cell = { ...s.num, textAlign: 'right', padding: '0.45rem 0 0.45rem 0.5rem' };
  return (
    <section aria-label="What if" style={{ marginBottom: '1.5rem' }}>
      <div className="cols">
        <div style={s.card}>
          <h2 style={s.title}>What if</h2>
          <div className="pair">{num(`${names.person1}'s raise, per year`, 'raise1', '', { placeholder: '0', step: '500' })}{num(`${names.person2}'s raise, per year`, 'raise2', '', { placeholder: '0', step: '500' })}</div>
          {(Number(wi.raise1) > 0 || Number(wi.raise2) > 0) && num('Kept after taxes (%), a guess', 'keep', keep, { max: 100 })}
          <div className="pair">{num('Give (%)', 'give', nowPct.give, { max: 100, step: '0.5' })}{num('Save (%)', 'save', nowPct.save, { max: 100, step: '0.5' })}</div>
          <p style={{ ...s.hint, margin: '0 0 0.75rem' }}>To drop or change a bill, open its bucket below. Your real plan stays as it is.</p>
          <div style={{ display: 'flex', gap: 8 }}><button style={s.secondaryBtn} onClick={onLeave}>Back to my plan</button><button style={{ ...s.linkBtn, margin: 0 }} onClick={onClear}>Start over</button></div>
        </div>
        <div style={s.card}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr style={{ color: theme.textMuted, fontSize: type.sm }}><th style={{ textAlign: 'left', fontWeight: 400 }}>Each month</th><th style={{ ...cell, fontWeight: 400 }}>Today</th><th style={{ ...cell, fontWeight: 400 }}>What if</th><th style={{ ...cell, fontWeight: 400 }}>Change</th></tr></thead>
            <tbody>{rows.map(([label, k]) => {
              const a = at(today, k), b = at(t, k), d = Math.round(b - a);
              return <tr key={k} style={{ borderTop: `1px solid ${theme.border}` }}><td>{label}</td><td style={{ ...cell, color: theme.textMuted }}>{whole(a)}</td><td style={{ ...cell, fontWeight: 600, color: b < -0.5 ? theme.danger : theme.text }}>{whole(b)}</td><td style={{ ...cell, color: d > 0 ? theme.success : d < 0 ? theme.warning : theme.textMuted }}>{d > 0 ? '+' : ''}{d ? whole(d) : '–'}</td></tr>;
            })}</tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

// Plain-English edits, applied by the server.
function Ask({ theme, s, api, onChanged }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setAnswer('');
    try { const j = await api('flow/prompt', { instruction: text }); setAnswer(j.summary || 'Changed.'); setText(''); await onChanged(); }
    catch (err) { console.error(err); setAnswer(/API_KEY/.test(err.message) ? "This isn't switched on yet. Edit the lines above instead." : "Couldn't make that change. Try again."); }
    setBusy(false);
  };
  return (
    <form onSubmit={submit} style={{ padding: '0.75rem 0' }}>
      <textarea aria-label="Describe a change" style={{ ...s.input, minHeight: 72, resize: 'vertical', marginBottom: 8 }} placeholder="Add a $150 monthly pledge to Give" value={text} onChange={e => setText(e.target.value)} />
      <button type="submit" style={s.primaryBtn} disabled={busy || !text.trim()}>{busy ? 'Changing…' : 'Make the change'}</button>
      {answer && <p role="status" style={s.hint}>{answer}</p>}
    </form>
  );
}

function LineRow({ l, theme, s, onEdit, onDrop, changed }) {
  const off = l.active === false || (l.end_date && l.end_date < todayNY());
  const when = [cadenceName(l.cadence), l.next_due && `next ${fmtDateYear(l.next_due)}`, l.end_date && `${off ? 'ended' : 'ends'} ${fmtDateYear(l.end_date)}`].filter(Boolean).join(', ');
  const row = (
    <button onClick={onEdit} disabled={!onEdit} aria-label={`Edit ${l.name}`} style={{ ...s.row, ...s.rowBtn, color: off ? theme.textMuted : theme.text, ...(onEdit ? {} : { cursor: 'default' }) }}>
      <div style={s.grow}>
        <div>{l.name}{l.active === false ? ' (off)' : ''}</div>
        <div style={s.hint}>{when}</div>
        {l.paid_how && <div style={s.hint}>{l.paid_how}</div>}
      </div>
      <div style={s.num}>
        <div style={{ fontWeight: 600 }}>{fmt(l.amount)}</div>
        {l.cadence !== 'monthly' && l.cadence !== 'once' && <div style={s.hint}>{fmt(monthly(l.amount, l.cadence))}/mo</div>}
      </div>
      {onEdit && <span style={{ color: theme.accent, fontSize: type.sm, fontWeight: 600 }}>Edit</span>}
    </button>
  );
  return onDrop ? <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}><div style={{ flex: 1, minWidth: 0 }}>{row}</div><button onClick={onDrop} aria-label={`${changed ? 'Undo' : 'Drop'} ${l.name}`} style={{ ...s.linkBtn, margin: 0 }}>{changed ? 'Undo' : 'Drop'}</button></div> : row;
}

function Editor({ row, setRow, saving, onSave, onCancel, onDelete, theme, s, names }) {
  const set = k => e => { const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value; setRow(r => ({ ...r, [k]: v })); };
  return (
    <form onSubmit={e => { e.preventDefault(); onSave(); }} style={{ padding: '0.75rem 0' }}>
      <Field label="Name" theme={theme}><input style={s.input} required autoFocus={!row.id} value={row.name} onChange={set('name')} /></Field>
      <div className="pair">
        <Field label="Amount" theme={theme}><input style={s.input} required type="number" step="0.01" value={row.amount} onChange={set('amount')} /></Field>
        <Field label="How often" theme={theme}><select style={s.input} value={row.cadence} onChange={set('cadence')}>{CADENCES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Bucket" theme={theme}><select style={s.input} value={row.bucket} onChange={set('bucket')}>{BUCKETS.map(b => <option key={b} value={b}>{bucketName(b, names)}</option>)}</select></Field>
        <Field label="Group on the chart" theme={theme}><input style={s.input} value={row.category || ''} onChange={set('category')} /></Field>
        <Field label="Next due" theme={theme}><input style={s.input} type="date" value={row.next_due || ''} onChange={set('next_due')} /></Field>
        <Field label="Ends on" theme={theme}><input style={s.input} type="date" value={row.end_date || ''} onChange={set('end_date')} /></Field>
      </div>
      <Field label="How it gets paid" theme={theme}><input style={s.input} value={row.paid_how || ''} onChange={set('paid_how')} /></Field>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44 }}><input type="checkbox" checked={row.active !== false} onChange={set('active')} />Count this line</label>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="submit" style={s.primaryBtn} disabled={saving}>{saving ? 'Saving…' : 'Save line'}</button>
        <button type="button" style={s.secondaryBtn} onClick={onCancel}>Cancel</button>
        {onDelete && <button type="button" style={{ ...s.linkBtn, color: theme.danger, marginLeft: 'auto' }} onClick={onDelete}>Remove</button>}
      </div>
    </form>
  );
}

function Sankey({ flow, theme, colorOf }) {
  const ref = useRef(null);
  const [w, setW] = useState(0);
  useEffect(() => { const el = ref.current; if (!el) return; const ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); setW(el.clientWidth); return () => ro.disconnect(); }, []);
  const H = Math.max(360, 36 * flow.nodes.filter(n => ORDER[n.group] !== undefined && !['give', 'save', 'live', 'person1', 'person2'].includes(n.id) && !n.id.startsWith('inc_') && n.id !== 'drawdown').length);
  const narrow = w < 480;
  const g = useMemo(() => {
    if (!w) return null;
    const sk = sankey().nodeId(d => d.id).nodeWidth(10).nodePadding(narrow ? 8 : 10).nodeAlign(sankeyJustify)
      .nodeSort((a, b) => (ORDER[a.group] - ORDER[b.group]) || (a.order - b.order))
      .linkSort((a, b) => (ORDER[a.target.group] - ORDER[b.target.group]) || (a.target.order - b.target.order))
      .extent([[narrow ? 4 : 8, 6], [w - (narrow ? 4 : 8), H - 6]]);
    return sk({ nodes: flow.nodes.map(n => ({ ...n })), links: flow.links.map(l => ({ ...l })) });
  }, [flow, w, H, narrow]);
  return (
    <div ref={ref} style={{ width: '100%', minHeight: H }}>
      {g && <svg width="100%" viewBox={`0 0 ${w} ${H}`} style={{ display: 'block' }} role="img" aria-label="Monthly money flow from paychecks to buckets to bills">
        <g fill="none">{g.links.map((l, i) => <path key={i} d={sankeyLinkHorizontal()(l)} stroke={colorOf(l.source.group === 'danger' ? 'danger' : hue(l.target))} strokeOpacity={0.28} strokeWidth={Math.max(1, l.width)} />)}</g>
        {g.nodes.map(n => {
          const last = n.x1 > w - 20;                       // end column: label sits to the left
          const stacked = narrow && !last && n.y1 - n.y0 > 30;   // on a phone, amount goes under the name so columns don't collide
          const x = last ? n.x0 - 5 : n.x1 + 5, y = (n.y0 + n.y1) / 2;
          const name = narrow && n.label.length > 18 ? `${n.label.slice(0, 16)}…` : n.label;
          return (
            <g key={n.id}>
              <title>{n.label}{n.detail ? `: ${n.detail}` : ''}, {whole(n.value)}</title>
              <rect x={n.x0} y={n.y0} width={n.x1 - n.x0} height={Math.max(2, n.y1 - n.y0)} rx={2} fill={colorOf(hue(n))} />
              <text x={x} y={stacked ? y - 7 : y} dominantBaseline="central" textAnchor={last ? 'end' : 'start'} fontSize={narrow ? 11 : 12} fill={theme.text}
                stroke={theme.cardBg} strokeWidth={3} strokeLinejoin="round" paintOrder="stroke">
                {name}{stacked ? <tspan x={x} dy={14} fill={theme.textMuted}>{whole(n.value)}</tspan> : <tspan fill={theme.textMuted}> {whole(n.value)}</tspan>}
              </text>
            </g>
          );
        })}
      </svg>}
    </div>
  );
}
