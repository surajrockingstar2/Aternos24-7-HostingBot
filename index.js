'use strict';

const mineflayer = require('mineflayer');
const { Movements, pathfinder, goals } = require('mineflayer-pathfinder');
const { GoalBlock } = goals;
const config = require('./settings.json');
// "BW26.aternos.me" style addresses: Aternos moves servers between ports, and its DNS (SRV record)
// always points at the current one. Leaving the port out lets the bot look it up on every connect.
// Only set "port" in settings.json for servers without SRV records.
const serverAddress = config.server.port ? `${config.server.ip}:${config.server.port}` : config.server.ip;
const { commandModule, invalidMovement, terrainCode, TERRAIN, seedMapUrl, COMMAND_HELP } = require('./commands');
const express = require('express');
const http = require('http');
const https = require('https');

// ============================================================
// EXPRESS SERVER - Keep Render/Aternos alive
// ============================================================
const app = express();
const PORT = process.env.PORT || 5000;

// Bot state tracking
let botState = {
  connected: false,
  lastActivity: Date.now(),
  reconnectAttempts: 0,
  startTime: Date.now(),
  errors: [],
  wasThrottled: false
};

// ============================================================
// STATUS PAGE + SETUP GUIDE
// Dark stone palette, one moss accent, a chunk map as the one rich moment.
// Design pass with unslop by @heydamir (CC BY 4.0).
// ============================================================
const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Draws a dim, blocky grass-over-dirt pattern (like a Minecraft hillside) and uses it as
// the page background, as in the Canva design. Runs in the browser; no image file needed.
const PIXEL_BACKGROUND = `<script>
  (function () {
    const block = 32, cols = 32, rows = 48, canvas = document.createElement('canvas');
    canvas.width = cols * block; canvas.height = rows * block;
    const ctx = canvas.getContext('2d');
    const grass = ['#26331c', '#2b3a1f', '#223018', '#2f4022'], dirt = ['#2a2018', '#30241a', '#251c15', '#2d2219'];
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const ground = y < 2 || (y < 4 && Math.random() < 0.35) ? grass : dirt;
      ctx.fillStyle = ground[Math.floor(Math.random() * ground.length)];
      ctx.fillRect(x * block, y * block, block, block);
    }
    document.body.style.backgroundImage = 'url(' + canvas.toDataURL() + ')';
    document.body.style.backgroundSize = (cols * block) + 'px ' + (rows * block) + 'px';
    document.body.style.backgroundRepeat = 'repeat-x'; // one grass strip at the top, plain dirt below
    document.body.style.backgroundColor = '#2a2018';
  })();
</script>`;

const PAGE_CSS = `
  @import url('https://fonts.googleapis.com/css2?family=Pixelify+Sans:wght@400;500;600&family=VT323&display=swap');
  :root {
    --bg: #141415; --deep: #0f0f10; --card: #19191b; --raised: #232325;
    --line: rgba(237, 237, 237, 0.08);
    --text: #ededed; --text-2: #a1a1a6; --muted: #85858b;
    --accent: #7cb860; --danger: #e5484d; --wait: #d9a441;
    --ease: cubic-bezier(0.22, 1, 0.36, 1);
    --pixel: 'Pixelify Sans', system-ui, sans-serif; /* Minecraft-style pixel font, from the Canva design */
    --mono: var(--pixel);
    --console: 'VT323', ui-monospace, monospace; /* pixel monospace keeps console columns aligned */
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg) fixed; color: var(--text);
    font: 400 14px/20px var(--pixel);
    -webkit-font-smoothing: antialiased;
  }
  a { color: var(--text); text-underline-offset: 3px; text-decoration-color: var(--muted); }
  a:hover { text-decoration-color: var(--text); }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .page { max-width: 1040px; margin: 0 auto; padding: 32px 24px 48px; }
  header.top { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 32px; }
  .brand { display: flex; align-items: baseline; gap: 12px; }
  .brand b { font-size: 18px; font-weight: 500; }
  .brand span { font-family: var(--mono); font-size: 12px; color: var(--muted); }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 24px; }
  .label { font-size: 13px; color: var(--muted); margin: 0 0 8px; }
  .mono { font-family: var(--mono); font-variant-numeric: tabular-nums; }
`;

const STATUS_CSS = `
  .grid { display: grid; grid-template-columns: 1fr 360px; gap: 16px; } /* map column sized so the square map matches the status card */
  .facts { display: grid; gap: 24px; align-content: start; }
  .status { display: flex; align-items: center; gap: 12px; font-size: 28px; line-height: 1; font-weight: 500; }
  /* Signature: a square status light, like a single block */
  .light { width: 12px; height: 12px; border-radius: 2px; background: var(--muted); transition: background-color 160ms var(--ease); }
  .light.on { background: var(--accent); }
  .light.wait { background: var(--wait); }
  .light.off { background: var(--danger); }
  dl { margin: 0; display: grid; grid-template-columns: 1fr 1fr; }
  dt, dd { margin: 0; padding: 12px 0; border-top: 1px solid var(--line); }
  dt { color: var(--muted); }
  .map-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 16px; }
  .map-head .label { margin: 0; }
  .map { display: grid; grid-template-columns: repeat(32, 1fr); gap: 1px; aspect-ratio: 1; }
  .map i { border-radius: 1px; background: #1e1e20; transition: background-color 300ms var(--ease); }
  /* Terrain colors: muted so the bot and players stand out */
  .t-g { --c: #55733d; } .t-d { --c: #6e5640; } .t-s { --c: #66666b; } .t-a { --c: #b7a676; }
  .t-w { --c: #3c628f; } .t-l { --c: #b5532d; } .t-o { --c: #7c6141; } .t-f { --c: #3c5e33; }
  .t-n { --c: #d3d8dd; } .t-b { --c: #8a7f73; } .t-u { --c: #1e1e20; }
  .map i[class^="t-"], .map i[class*=" t-"] { background: var(--c); }
  .map i.bot { background: var(--text); box-shadow: 0 0 0 1px var(--bg); }
  .map i.player { background: var(--wait); box-shadow: 0 0 0 1px var(--bg); }
  .legend { display: flex; flex-wrap: wrap; gap: 8px 16px; margin: 12px 0 0; padding: 0; list-style: none; font-size: 12px; color: var(--text-2); }
  .legend li { display: flex; align-items: center; gap: 8px; }
  .legend i { width: 10px; height: 10px; border-radius: 2px; background: var(--c); }
  .legend i.bot { background: var(--text); }
  .legend i.player { background: var(--wait); }
  .map-foot { display: flex; justify-content: space-between; margin-top: 12px; font-size: 12px; color: var(--muted); }
  .console { margin-top: 16px; }
  .console-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 12px; }
  .console-head .label { margin: 0; }
  .hint { font-size: 12px; color: var(--muted); }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 12px; }
  .chips button {
    height: 28px; padding: 0 10px; border-radius: 6px; border: 1px solid var(--line);
    background: var(--raised); color: var(--text-2); font: 400 13px/1 var(--pixel); box-shadow: none;
  }
  .chips button:hover { background: #2c2c2f; color: var(--text); }
  .log {
    height: 160px; overflow-y: auto; margin: 0 0 16px; padding: 12px 16px;
    background: var(--deep); border: 1px solid var(--line); border-radius: 8px;
    font: 400 18px/20px var(--console); color: var(--text-2); white-space: pre-wrap;
  }
  .log .in { color: var(--text); }
  .log .err { color: var(--danger); }
  .row { display: grid; grid-template-columns: 1fr auto; gap: 8px; }
  input {
    height: 40px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--line);
    background: var(--raised); color: var(--text); font: inherit; min-width: 0;
    transition: border-color 160ms var(--ease);
  }
  input#cmd-text { font-family: var(--console); font-size: 18px; }
  input::placeholder { color: var(--muted); }
  input:focus { border-color: rgba(237,237,237,0.24); outline: none; }
  button {
    height: 40px; padding: 0 20px; border: 0; border-radius: 8px; cursor: pointer;
    background: var(--text); color: #141415; font: 500 14px/1 var(--pixel);
    box-shadow: inset 0 1px 0 rgba(255,255,255,0.12);
    transition: background-color 160ms var(--ease), transform 120ms var(--ease);
  }
  button:hover { background: #ffffff; }
  button:active { transform: scale(0.98); }
  button:disabled { opacity: 0.6; cursor: default; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  footer { display: flex; justify-content: space-between; margin-top: 24px; font-size: 13px; color: var(--muted); }
  @media (max-width: 760px) {
    .grid { grid-template-columns: 1fr; }
    .row { grid-template-columns: 1fr; }
    .page { padding: 24px 16px 40px; }
  }
`;

