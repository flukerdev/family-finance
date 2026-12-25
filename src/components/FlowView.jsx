import { Fragment, useState, useEffect, useMemo, useRef } from 'react';
import { sankey, sankeyLinkHorizontal, sankeyJustify } from 'd3-sankey';
import { buildFlow, monthly, bucketName, CADENCES, BUCKETS, todayNY } from '../flow';
import { fmt, fmtDateYear, type, Header, Field, Dot, Disclosure, Skeleton } from '../ui';

// ─── Flow: the Give/Save/Live picture, drawn from flow_lines and editable in place.
const whole = n => (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const ORDER = { income: 0, danger: 1, give: 2, save: 3, live: 4, person: 5 };
const hue = n => n.id.split(':')[0] === 'person2' ? 'person2' : n.group;   // Mara's money keeps her color
const cadenceName = c => CADENCES.find(([k]) => k === c)?.[1] || c;

export default function FlowView({ theme, s, session, config, supabase, personNames: names, authFetch, apiUrl, showToast }) {
  const [lines, setLines] = useState(null);
  const [error, setError] = useState(false);
  const [edit, setEdit] = useState(null);
  const [open, setOpen] = useState({});            // bucket -> expanded
  const [saving, setSaving] = useState(false);
  const [ask, setAsk] = useState('');
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState('');

  const load = async () => {
    setError(false);
    const { data, error: e } = await supabase.from('flow_lines').select('*').order('bucket').order('sort').order('id');
    if (e) { console.error('flow_lines', e); setError(true); return; }
    setLines(data || []);
  };
  useEffect(() => { load(); }, []);

  const flow = useMemo(() => lines ? buildFlow(lines, config, names) : null, [lines, config, names.person1, names.person2]);
  const colorOf = g => ({ income: theme.textMuted, danger: theme.danger, give: theme.give, save: theme.save, live: theme.live, person: theme.mat, person2: theme.mara, accent: theme.accent, success: theme.success })[g] || theme.accent;
  const bucketDot = b => colorOf(b.startsWith('income') ? 'income' : b === 'person1' ? 'person' : b);

  const save = async (row) => {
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
    if (!window.confirm(`Remove ${row.name}?`)) return;
    const { error: e } = await supabase.from('flow_lines').delete().eq('id', row.id);
    if (e) return showToast(`Couldn't remove it. ${e.message}`);
    setEdit(null); await load(); showToast(`${row.name} removed`);
  };
  const submitAsk = async (e) => {
    e.preventDefault();
    setAsking(true); setAnswer('');
    try {
      const r = await authFetch(`${apiUrl}/api/flow/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instruction: ask }) });
      const j = await r.json();
      if (!r.ok) setAnswer(j.error || "Couldn't make that change."); else { setAnswer(j.summary || 'Changed.'); setAsk(''); await load(); }
    } catch { setAnswer("Couldn't make that change. Try again."); } finally { setAsking(false); }
  };

  const bucketRows = (b) => {
    const rows = lines.filter(l => l.bucket === b);
    const total = rows.filter(l => l.active !== false).reduce((t, l) => t + monthly(l.amount, l.cadence), 0);
    const editor = (row, onDelete) => <Editor key={row.id || 'new'} row={edit} setRow={setEdit} saving={saving} onSave={() => save(edit)} onCancel={() => setEdit(null)} onDelete={onDelete} theme={theme} s={s} names={names} />;
    return (
      <Fragment key={b}>
        <Disclosure theme={theme} s={s} open={!!open[b]} onToggle={() => setOpen(o => ({ ...o, [b]: !o[b] }))}>
          <Dot color={bucketDot(b)} /><span style={{ ...s.grow, fontWeight: 600 }}>{bucketName(b, names)}</span><span style={s.num}>{fmt(total)}/mo</span>
        </Disclosure>
        {open[b] && rows.map(l => edit?.id === l.id ? editor(l, () => remove(l)) : <LineRow key={l.id} l={l} theme={theme} s={s} onEdit={() => setEdit({ ...l })} />)}
        {open[b] && (edit && !edit.id && edit.bucket === b ? editor(edit) : (
          <div><button style={s.linkBtn} onClick={() => setEdit({ bucket: b, name: '', amount: '', cadence: b.startsWith('income') ? 'biweekly' : 'monthly', category: '', sort: rows.length, active: true })}>Add a line</button></div>
        ))}
      </Fragment>
    );
  };

  return (
    <>
      <Header title="Flow" theme={theme} />
      {error && <div role="alert" style={{ ...s.error, display: 'flex', alignItems: 'center' }}><span style={s.grow}>Couldn't load Flow.</span><button style={s.linkBtn} onClick={load}>Try again</button></div>}
      {!lines && !error && <Skeleton theme={theme} heights={[540, 46, 46, 46]} />}
      {flow?.totals.saveGap > 0.5 && (
        <div style={{ ...s.card, borderColor: theme.danger }}>
          <div style={{ fontWeight: 600, color: theme.danger }}>Save is short {fmt(flow.totals.saveGap)} a month</div>
          <div style={s.hint}>{fmt(flow.totals.saveOut)} goes out and {fmt(flow.totals.save)} comes in.</div>
        </div>
      )}
      {flow?.links.length > 0 && <div style={{ ...s.card, padding: '0.5rem 0.25rem' }}><Sankey flow={flow} theme={theme} colorOf={colorOf} /></div>}
      {flow && flow.links.length === 0 && <p style={{ color: theme.textMuted }}>Add a paycheck to draw the flow.</p>}

      {lines && <div className="cols">
        <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>{BUCKETS.slice(0, 4).map(bucketRows)}</div>
        <div>
          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>{BUCKETS.slice(4).map(bucketRows)}</div>
          <form onSubmit={submitAsk} style={{ marginTop: '1.25rem' }}>
            <Field label="Describe a change" theme={theme}>
              <textarea style={{ ...s.input, minHeight: 72, resize: 'vertical' }} placeholder="Add a $150 monthly pledge to Give" value={ask} onChange={e => setAsk(e.target.value)} />
            </Field>
            <button type="submit" style={s.primaryBtn} disabled={asking || !ask.trim()}>{asking ? 'Changing…' : 'Make the change'}</button>
            {answer && <p role="status" style={s.hint}>{answer}</p>}
          </form>
        </div>
      </div>}
      {lines && <p style={s.hint}>Give takes {Math.round((config?.split_give ?? 0.2) * 100)}% and Save {Math.round((config?.split_save ?? 0.15) * 100)}% of each paycheck. Live is shared by take-home pay, and what's left splits evenly.</p>}
    </>
  );
}

function LineRow({ l, theme, s, onEdit }) {
  const off = l.active === false || (l.end_date && l.end_date < todayNY());
  const when = [cadenceName(l.cadence), l.next_due && `next ${fmtDateYear(l.next_due)}`, l.end_date && `${off ? 'ended' : 'ends'} ${fmtDateYear(l.end_date)}`].filter(Boolean).join(', ');
  return (
    <button onClick={onEdit} aria-label={`Edit ${l.name}`} style={{ ...s.row, ...s.rowBtn, color: off ? theme.textMuted : theme.text }}>
      <div style={s.grow}>
        <div>{l.name}{l.active === false ? ' (off)' : ''}</div>
        <div style={s.hint}>{when}</div>
        {l.paid_how && <div style={s.hint}>{l.paid_how}</div>}
      </div>
      <div style={s.num}>
        <div style={{ fontWeight: 600 }}>{fmt(l.amount)}</div>
        {l.cadence !== 'monthly' && l.cadence !== 'once' && <div style={s.hint}>{fmt(monthly(l.amount, l.cadence))}/mo</div>}
      </div>
      <span style={{ color: theme.accent, fontSize: type.sm, fontWeight: 600 }}>Edit</span>
    </button>
  );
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
