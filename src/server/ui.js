/**
 * Minimal zero-dependency Bedrock Model headless inspector/preview HTML page.
 * Strictly uses relative URLs (/api/*, /health) so it works cleanly behind reverse proxies
 * and Arena live previews without referencing localhost or 127.0.0.1.
 */

export function renderPreviewHTML() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>bedrock-bb · Headless Bedrock Model Studio</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #171a21;
    --panel: #1f242e;
    --border: #2e3645;
    --text: #e6ecf5;
    --muted: #8f9bb3;
    --accent: #3d8bff;
    --ok: #3ad17c;
    --warn: #f0b429;
    --err: #ff6060;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
    background: var(--bg); color: var(--text); min-height: 100vh;
    display: grid; grid-template-rows: 52px 1fr;
  }
  header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 0 18px; background: var(--panel); border-bottom: 1px solid var(--border);
  }
  header h1 { font-size: 15px; margin: 0; letter-spacing: 0.2px; display: flex; gap: 10px; align-items: center; }
  .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #263248; color: #86b7ff; font-weight: 600; }
  .auth-bar { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--muted); }
  input, select, textarea, button {
    font: inherit; color: var(--text); background: #13161c; border: 1px solid var(--border);
    border-radius: 6px; padding: 6px 10px;
  }
  button { cursor: pointer; background: #243044; border-color: #324460; font-weight: 600; font-size: 12px; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button:hover { filter: brightness(1.1); }
  main { display: grid; grid-template-columns: 380px 1fr 340px; min-height: 0; }
  @media (max-width: 1024px) { main { grid-template-columns: 1fr; } }
  .pane { border-right: 1px solid var(--border); padding: 14px; display: flex; flex-direction: column; gap: 10px; overflow: auto; }
  .pane:last-child { border-right: 0; }
  .section-title { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); font-weight: 700; }
  textarea { flex: 1; min-height: 280px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.45; resize: vertical; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .preview-wrap {
    flex: 1; display: flex; align-items: center; justify-content: center;
    background: radial-gradient(circle at 50% 35%, #232936, #14171d);
    border: 1px solid var(--border); border-radius: 8px; min-height: 360px; overflow: hidden;
  }
  .preview-wrap img { max-width: 100%; max-height: 520px; image-rendering: pixelated; }
  .card { background: #141820; border: 1px solid var(--border); border-radius: 8px; padding: 10px; font-size: 12px; }
  .issue { padding: 6px 8px; border-radius: 5px; margin-top: 6px; font-size: 12px; border-left: 3px solid var(--muted); background: #1b2029; }
  .issue.error { border-color: var(--err); }
  .issue.warning { border-color: var(--warn); }
  .issue.info { border-color: var(--accent); }
  .stat-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; }
  .stat { background: #1a202c; padding: 7px 9px; border-radius: 6px; }
  .stat b { display: block; font-size: 15px; }
  .stat span { font-size: 11px; color: var(--muted); }
  .uv-img { width: 100%; max-height: 200px; object-fit: contain; image-rendering: pixelated; background: #12151b; border: 1px solid var(--border); border-radius: 6px; }
  #status { font-size: 12px; color: var(--muted); }
</style>
</head>
<body>
<header>
  <h1>bedrock-bb <span class="badge">Bedrock Only · Headless</span> <span id="engineBadge" class="badge">…</span></h1>
  <div class="auth-bar">
    <span id="status">Ready</span>
    <input id="token" type="password" placeholder="Bearer token (if enabled)" size="24" />
  </div>
</header>
<main>
  <section class="pane">
    <div class="section-title">Model JSON (Bedrock 1.12+ / Legacy / Voxel / bbmodel)</div>
    <div class="row">
      <select id="preset">
        <option value="humanoid">Preset: Humanoid Rig</option>
        <option value="sword">Preset: Sword (Attachable)</option>
        <option value="block">Preset: Custom Block</option>
        <option value="crate">Preset: Wooden Crate</option>
        <option value="empty">Preset: Empty Root</option>
      </select>
      <button id="loadPreset">Load Preset</button>
      <button id="packUv">Pack Box UV</button>
    </div>
    <textarea id="modelJson" spellcheck="false"></textarea>
    <div class="row">
      <button class="primary" id="runAll">Validate &amp; Render</button>
      <button id="exportObj">Export OBJ</button>
      <button id="exportGltf">Export glTF</button>
    </div>
  </section>
  <section class="pane">
    <div class="section-title">Headless Software 3D Render</div>
    <div class="row">
      <select id="view">
        <option value="iso">Isometric</option>
        <option value="front">Front</option>
        <option value="back">Back</option>
        <option value="right">Right</option>
        <option value="left">Left</option>
        <option value="top">Top</option>
      </select>
      <select id="mode">
        <option value="shaded">Shaded</option>
        <option value="textured">UV Textured</option>
        <option value="normals">Normals</option>
        <option value="wireframe">Wireframe</option>
      </select>
      <label style="font-size:12px;color:var(--muted)"><input id="wire" type="checkbox" checked /> Edges</label>
      <label style="font-size:12px;color:var(--muted)"><input id="grid" type="checkbox" checked /> Grid</label>
      <label style="font-size:12px;color:var(--muted)"><input id="locators" type="checkbox" /> Locators</label>
      <button id="paintDemo">Auto-Paint</button>
      <button id="sheetBtn">4-View Sheet</button>
    </div>
    <div class="preview-wrap"><img id="renderImg" alt="Bedrock 3D render preview" /></div>
    <div class="section-title">Molang Sandbox (Zero-eval AST)</div>
    <div class="row">
      <input id="molangExpr" style="flex:1" value="math.sin(q.anim_time * 90) * 30" />
      <input id="animTime" type="number" step="0.1" value="0.5" style="width:76px" />
      <button id="evalMolang">Eval</button>
    </div>
    <div class="card" id="molangOut">Result: —</div>
  </section>
  <section class="pane">
    <div class="section-title">Summary &amp; Validator</div>
    <div class="stat-grid" id="stats"></div>
    <div class="card">
      <div class="section-title" style="margin-bottom:6px">UV Template Sheet</div>
      <img id="uvImg" class="uv-img" alt="UV atlas sheet" />
    </div>
    <div class="section-title">Issues</div>
    <div id="issues" class="card">Run Validate &amp; Render to inspect.</div>
  </section>
</main>
<script>
const $ = (id) => document.getElementById(id);
function headers() {
  const h = { 'Content-Type': 'application/json' };
  const t = $('token').value.trim();
  if (t) h['Authorization'] = 'Bearer ' + t;
  return h;
}
function setStatus(msg, ok = true) {
  $('status').textContent = msg;
  $('status').style.color = ok ? '#8f9bb3' : '#ff6060';
}
async function apiJSON(url, body) {
  const res = await fetch(url, body !== undefined
    ? { method: 'POST', headers: headers(), body: JSON.stringify(body) }
    : { method: 'GET', headers: headers() });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}
async function apiBlob(url, body) {
  const res = await fetch(url, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
  if (!res.ok) {
    let msg = 'HTTP ' + res.status;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return await res.blob();
}
function parseEditor() {
  return JSON.parse($('modelJson').value);
}
async function loadPreset() {
  try {
    setStatus('Loading preset…');
    lastPaintedBase64 = null;
    const data = await apiJSON('/api/presets', { preset: $('preset').value });
    $('modelJson').value = JSON.stringify(data.geometry, null, 2);
    renderReport(data);
    await refreshRenders(data.geometry);
    setStatus('Preset ready');
  } catch (e) { setStatus(e.message, false); }
}
function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function renderReport(data) {
  const s = data.summary || {};
  const c = s.counts || {};
  $('stats').innerHTML = [
    ['Format', s.format_version || '—'],
    ['Texture', (s.texture_width || 0) + '×' + (s.texture_height || 0)],
    ['Bones', c.bones ?? 0],
    ['Cubes', c.cubes ?? 0],
    ['Locators', c.locators ?? 0],
    ['Valid', data.validation?.valid ? 'YES' : 'NO'],
  ].map(([k, v]) => '<div class="stat"><b>' + escHtml(v) + '</b><span>' + escHtml(k) + '</span></div>').join('');
  const list = data.validation?.issues || [];
  if (!list.length) {
    $('issues').innerHTML = '<span style="color:var(--ok)">0 issues detected.</span>';
  } else {
    $('issues').innerHTML = list.map((i) =>
      '<div class="issue ' + escHtml(i.severity) + '"><b>[' + escHtml(i.check) + ']</b> ' + escHtml(i.message) + '</div>'
    ).join('');
  }
}
let prevRenderUrl = null, prevUvUrl = null, lastPaintedBase64 = null;
async function refreshRenders(model) {
  const body = {
    model, width: 512, height: 512,
    view: $('view').value, mode: lastPaintedBase64 && $('mode').value === 'textured' ? 'textured' : $('mode').value,
    wireframe: $('wire').checked, grid: $('grid').checked,
    show_locators: $('locators').checked,
  };
  if (lastPaintedBase64) body.texture_base64 = lastPaintedBase64;
  const [imgBlob, uvBlob] = await Promise.all([
    apiBlob('/api/render', body),
    apiBlob('/api/texture-template', { model, scale: 4 }),
  ]);
  if (prevRenderUrl) URL.revokeObjectURL(prevRenderUrl);
  if (prevUvUrl) URL.revokeObjectURL(prevUvUrl);
  prevRenderUrl = URL.createObjectURL(imgBlob);
  prevUvUrl = URL.createObjectURL(uvBlob);
  $('renderImg').src = prevRenderUrl;
  if (!lastPaintedBase64) $('uvImg').src = prevUvUrl;
}
async function autoPaint() {
  try {
    setStatus('Painting procedural texture…');
    const model = parseEditor();
    const res = await apiJSON('/api/paint?format=json', {
      model,
      ops: [
        { type: 'material', cube: 'all', style: 'stone', base: '#6e7f91', accent: '#9ab0c7', amount: 18 },
        { type: 'auto_shade', cube: 'all', strength: 0.22, edge_highlight: true },
      ],
    });
    lastPaintedBase64 = res.png_base64;
    $('uvImg').src = 'data:image/png;base64,' + res.png_base64;
    $('mode').value = 'textured';
    await refreshRenders(model);
    setStatus('Painted (' + (res.inspect?.unique_colors || 0) + ' colors)');
  } catch (e) { setStatus(e.message, false); }
}
async function renderSheet() {
  try {
    setStatus('Rendering 4-view turnaround…');
    const model = parseEditor();
    const body = {
      model, cell_width: 256, cell_height: 256,
      views: ['iso', 'front', 'right', 'back'],
      mode: $('mode').value,
      wireframe: $('wire').checked, grid: $('grid').checked,
      show_locators: $('locators').checked,
    };
    if (lastPaintedBase64) body.texture_base64 = lastPaintedBase64;
    const blob = await apiBlob('/api/render-sheet', body);
    if (prevRenderUrl) URL.revokeObjectURL(prevRenderUrl);
    prevRenderUrl = URL.createObjectURL(blob);
    $('renderImg').src = prevRenderUrl;
    setStatus('4-view sheet rendered');
  } catch (e) { setStatus(e.message, false); }
}
async function runAll() {
  try {
    setStatus('Validating & rendering…');
    const model = parseEditor();
    const data = await apiJSON('/api/validate', { model });
    renderReport(data);
    await refreshRenders(model);
    setStatus('Rendered');
  } catch (e) { setStatus(e.message, false); }
}
async function packUv() {
  try {
    const model = parseEditor();
    const data = await apiJSON('/api/pack-uv', { model });
    $('modelJson').value = JSON.stringify(data.geometry, null, 2);
    await runAll();
    setStatus('Packed ' + data.atlas.packed_items + ' islands');
  } catch (e) { setStatus(e.message, false); }
}
async function downloadExport(target, ext) {
  try {
    const model = parseEditor();
    const blob = await apiBlob('/api/convert', { model, target });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'model.' + ext;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setStatus('Exported ' + target.toUpperCase());
  } catch (e) { setStatus(e.message, false); }
}
async function evalMolang() {
  try {
    const data = await apiJSON('/api/molang', {
      expression: $('molangExpr').value,
      env: { anim_time: Number($('animTime').value) || 0 },
    });
    $('molangOut').textContent = 'Result: ' + data.value + '  |  symbols: ' + (data.symbols.join(', ') || 'none');
  } catch (e) { $('molangOut').textContent = 'Error: ' + e.message; }
}
$('loadPreset').onclick = loadPreset;
$('runAll').onclick = runAll;
$('packUv').onclick = packUv;
$('view').onchange = runAll;
$('mode').onchange = runAll;
$('wire').onchange = runAll;
$('grid').onchange = runAll;
$('locators').onchange = runAll;
$('paintDemo').onclick = autoPaint;
$('sheetBtn').onclick = renderSheet;
$('evalMolang').onclick = evalMolang;
$('exportObj').onclick = () => downloadExport('obj', 'obj');
$('exportGltf').onclick = () => downloadExport('gltf', 'gltf');
(async () => {
  try {
    const h = await apiJSON('/health');
    $('engineBadge').textContent = h.engine + (h.auth_required ? ' · auth' : ' · open');
    if (!h.auth_required) await loadPreset();
    else setStatus('Enter Bearer token and click Load Preset');
  } catch (e) { setStatus(e.message, false); }
})();
</script>
</body>
</html>
`;
}