function statusPage() {
  const name = escapeHtml(config.name);
  const server = escapeHtml(serverAddress);
  const owner = escapeHtml((config.commands && config.commands.owner) || 'the owner');
  const seed = config.map && /^-?\d+$/.test(String(config.map.seed)) ? String(config.map.seed) : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${name}</title>
  <style>${PAGE_CSS}${STATUS_CSS}</style>
</head>
<body>
  <main class="page">
    <header class="top">
      <div class="brand"><b>${name}</b><span>${server}</span></div>
      <a href="/tutorial">Setup guide</a>
    </header>

    <div class="grid">
      <section class="card facts" aria-labelledby="status-label">
        <div>
          <p class="label" id="status-label">Status</p>
          <div class="status"><span id="light" class="light wait" aria-hidden="true"></span><span id="status-text">Connecting</span></div>
        </div>
        <dl>
          <dt>Uptime</dt><dd class="mono" id="uptime">0h 0m 0s</dd>
          <dt>Position</dt><dd class="mono" id="coords">Unknown</dd>
          <dt>Dimension</dt><dd id="dimension">Unknown</dd>
          <dt>Health</dt><dd class="mono" id="health">Unknown</dd>
          <dt>Reconnects</dt><dd class="mono" id="reconnects">0</dd>
        </dl>
      </section>

      <section class="card" aria-labelledby="map-label">
        <div class="map-head">
          <p class="label" id="map-label">Terrain around the bot</p>
          <span class="mono hint"><span id="chunk">Waiting for position</span>${seed ? ' · <a id="seed-map" href="#" target="_blank" rel="noopener">Seed map</a>' : ''}</span>
        </div>
        <div class="map" id="map" role="img" aria-label="Map of the terrain in a 32 by 32 block area around the bot"></div>
        <div class="map-foot mono"><span>North up, 32 × 32 blocks</span><span id="local"></span></div>
        <ul class="legend" id="legend" aria-label="Map legend"></ul>
      </section>
    </div>

    <section class="card console" aria-labelledby="console-label">
      <div class="console-head">
        <p class="label" id="console-label">Console</p>
        <span class="hint">Runs as ${owner}. Try !help</span>
      </div>
      <div class="chips" id="chips" aria-label="Commands"></div>
      <pre class="log" id="log" aria-live="polite">Replies to your commands show here.</pre>
      <form class="row" id="cmd-form">
        <label class="visually-hidden" for="cmd-text">Command</label>
        <input type="text" id="cmd-text" placeholder="!where" autocomplete="off" required>
        <button type="submit" id="send">Send</button>
      </form>
    </section>

    <footer><span>Refreshes every 5 seconds</span><span class="mono" id="updated"></span></footer>
  </main>
  ${PIXEL_BACKGROUND}

  <script>
    const $ = id => document.getElementById(id);
    const map = $('map');
    for (let i = 0; i < 32 * 32; i++) map.appendChild(document.createElement('i'));
    const cells = map.children;

    function legendItem(className, label) {
      const li = document.createElement('li');
      const swatch = document.createElement('i');
      swatch.className = className;
      li.append(swatch, label);
      return li;
    }

    async function updateMap() {
      const r = await fetch('/map');
      if (!r.ok) return;
      const data = await r.json();
      const seen = new Set();
      data.rows.forEach((row, z) => [...row].forEach((code, x) => {
        cells[z * data.size + x].className = 't-' + code;
        seen.add(code);
      }));
      cells[data.bot.z * data.size + data.bot.x].className = 'bot';
      data.players.forEach(p => { cells[p.z * data.size + p.x].className = 'player'; });

      const legend = $('legend');
      legend.replaceChildren(legendItem('bot', 'Bot'));
      if (data.players.length) legend.append(legendItem('player', data.players.map(p => p.name).join(', ')));
      Object.entries(data.legend).forEach(([code, label]) => { if (seen.has(code)) legend.append(legendItem('t-' + code, label)); });
    }

    function uptime(s) {
      return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm ' + (s % 60) + 's';
    }

    function setStatus(kind, text) {
      $('light').className = 'light ' + kind;
      $('status-text').innerText = text;
    }

    async function update() {
      try {
        const data = await (await fetch('/health')).json();
        if (data.status === 'connected') setStatus('on', 'Online');
        else setStatus('wait', 'Reconnecting');
        $('uptime').innerText = uptime(data.uptime);
        $('reconnects').innerText = data.reconnectAttempts;
        $('dimension').innerText = data.dimension ? data.dimension.replace('minecraft:', '').replace(/_/g, ' ') : 'Unknown';
        $('health').innerText = data.health == null ? 'Unknown' : Math.round(data.health) + ' / 20, food ' + data.food + ' / 20';
        if (data.coords) {
          const x = Math.floor(data.coords.x), y = Math.floor(data.coords.y), z = Math.floor(data.coords.z);
          $('coords').innerText = x + ', ' + y + ', ' + z;
          $('chunk').innerText = 'Chunk ' + Math.floor(x / 16) + ', ' + Math.floor(z / 16);
          $('local').innerText = 'Centre ' + x + ', ' + z;
          if (data.seedMap && $('seed-map')) $('seed-map').href = data.seedMap;
        }
        if (data.status === 'connected') await updateMap();
        $('updated').innerText = 'Updated ' + new Date().toLocaleTimeString();
      } catch (e) {
        setStatus('off', 'Page offline');
      }
    }
    setInterval(update, 5000);
    update();

    // One button per command: fills the command box (with its usage as a template if it takes
    // arguments) so you can edit and send it.
    fetch('/commands').then(r => r.json()).then(list => list.forEach(c => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = '!' + c.name;
      b.title = c.usage + ' - ' + c.description;
      b.addEventListener('click', () => {
        const input = $('cmd-text');
        input.value = c.usage.replace(/ \\[.*$/, ''); // drop optional [parts]
        input.focus();
        if (c.usage.includes('<')) input.setSelectionRange(input.value.indexOf('<'), input.value.length);
      });
      $('chips').appendChild(b);
    }));

    const log = $('log');
    let fresh = true;
    function write(text, kind) {
      if (fresh) { log.textContent = ''; fresh = false; }
      const line = document.createElement('div');
      if (kind) line.className = kind;
      line.textContent = text;
      log.appendChild(line);
      log.scrollTop = log.scrollHeight;
    }

    $('cmd-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const command = $('cmd-text').value.trim();
      write('> ' + command, 'in');
      $('send').disabled = true;
      try {
        const r = await fetch('/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command })
        });
        const data = await r.json();
        if (data.error) write(data.error, 'err');
        else if (data.replies.length) data.replies.forEach(reply => write(reply));
        else write('Sent. The bot will answer in game chat.');
        if (!data.error) $('cmd-text').value = '';
      } catch (e) {
        write('Could not reach the bot.', 'err');
      } finally {
        $('send').disabled = false;
        $('cmd-text').focus();
      }
    });
  </script>
</body>
</html>`;
}

const GUIDE_CSS = `
  .guide { max-width: 720px; }
  h1 { font-size: 28px; line-height: 1.15; font-weight: 500; margin: 0 0 8px; }
  .lede { color: var(--text-2); margin: 0 0 32px; }
  ol.steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 16px; counter-reset: step; }
  ol.steps > li { counter-increment: step; }
  h2 { display: flex; align-items: center; gap: 12px; font-size: 16px; font-weight: 500; margin: 0 0 12px; }
  h2::before {
    content: counter(step); display: inline-grid; place-items: center; width: 24px; height: 24px;
    border-radius: 4px; background: var(--raised); font: 500 12px/1 var(--mono); color: var(--text-2);
  }
  .card ol, .card ul { margin: 0; padding-left: 20px; color: var(--text-2); display: grid; gap: 8px; }
  .card li strong { color: var(--text); font-weight: 500; }
  code {
    font: 400 13px/1 var(--mono); background: var(--raised); color: var(--text);
    border: 1px solid var(--line); border-radius: 4px; padding: 2px 6px;
  }
`;

function guidePage() {
  const name = escapeHtml(config.name);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${name} setup guide</title>
  <style>${PAGE_CSS}${GUIDE_CSS}</style>
</head>
<body>
  <main class="page guide">
    <header class="top">
      <div class="brand"><b>${name}</b><span>Setup guide</span></div>
      <a href="/">Back to status</a>
    </header>
    <h1>Set up the bot</h1>
    <p class="lede">Three steps: prepare the Aternos server, put the code on GitHub, then host it on Render.</p>
    <ol class="steps">
      <li class="card">
        <h2>Configure Aternos</h2>
        <ol>
          <li>Open <strong>Aternos</strong></li>
          <li>Install <strong>Paper</strong> as the server software</li>
          <li>Turn on <strong>Cracked</strong> mode</li>
          <li>Install the plugins <code>ViaVersion</code>, <code>ViaBackwards</code> and <code>ViaRewind</code></li>
        </ol>
      </li>
      <li class="card">
        <h2>Put the code on GitHub</h2>
        <ol>
          <li>Download this code as a ZIP and extract it</li>
          <li>Set your server address and port in <code>settings.json</code></li>
          <li>Upload all files to a new <strong>GitHub repository</strong></li>
        </ol>
      </li>
      <li class="card">
        <h2>Host it on Render</h2>
        <ol>
          <li>Create a Web Service on <a href="https://render.com" target="_blank" rel="noopener">render.com</a></li>
          <li>Connect your GitHub repository</li>
          <li>Build command <code>npm install</code>, start command <code>npm start</code></li>
          <li>The bot pings its own page every 10 minutes so the free plan doesn't put it to sleep</li>
        </ol>
      </li>
    </ol>
  </main>
  ${PIXEL_BACKGROUND}
</body>
</html>`;
}

app.get('/', (req, res) => res.send(statusPage()));
app.get('/tutorial', (req, res) => res.send(guidePage()));

app.get('/health', (req, res) => {
  res.json({
    status: botState.connected ? 'connected' : 'disconnected',
    uptime: Math.floor((Date.now() - botState.startTime) / 1000),
    coords: (bot && bot.entity) ? bot.entity.position : null,
    dimension: (bot && bot.game) ? bot.game.dimension : null,
    health: (bot && botState.connected) ? bot.health : null,
    food: (bot && botState.connected) ? bot.food : null,
    seedMap: (config.map && bot && bot.entity)
      ? seedMapUrl(config.map.seed, bot.entity.position.x, bot.entity.position.z, bot.game && bot.game.dimension)
      : null,
    lastActivity: botState.lastActivity,
    reconnectAttempts: botState.reconnectAttempts,
    memoryUsage: process.memoryUsage().heapUsed / 1024 / 1024
  });
});

app.get('/ping', (req, res) => res.send('pong'));

// Every command with its usage and description, for the status page's command buttons.
app.get('/commands', (req, res) => res.json(Object.entries(COMMAND_HELP).map(([name, [usage, description]]) => ({ name, usage, description }))));

// Terrain around the bot for the status-page map: the top block of each column in a
// MAP_SIZE x MAP_SIZE square centred on the bot, plus nearby players.
const MAP_SIZE = 32;
app.get('/map', (req, res) => {
  if (!bot || !bot.entity || !botState.connected) return res.status(503).json({ error: 'not connected' });
  const center = bot.entity.position.floored();
  const minX = center.x - MAP_SIZE / 2, minZ = center.z - MAP_SIZE / 2;
  const top = (x, z) => {
    for (let dy = 20; dy >= -40; dy--) {
      const block = bot.blockAt(center.offset(x - center.x, dy, z - center.z));
      if (!block) return 'u'; // chunk not loaded
      const code = terrainCode(block);
      if (code) return code;
    }
    return 'u';
  };
  const rows = [];
  for (let z = minZ; z < minZ + MAP_SIZE; z++) {
    let row = '';
    for (let x = minX; x < minX + MAP_SIZE; x++) row += top(x, z);
    rows.push(row);
  }
  const players = Object.values(bot.players)
    .filter(p => p.entity && p.username !== bot.username)
    .map(p => ({ name: p.username, x: Math.floor(p.entity.position.x) - minX, z: Math.floor(p.entity.position.z) - minZ }))
    .filter(p => p.x >= 0 && p.x < MAP_SIZE && p.z >= 0 && p.z < MAP_SIZE);
  res.json({ size: MAP_SIZE, minX, minZ, rows, bot: { x: center.x - minX, z: center.z - minZ }, players, legend: TERRAIN });
});

// Web command box: runs owner commands (e.g. !follow) from the status page.
// No password, by the owner's choice: anyone who can open the page can send commands.
app.post('/command', express.json({ limit: '1kb' }), async (req, res) => {
  const text = String((req.body && req.body.command) || '').trim();
  if (!commandsApi || !botState.connected) return res.status(503).json({ error: 'The bot is not connected to the server.' });
  const sentAt = Date.now();
  if (!commandsApi.run(text.startsWith('!') ? text : '!' + text)) {
    return res.status(400).json({ error: `Unknown command: ${text}` });
  }
  await new Promise(resolve => setTimeout(resolve, 1500)); // give quick commands time to answer
  res.json({ replies: commandsApi ? commandsApi.repliesSince(sentAt) : [] });
});

// FIX: handle port conflict gracefully - try next port if taken
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`[Server] HTTP server started on port ${server.address().port} `);
});
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    const fallbackPort = PORT + 1;
    console.log(`[Server] Port ${PORT} in use - trying port ${fallbackPort} `);
    server.listen(fallbackPort, '0.0.0.0');
  } else {
    console.log(`[Server] HTTP server error: ${err.message} `);
  }
});

// FIX: only one definition of formatUptime
function formatUptime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}h ${m}m ${s} s`;
}

// ============================================================
// SELF-PING - Prevent Render from sleeping
// FIX: only ping if RENDER_EXTERNAL_URL is set (skip useless localhost ping)
// ============================================================
const SELF_PING_INTERVAL = 10 * 60 * 1000;

function startSelfPing() {
  const renderUrl = process.env.RENDER_EXTERNAL_URL;
  if (!renderUrl) {
    console.log('[KeepAlive] No RENDER_EXTERNAL_URL set - self-ping disabled (running locally)');
    return;
  }
  setInterval(() => {
    const protocol = renderUrl.startsWith('https') ? https : http;
    protocol.get(`${renderUrl}/ping`, (res) => {
      // Silent success
    }).on('error', (err) => {
      console.log(`[KeepAlive] Self-ping failed: ${err.message}`);
    });
  }, SELF_PING_INTERVAL);
  console.log('[KeepAlive] Self-ping system started (every 10 min)');
}

startSelfPing();

// ============================================================
// MEMORY MONITORING
// ============================================================
setInterval(() => {
  const mem = process.memoryUsage();
  const heapMB = (mem.heapUsed / 1024 / 1024).toFixed(2);
  console.log(`[Memory] Heap: ${heapMB} MB`);
  if (bot && botState.connected) logWhereConnected();
}, 5 * 60 * 1000);

// ============================================================
// BOT CREATION WITH RECONNECTION LOGIC
// ============================================================
// ============================================================
// RECONNECTION & TIMEOUT MANAGEMENT
// ============================================================
// !sethome / !home: saved to home.json so it survives reconnects and restarts. Render's free
// plan wipes files on redeploy, so settings.json "home": {x, y, z, dimension} is the fallback.
const HOME_FILE = require('path').join(__dirname, 'home.json');
const homeStore = {
  get() {
    try { return JSON.parse(require('fs').readFileSync(HOME_FILE, 'utf8')); } catch (e) { return config.home || null; }
  },
  set(home) {
    try { require('fs').writeFileSync(HOME_FILE, JSON.stringify(home)); } catch (e) { console.log('[Home] Could not save home:', e.message); }
  }
};

let bot = null;
let commandsApi = null; // set while owner chat commands are enabled; isBusy() pauses AFK movement
let activeIntervals = [];
let reconnectTimeoutId = null;
let connectionTimeoutId = null;
let isReconnecting = false;

function clearBotTimeouts() {
  if (reconnectTimeoutId) {
    clearTimeout(reconnectTimeoutId);
    reconnectTimeoutId = null;
  }
  if (connectionTimeoutId) {
    clearTimeout(connectionTimeoutId);
    connectionTimeoutId = null;
  }
}

// FIX: Discord rate limiting - track last send time
let lastDiscordSend = 0;
const DISCORD_RATE_LIMIT_MS = 5000; // min 5s between webhook calls

function clearAllIntervals() {
  console.log(`[Cleanup] Clearing ${activeIntervals.length} intervals`);
  activeIntervals.forEach(id => clearInterval(id));
  activeIntervals = [];
}

function addInterval(callback, delay) {
  const id = setInterval(callback, delay);
  activeIntervals.push(id);
  return id;
}

function getReconnectDelay() {
  if (botState.wasThrottled) {
    botState.wasThrottled = false;
    const throttleDelay = 60000 + Math.floor(Math.random() * 60000);
    console.log(`[Bot] Throttle detected - using extended delay: ${throttleDelay / 1000}s`);
    return throttleDelay;
  }

  // FIX: read auto-reconnect-delay from settings as base delay
  const baseDelay = config.utils['auto-reconnect-delay'] || 3000;
  const maxDelay = config.utils['max-reconnect-delay'] || 30000;
  const delay = Math.min(baseDelay * Math.pow(2, botState.reconnectAttempts), maxDelay);
  const jitter = Math.floor(Math.random() * 2000);
  return delay + jitter;
}

function createBot() {
  if (isReconnecting) {
    console.log('[Bot] Already reconnecting, skipping...');
    return;
  }

  // Cleanup previous bot properly to avoid ghost bots
  if (bot) {
    clearAllIntervals();
    try {
      bot.removeAllListeners();
      bot.end();
    } catch (e) {
      console.log('[Cleanup] Error ending previous bot:', e.message);
    }
    bot = null;
  }

  console.log(`[Bot] Creating bot instance...`);
  console.log(`[Bot] Connecting to ${serverAddress}${config.server.port ? '' : ' (port looked up from DNS)'}`);

  try {
    // FIX: use version:false to auto-detect server version so the bot can join any server.
    // If the user explicitly sets a version in settings.json it is still respected.
    const botVersion = config.server.version && config.server.version.trim() !== '' ? config.server.version : false;
    bot = mineflayer.createBot({
      username: config['bot-account'].username,
      password: config['bot-account'].password || undefined,
      auth: config['bot-account'].type,
      host: config.server.ip,
      port: config.server.port || 25565, // 25565 = "not set": minecraft-protocol then looks up the SRV record
      version: botVersion,
      hideErrors: false,
      checkTimeoutInterval: 60000 // notice a dead connection (e.g. Aternos restarted) within a minute, then reconnect
    });

    bot.loadPlugin(pathfinder);
    guardMovementPackets(bot);

    // FIX: connection timeout - end the old bot before reconnecting to avoid ghost bots
    clearBotTimeouts();
    connectionTimeoutId = setTimeout(() => {
      if (!botState.connected) {
        console.log('[Bot] Connection timeout - no spawn received');
        try {
          bot.removeAllListeners();
          bot.end();
        } catch (e) { /* ignore */ }
        bot = null;
        scheduleReconnect();
      }
    }, 150000); // 150s - Aternos servers can take 90-120s to finish spawning a player

    // FIX: guard against spawn firing twice (can happen on some servers)
    let spawnHandled = false;

    bot.once('spawn', () => {
      if (spawnHandled) return;
      spawnHandled = true;

      clearBotTimeouts();
      botState.connected = true;
      botState.lastActivity = Date.now();
      // Only treat the connection as healthy (and reset the retry delay) after a minute online.
      // If the server kicks the bot right after joining, the delay keeps growing instead of the
      // bot rejoining every few seconds.
      const thisBot = bot;
      setTimeout(() => {
        if (bot === thisBot && botState.connected) botState.reconnectAttempts = 0;
      }, 60000);
      isReconnecting = false;

      console.log(`[Bot] [+] Successfully spawned on server! (Version: ${bot.version})`);
      logWhereConnected();
      if (config.discord && config.discord.events && config.discord.events.connect) {
        sendDiscordWebhook(`[+] **Connected** to \`${config.server.ip}\``, 0x4ade80);
      }

      // FIX: use bot.version (auto-detected) instead of config value so minecraft-data always matches
      const mcData = require('minecraft-data')(bot.version);
      const defaultMove = new Movements(bot, mcData);
      defaultMove.allowFreeMotion = false;
      defaultMove.canDig = false;
      defaultMove.liquidCost = 1000;
      defaultMove.fallDamageCost = 1000;

      initializeModules(bot, mcData, defaultMove);

      // Attempt creative mode (only works if bot has OP and enabled in settings)
      setTimeout(() => {
        if (bot && botState.connected && config.server['try-creative']) {
          bot.chat('/gamemode creative');
          console.log('[INFO] Attempted to set creative mode (requires OP)');
        }
      }, 3000);

      bot.on('messagestr', (message) => {
        if (
          message.includes('commands.gamemode.success.self') ||
          message.includes('Set own game mode to Creative Mode')
        ) {
          console.log('[INFO] Bot is now in Creative Mode.');
        }
      });
    });

    // FIX: 'kicked' fires before 'end'. Remove the scheduleReconnect from 'kicked'
    // so that 'end' is the single source of reconnect truth, preventing double-trigger.
    bot.on('kicked', (reason) => {
      // FIX: stringify reason if it's an object to make it readable in logs
      const kickReason = typeof reason === 'object' ? JSON.stringify(reason) : reason;
      console.log(`[Bot] Kicked: ${kickReason}`);
      botState.connected = false;
      botState.errors.push({ type: 'kicked', reason: kickReason, time: Date.now() });
      clearAllIntervals();

      const reasonStr = String(kickReason).toLowerCase();
      if (reasonStr.includes('throttl') || reasonStr.includes('wait before reconnect') || reasonStr.includes('too fast')) {
        console.log('[Bot] Throttle kick detected - will use extended reconnect delay');
        botState.wasThrottled = true;
      }

      if (config.discord && config.discord.events && config.discord.events.disconnect) {
        sendDiscordWebhook(`[!] **Kicked**: ${kickReason}`, 0xff0000);
      }
      // NOTE: do NOT call scheduleReconnect() here - 'end' will fire right after 'kicked' and handle it
    });

    // FIX: 'end' is the single reconnect trigger
    bot.on('end', (reason) => {
      console.log(`[Bot] Disconnected: ${reason || 'Unknown reason'}`);
      botState.connected = false;
      clearAllIntervals();
      spawnHandled = false; // reset for next connection

      if (config.discord && config.discord.events && config.discord.events.disconnect && reason !== 'Periodic Rejoin') {
        sendDiscordWebhook(`[-] **Disconnected**: ${reason || 'Unknown'}`, 0xf87171);
      }

      if (config.utils['auto-reconnect']) {
        scheduleReconnect();
      }
    });

    bot.on('error', (err) => {
      const msg = err.message || '';
      console.log(`[Bot] Error: ${msg}`);
      botState.errors.push({ type: 'error', message: msg, time: Date.now() });
      // Don't reconnect on error - let 'end' event handle it
    });

  } catch (err) {
    console.log(`[Bot] Failed to create bot: ${err.message}`);
    scheduleReconnect();
  }
}

// Servers kick with "invalid_player_movement" when a movement packet holds a value
// that isn't a finite number or is outside the world (30 million blocks). Drop such a
// packet instead of sending it, and log the first one per connection to find the cause.
const MOVEMENT_PACKETS = new Set(['position', 'position_look', 'look']);
function guardMovementPackets(bot) {
  const write = bot._client.write.bind(bot._client);
  let logged = false;
  bot._client.write = (name, packet) => {
    const problem = MOVEMENT_PACKETS.has(name) && packet && invalidMovement(packet);
    if (problem) {
      if (!logged) {
        logged = true;
        console.log(`[Movement] Dropped ${name} packet (${problem}): ${JSON.stringify(packet)}`);
      }
      return;
    }
    return write(name, packet);
  };
}

// Which server the bot actually reached (after the DNS port lookup) and who is on it, so the
// logs show at a glance whether it is on the right server.
function logWhereConnected() {
  try {
    const socket = bot._client.socket;
    const players = Object.keys(bot.players).filter(name => name !== bot.username);
    const pos = bot.entity ? bot.entity.position.floored() : null;
    const where = pos ? `${pos.x}, ${pos.y}, ${pos.z} in ${String(bot.game.dimension).replace('minecraft:', '')}` : 'unknown position';
    console.log(`[Status] ${bot.username} on ${socket.remoteAddress}:${socket.remotePort} at ${where} (${bot.game.gameMode}), players online: ${players.join(', ') || 'none'}`);
  } catch (e) { /* not connected */ }
}

function scheduleReconnect() {
  clearBotTimeouts();

  // FIX: don't stack reconnect if already waiting
  if (isReconnecting) {
    console.log('[Bot] Reconnect already scheduled, skipping duplicate.');
    return;
  }

  isReconnecting = true;
  botState.reconnectAttempts++;

  const delay = getReconnectDelay();
  console.log(`[Bot] Reconnecting in ${delay / 1000}s (attempt #${botState.reconnectAttempts})`);

  reconnectTimeoutId = setTimeout(() => {
    reconnectTimeoutId = null;
    isReconnecting = false;
    createBot();
  }, delay);
}

// ============================================================
// MODULE INITIALIZATION
// ============================================================
function initializeModules(bot, mcData, defaultMove) {
  console.log('[Modules] Initializing all modules...');

  // ---------- OWNER CHAT COMMANDS ----------
  // Loaded first so the AFK movement below can pause while the owner has the bot busy.
  commandsApi = null;
  if (config.commands && config.commands.enabled) {
    if (config.commands.owner) {
      commandsApi = commandModule(bot, {
        owner: config.commands.owner,
        autoEat: config.combat && config.combat['auto-eat'],
        addInterval,
        homeStore
      });
    } else {
      console.log('[Commands] Set commands.owner in settings.json to your Minecraft username to enable chat commands');
    }
  }

  // ---------- AUTO AUTH (AuthMe and similar login plugins) ----------
  // The password comes from the AUTH_PASSWORD environment variable (Render > Environment),
  // so it never sits in this public repo. settings.json's password is only a local fallback.
  const authPassword = process.env.AUTH_PASSWORD || (config.utils['auto-auth'] && config.utils['auto-auth'].password);
  if (config.utils['auto-auth'] && config.utils['auto-auth'].enabled && !authPassword) {
    console.log('[Auth] Auto-login is on but no password is set: add AUTH_PASSWORD in Render');
  } else if (config.utils['auto-auth'] && config.utils['auto-auth'].enabled) {
    let loggedIn = false;
    let lastSent = 0;

    const send = (type) => {
      if (loggedIn || !bot || !botState.connected || Date.now() - lastSent < 5000) return;
      lastSent = Date.now();
      bot.chat(type === 'register' ? `/register ${authPassword} ${authPassword}` : `/login ${authPassword}`);
      console.log(`[Auth] Sent /${type}`);
    };

    bot.on('messagestr', (message, position) => {
      if (loggedIn || position === 'chat') return; // only the server's own messages, never player chat
      const msg = message.toLowerCase();
      if (msg.includes('successful') || msg.includes('already logged in')) {
        loggedIn = true;
        console.log('[Auth] Logged in');
      } else if (msg.includes('/register') || msg.includes('지정된 비밀번호')) {
        send('register'); // AuthMe repeats its prompt every few seconds, so this retries until it works
      } else if (msg.includes('/login') || msg.includes('로그인')) {
        send('login');
      }
    });

    // Failsafe: if no prompt arrived in 10s (e.g. it came before this listener), try logging in
    setTimeout(() => { if (!loggedIn && lastSent === 0) send('login'); }, 10000);
  }

  // ---------- CHAT MESSAGES ----------
  if (config.utils['chat-messages'] && config.utils['chat-messages'].enabled) {
    const messages = config.utils['chat-messages'].messages;
    if (config.utils['chat-messages'].repeat) {
      let i = 0;
      addInterval(() => {
        if (bot && botState.connected) {
          bot.chat(messages[i]);
          botState.lastActivity = Date.now();
          i = (i + 1) % messages.length;
        }
      }, config.utils['chat-messages']['repeat-delay'] * 1000);
    } else {
      messages.forEach((msg, idx) => {
        setTimeout(() => { if (bot && botState.connected) bot.chat(msg); }, idx * 1000);
      });
    }
  }

  // ---------- MOVE TO POSITION ----------
  // FIX: only use position goal if circle-walk is NOT enabled (they fight over pathfinder)
  if (config.position && config.position.enabled && !(config.movement && config.movement['circle-walk'] && config.movement['circle-walk'].enabled)) {
    bot.pathfinder.setMovements(defaultMove);
    bot.pathfinder.setGoal(new GoalBlock(config.position.x, config.position.y, config.position.z));
    console.log('[Position] Navigating to configured position...');
  }

  // ---------- ANTI-AFK ----------
  if (config.utils['anti-afk'] && config.utils['anti-afk'].enabled) {
    // Arm swinging
    addInterval(() => {
      if (!bot || !botState.connected) return;
      try { bot.swingArm(); } catch (e) { }
    }, 10000 + Math.floor(Math.random() * 50000));

    // Hotbar cycling
    addInterval(() => {
      if (!bot || !botState.connected) return;
      try {
        const slot = Math.floor(Math.random() * 9);
        bot.setQuickBarSlot(slot);
      } catch (e) { }
    }, 30000 + Math.floor(Math.random() * 90000));

    // Teabagging
    addInterval(() => {
      if (!bot || !botState.connected || typeof bot.setControlState !== 'function') return;
      if (Math.random() > 0.9) {
        let count = 2 + Math.floor(Math.random() * 4);
        const doTeabag = () => {
          if (count <= 0 || !bot || typeof bot.setControlState !== 'function') return;
          try {
            bot.setControlState('sneak', true);
            setTimeout(() => {
              if (bot && typeof bot.setControlState === 'function') bot.setControlState('sneak', false);
              count--;
              setTimeout(doTeabag, 150);
            }, 150);
          } catch (e) { }
        };
        doTeabag();
      }
    }, 120000 + Math.floor(Math.random() * 180000));

    // FIX: micro-walk only when circle-walk is NOT running, to avoid interrupting pathfinder
    if (!(config.movement && config.movement['circle-walk'] && config.movement['circle-walk'].enabled)) {
      addInterval(() => {
        if (!bot || !botState.connected || typeof bot.setControlState !== 'function') return;
        if (commandsApi && commandsApi.isBusy()) return;
        try {
          const yaw = Math.random() * Math.PI * 2;
          bot.look(yaw, 0, true);
          bot.setControlState('forward', true);
          setTimeout(() => {
            if (bot && typeof bot.setControlState === 'function') bot.setControlState('forward', false);
          }, 500 + Math.floor(Math.random() * 1500));
          botState.lastActivity = Date.now();
        } catch (e) {
          console.log('[AntiAFK] Walk error:', e.message);
        }
      }, 120000 + Math.floor(Math.random() * 360000));
    }

    if (config.utils['anti-afk'].sneak) {
      try {
        if (typeof bot.setControlState === 'function') bot.setControlState('sneak', true);
      } catch (e) { }
    }
  }

  // ---------- MOVEMENT MODULES ----------
  // FIX: check top-level movement.enabled flag
  if (config.movement && config.movement.enabled !== false) {
    // FIX: circle-walk and random-jump both jump - only run one jumping mechanism
    // random-jump is skipped if anti-afk jump is handled elsewhere; we only use random-jump here
    if (config.movement['circle-walk'] && config.movement['circle-walk'].enabled) {
      startCircleWalk(bot, defaultMove);
    }
    // FIX: only run random-jump if circle-walk is NOT running (circle-walk also keeps bot moving)
    if (config.movement['random-jump'] && config.movement['random-jump'].enabled && !(config.movement['circle-walk'] && config.movement['circle-walk'].enabled)) {
      startRandomJump(bot);
    }
    if (config.movement['look-around'] && config.movement['look-around'].enabled) {
      startLookAround(bot);
    }
  }

  // ---------- CUSTOM MODULES ----------
  // FIX: avoidMobs AND combatModule conflict - if combat is enabled, don't run avoidMobs at the same time
  if (config.modules.avoidMobs && !config.modules.combat) {
    avoidMobs(bot);
  }
  if (config.modules.combat) {
    combatModule(bot, mcData);
  }
  if (config.modules.beds) {
    bedModule(bot, mcData);
  }
  if (config.modules.chat) {
    chatModule(bot);
  }

  console.log('[Modules] All modules initialized!');
}

// ============================================================
// MOVEMENT HELPERS
// ============================================================
function startCircleWalk(bot, defaultMove) {
  const radius = config.movement['circle-walk'].radius;
  let angle = 0;
  let lastPathTime = 0;

  addInterval(() => {
    if (!bot || !botState.connected) return;
    if (commandsApi && commandsApi.isBusy()) return;
    const now = Date.now();
    if (now - lastPathTime < 2000) return;
    lastPathTime = now;
    try {
      const x = bot.entity.position.x + Math.cos(angle) * radius;
      const z = bot.entity.position.z + Math.sin(angle) * radius;
      bot.pathfinder.setMovements(defaultMove);
      bot.pathfinder.setGoal(new GoalBlock(Math.floor(x), Math.floor(bot.entity.position.y), Math.floor(z)));
      angle += Math.PI / 4;
      botState.lastActivity = Date.now();
    } catch (e) {
      console.log('[CircleWalk] Error:', e.message);
    }
  }, config.movement['circle-walk'].speed);
}

function startRandomJump(bot) {
  addInterval(() => {
    if (!bot || !botState.connected || typeof bot.setControlState !== 'function') return;
    try {
      bot.setControlState('jump', true);
      setTimeout(() => {
        if (bot && typeof bot.setControlState === 'function') bot.setControlState('jump', false);
      }, 300);
      botState.lastActivity = Date.now();
    } catch (e) {
      console.log('[RandomJump] Error:', e.message);
    }
  }, config.movement['random-jump'].interval);
}

function startLookAround(bot) {
  addInterval(() => {
    if (!bot || !botState.connected) return;
    try {
      const yaw = (Math.random() * Math.PI * 2) - Math.PI;
      const pitch = (Math.random() * Math.PI / 2) - Math.PI / 4;
      bot.look(yaw, pitch, false);
      botState.lastActivity = Date.now();
    } catch (e) {
      console.log('[LookAround] Error:', e.message);
    }
  }, config.movement['look-around'].interval);
}

// ============================================================
// CUSTOM MODULES
// ============================================================

// Avoid mobs/players
// FIX: e.username only exists on players; use e.name for mobs - now handled properly
function avoidMobs(bot) {
  const safeDistance = 5;
  addInterval(() => {
    if (!bot || !botState.connected || typeof bot.setControlState !== 'function') return;
    if (commandsApi && commandsApi.isBusy()) return;
    try {
      const entities = Object.values(bot.entities).filter(e =>
        e.type === 'mob' || (e.type === 'player' && e.username !== bot.username)
      );
      for (const e of entities) {
        if (!e.position) continue;
        const distance = bot.entity.position.distanceTo(e.position);
        if (distance < safeDistance) {
          bot.setControlState('back', true);
          setTimeout(() => {
            if (bot && typeof bot.setControlState === 'function') bot.setControlState('back', false);
          }, 500);
          break;
        }
      }
    } catch (e) {
      console.log('[AvoidMobs] Error:', e.message);
    }
  }, 2000);
}

// Combat module
// FIX: attack cooldown for 1.9+ (600ms minimum between attacks)
// FIX: lock onto a target for multiple ticks instead of randomly switching every tick
// FIX: autoEat - use i.foodPoints directly (mineflayer item property) instead of broken mcData lookup
function combatModule(bot, mcData) {
  let lastAttackTime = 0;
  let lockedTarget = null;
  let lockedTargetExpiry = 0;

  // FIX: use physicsTick (not the deprecated physicTick)
  bot.on('physicsTick', () => {
    if (!bot || !botState.connected) return;
    if (!config.combat['attack-mobs']) return;

    const now = Date.now();
    // FIX: 1.9+ attack cooldown - respect at least 600ms between swings
    if (now - lastAttackTime < 620) return;

    try {
      // FIX: only pick a new target if current one is gone or lock expired
      if (lockedTarget && now < lockedTargetExpiry && bot.entities[lockedTarget.id] && lockedTarget.position) {
        const dist = bot.entity.position.distanceTo(lockedTarget.position);
        if (dist < 4) {
          bot.attack(lockedTarget);
          lastAttackTime = now;
          return;
        } else {
          lockedTarget = null;
        }
      }

      // Pick a new target
      const mobs = Object.values(bot.entities).filter(e =>
        e.type === 'mob' && e.position &&
        bot.entity.position.distanceTo(e.position) < 4
      );
      if (mobs.length > 0) {
        lockedTarget = mobs[0];
        lockedTargetExpiry = now + 3000; // stick to same mob for 3 seconds
        bot.attack(lockedTarget);
        lastAttackTime = now;
      }
    } catch (e) {
      console.log('[Combat] Error:', e.message);
    }
  });

  // FIX: autoEat - check foodPoints property on the item directly (works reliably)
  bot.on('health', () => {
    if (!config.combat['auto-eat'] || commandsApi) return; // the commands module eats instead
    try {
      if (bot.food < 14) {
        const food = bot.inventory.items().find(i => i.foodPoints && i.foodPoints > 0);
        if (food) {
          bot.equip(food, 'hand')
            .then(() => bot.consume())
            .catch(e => console.log('[AutoEat] Error:', e.message));
        }
      }
    } catch (e) {
      console.log('[AutoEat] Error:', e.message);
    }
  });
}

// Bed module
// FIX: bot.isSleeping can be stale; use a local isTryingToSleep guard to prevent double-sleep errors
// FIX: place-night was false in default settings - documentation note added
function bedModule(bot, mcData) {
  let isTryingToSleep = false;

  addInterval(async () => {
    if (!bot || !botState.connected) return;
    if (!config.beds['place-night']) return; // FIX: check flag (was always skipping before)

    try {
      const isNight = bot.time.timeOfDay >= 12500 && bot.time.timeOfDay <= 23500;

      // FIX: use local guard instead of stale bot.isSleeping
      if (isNight && !isTryingToSleep) {
        const bedBlock = bot.findBlock({
          matching: block => block.name.includes('bed'),
          maxDistance: 8
        });

        if (bedBlock) {
          isTryingToSleep = true;
          try {
            await bot.sleep(bedBlock);
            console.log('[Bed] Sleeping...');
          } catch (e) {
            // Can't sleep - maybe not night enough or monsters nearby
          } finally {
            isTryingToSleep = false;
          }
        }
      }
    } catch (e) {
      isTryingToSleep = false;
      console.log('[Bed] Error:', e.message);
    }
  }, 10000);
}

// Chat module
// FIX: wire up discord.events.chat flag
function chatModule(bot) {
  bot.on('chat', (username, message) => {
    if (!bot || username === bot.username) return;

    try {
      // FIX: send chat events to Discord if enabled
      if (config.discord && config.discord.enabled && config.discord.events && config.discord.events.chat) {
        sendDiscordWebhook(`💬 **${username}**: ${message}`, 0x7289da);
      }

      if (config.chat && config.chat.respond) {
        const lowerMsg = message.toLowerCase();
        // Skip commands, so e.g. "!say hello" or "!give shield" don't trigger a greeting.
        if (!message.startsWith('!') && (lowerMsg.includes('hello') || lowerMsg.includes('hi'))) {
          bot.chat(`Hello, ${username}!`);
        }
        if (message.startsWith('!tp ')) {
          const target = message.split(' ')[1];
          if (target) bot.chat(`/tp ${target}`);
        }
      }
    } catch (e) {
      console.log('[Chat] Error:', e.message);
    }
  });
}

// ============================================================
// CONSOLE COMMANDS
// ============================================================
const readline = require('readline');
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
});

rl.on('line', (line) => {
  if (!bot || !botState.connected) {
    console.log('[Console] Bot not connected');
    return;
  }

  const trimmed = line.trim();
  if (trimmed.startsWith('say ')) {
    bot.chat(trimmed.slice(4));
  } else if (trimmed.startsWith('cmd ')) {
    bot.chat('/' + trimmed.slice(4));
  } else if (trimmed === 'status') {
    console.log(`Connected: ${botState.connected}, Uptime: ${formatUptime(Math.floor((Date.now() - botState.startTime) / 1000))}`);
  } else if (trimmed === 'reconnect') {
    console.log('[Console] Manual reconnect requested');
    bot.end();
  } else {
    bot.chat(trimmed);
  }
});

// ============================================================
// DISCORD WEBHOOK INTEGRATION
// FIX: use Buffer.byteLength for Content-Length (handles non-ASCII usernames correctly)
// FIX: rate limiting to avoid spam when bot is flapping
// ============================================================
function sendDiscordWebhook(content, color = 0x0099ff) {
  if (!config.discord || !config.discord.enabled || !config.discord.webhookUrl || config.discord.webhookUrl.includes('YOUR_DISCORD')) return;

  // FIX: Discord rate limiting - skip if sent too recently
  const now = Date.now();
  if (now - lastDiscordSend < DISCORD_RATE_LIMIT_MS) {
    console.log('[Discord] Rate limited - skipping webhook');
    return;
  }
  lastDiscordSend = now;

  const protocol = config.discord.webhookUrl.startsWith('https') ? https : http;
  const urlParts = new URL(config.discord.webhookUrl);

  const payload = JSON.stringify({
    username: config.name,
    embeds: [{
      description: content,
      color: color,
      timestamp: new Date().toISOString(),
      footer: { text: 'Slobos AFK Bot' }
    }]
  });

  const options = {
    hostname: urlParts.hostname,
    port: 443,
    path: urlParts.pathname + urlParts.search,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // FIX: use Buffer.byteLength instead of payload.length - handles non-ASCII (e.g. usernames with accents/emoji)
      'Content-Length': Buffer.byteLength(payload, 'utf8')
    }
  };

  const req = protocol.request(options, (res) => {
    // Silent success
  });

  req.on('error', (e) => {
    console.log(`[Discord] Error sending webhook: ${e.message}`);
  });

  req.write(payload);
  req.end();
}

// ============================================================
// CRASH RECOVERY - IMMORTAL MODE
// FIX: guard against uncaughtException stacking reconnects when isReconnecting is already true
// ============================================================
process.on('uncaughtException', (err) => {
  const msg = err.message || 'Unknown';
  console.log(`[FATAL] Uncaught Exception: ${msg}`);
  botState.errors.push({ type: 'uncaught', message: msg, time: Date.now() });

  const isNetworkError = msg.includes('PartialReadError') || msg.includes('ECONNRESET') ||
    msg.includes('EPIPE') || msg.includes('ETIMEDOUT') || msg.includes('timed out') ||
    msg.includes('write after end') || msg.includes('This socket has been ended');

  if (isNetworkError) {
    console.log('[FATAL] Known network/protocol error - recovering gracefully...');
  }

  if (config.utils['auto-reconnect']) {
    clearAllIntervals();
    botState.connected = false;

    // FIX: reset isReconnecting if it was stuck, then schedule reconnect
    if (isReconnecting) {
      console.log('[FATAL] isReconnecting was stuck - resetting before crash recovery');
      isReconnecting = false;
      if (reconnectTimeoutId) {
        clearTimeout(reconnectTimeoutId);
        reconnectTimeoutId = null;
      }
    }

    setTimeout(() => {
      scheduleReconnect();
    }, isNetworkError ? 5000 : 10000);
  }
});

process.on('unhandledRejection', (reason) => {
  console.log(`[FATAL] Unhandled Rejection: ${reason}`);
  botState.errors.push({ type: 'rejection', message: String(reason), time: Date.now() });
});

process.on('SIGTERM', () => {
  console.log('[System] SIGTERM received.');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('[System] Manual stop requested. Exiting...');
  process.exit(0);
});

// ============================================================
// START THE BOT
// ============================================================
console.log('='.repeat(50));
console.log('  Minecraft AFK Bot v2.5 - Bug-Fixed Edition');
console.log('='.repeat(50));
console.log(`Server: ${serverAddress}`);
console.log(`Version: ${config.server.version}`);
console.log(`Auto-Reconnect: ${config.utils['auto-reconnect'] ? 'Enabled' : 'Disabled'}`);
console.log('='.repeat(50));

createBot();
