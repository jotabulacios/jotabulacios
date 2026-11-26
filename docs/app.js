'use strict';

const CITY = [-58.409, -34.600];
const get = (id) => document.getElementById(id);
const dateFormat = { dateStyle: 'long', timeStyle: 'short' };
const revealDateFormat = new Intl.DateTimeFormat('es-AR', dateFormat);
const settings = window.OFICINA_CONFIG;
const accessKey = 'oficina-online:' + location.pathname.replace(/index\.html$/, '') + ':' + settings?.supabaseUrl;
const returnKey = accessKey + ':organizar';
const isInvite = (value) => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const isToken = (value) => typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value);
const online = Boolean(window.supabase && settings?.supabaseUrl?.startsWith('https://')
  && settings?.supabasePublishableKey?.startsWith('sb_publishable_'));

let connectionError = '';
let client;
if (online) {
  try {
    client = window.supabase.createClient(settings.supabaseUrl, settings.supabasePublishableKey, {
      auth: { flowType: 'pkce', storageKey: accessKey + ':auth' },
    });
  } catch (error) {
    console.warn(error);
    connectionError = 'Revisá la URL y la clave pública en config.js.';
  }
}
let invite = stored(accessKey + ':invite') || '';
let token = stored(accessKey + ':token') || '';
let authSession = null;
let adminScreen = Boolean(stored(returnKey, true));
let organizer = false;
let round = null;
let busy = false;
let pollRunning = false;
let revision = 0;
let draft = [];
let candidate = null;
let newCode = '';
let confirmAction = null;
let map;
let mapReady = false;
let markers = [];

function stored(key, session = false) {
  try {
    return (session ? sessionStorage : localStorage).getItem(key);
  } catch {
    return null;
  }
}

function remember(key, value, session = false) {
  try {
    const storage = session ? sessionStorage : localStorage;
    if (value) storage.setItem(key, value);
    else storage.removeItem(key);
  } catch {
    // El juego sigue disponible mientras la pestaña permanezca abierta.
  }
}

function canViewRound() {
  return Boolean(round && (organizer || (!adminScreen && invite)));
}

function canPlay() {
  return canViewRound() && !organizer && round.phase === 'open' && !round.own;
}

function feedback(message = '', error = false) {
  get('feedback').textContent = message;
  get('feedback').dataset.error = String(error);
}

function distanceMeters([lngA, latA], [lngB, latB]) {
  const rad = (n) => n * Math.PI / 180;
  const hav = Math.sin(rad(latB - latA) / 2) ** 2 +
    Math.cos(rad(latA)) * Math.cos(rad(latB)) * Math.sin(rad(lngB - lngA) / 2) ** 2;
  return 6371008.8 * 2 * Math.asin(Math.sqrt(Math.min(1, hav)));
}

function totalPoints(pins, office) {
  return Math.round(pins.reduce((sum, pin) => sum + 100 / (1 + distanceMeters(pin, office) / 500), 0) * 100);
}

function renderPlays() {
  get('count').textContent = draft.length + ' de 5';
  get('tokens').replaceChildren(...Array.from({ length: 5 }, (_, index) => {
    const token = document.createElement('span');
    token.className = index < draft.length ? 'token used' : 'token';
    token.textContent = index + 1;
    return token;
  }));
  get('chip-list').replaceChildren(...draft.map((_, index) => {
    const row = document.createElement('li');
    row.className = 'chip-row';
    const caption = document.createElement('span');
    caption.textContent = 'Ficha ' + (index + 1);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link';
    button.textContent = 'Quitar';
    button.setAttribute('aria-label', 'Quitar ficha ' + (index + 1));
    button.disabled = busy;
    button.addEventListener('click', () => removePin(index));
    row.append(caption, button);
    return row;
  }));
  get('save').disabled = busy || draft.length !== 5 || !get('name').value.trim();
  get('undo').hidden = draft.length === 0;
  get('undo').disabled = busy || draft.length === 0;
}

function renderRanking() {
  const format = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const points = round.plays.map((play) => ({
    name: play.name,
    score: totalPoints(play.pins, round.office.point),
  })).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'es-AR'));
  get('result-label').textContent = round.office.label || 'La oficina está marcada en verde en el mapa.';
  if (!points.length) get('result-label').textContent += ' La ronda quedó sin jugadas.';
  let place = 1;
  get('ranking').replaceChildren(...points.map((entry, index) => {
    if (index && entry.score !== points[index - 1].score) place = index + 1;
    const row = document.createElement('li');
    row.className = 'rank-row';
    const rank = document.createElement('span');
    rank.textContent = place + 'º';
    const name = document.createElement('strong');
    name.textContent = entry.name;
    const score = document.createElement('span');
    score.textContent = format.format(entry.score / 100) + ' pts';
    row.append(rank, name, score);
    return row;
  }));
}

function renderCountdown() {
  refreshRevealButton();
  const countdown = get('countdown');
  countdown.hidden = !round || round.phase === 'revealed';
  if (countdown.hidden) return;

  const scheduled = Number.isFinite(round.revealAt);
  const remaining = scheduled ? Math.max(0, Math.ceil((round.revealAt - Date.now()) / 1000)) : 0;
  let state = 'pending';
  if (scheduled) {
    if (remaining === 0) state = 'elapsed';
    else if (remaining <= 10) state = 'final';
    else state = 'ticking';
  }
  const heading = { elapsed: 'Llegó el momento', final: 'Faltan segundos' }[state] || 'La revelación';
  const message = {
    pending: 'La fecha se anunciará pronto.',
    ticking: scheduled ? revealDateFormat.format(round.revealAt) : '',
    final: 'La ubicación sigue en secreto.',
    elapsed: 'En breve se revelará la ubicación real.',
  }[state];
  countdown.dataset.state = state;
  if (get('countdown-title').textContent !== heading) get('countdown-title').textContent = heading;
  if (get('countdown-message').textContent !== message) get('countdown-message').textContent = message;
  get('clock').hidden = !scheduled;
  if (!scheduled) return;
  get('days').textContent = String(Math.floor(remaining / 86400)).padStart(2, '0');
  get('hours').textContent = String(Math.floor(remaining / 3600) % 24).padStart(2, '0');
  get('minutes').textContent = String(Math.floor(remaining / 60) % 60).padStart(2, '0');
  get('seconds').textContent = String(remaining % 60).padStart(2, '0');
}

function syncRevealDateField() {
  const scheduled = Number.isFinite(round.revealAt);
  get('remove-date').hidden = !scheduled;
  if (!scheduled) {
    get('reveal-date').value = '';
    return;
  }
  const date = new Date(round.revealAt);
  const localTime = new Date(round.revealAt - date.getTimezoneOffset() * 60000);
  get('reveal-date').value = localTime.toISOString().slice(0, 16);
}

function marker(point, label, kind, hint, onClick) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'pin' + (kind ? ' ' + kind : '');
  element.textContent = label;
  element.title = hint;
  element.setAttribute('aria-label', hint);
  element.disabled = !onClick;
  if (onClick) {
    element.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
  }
  const options = kind === 'office'
    ? { element, anchor: 'bottom', offset: [0, -18] }
    : { element };
  markers.push(new maplibregl.Marker(options).setLngLat(point).addTo(map));
}

function appendPin(point) {
  if (busy || !canPlay()) return;
  if (draft.length >= 5) {
    feedback('Ya colocaste las cinco fichas. Podés quitar alguna para cambiar tu jugada.');
    return;
  }
  draft.push(point);
  feedback();
  render();
}

function removePin(index) {
  draft.splice(index, 1);
  feedback();
  render();
}

function ask(title, message, label, action) {
  get('confirm-title').textContent = title;
  get('confirm-text').textContent = message;
  get('confirm-action').textContent = label;
  confirmAction = action;
  get('confirm-dialog').returnValue = 'cancel';
  get('confirm-dialog').showModal();
}

function fitResult() {
  if (!mapReady || round?.phase !== 'revealed' || !canViewRound()) return;
  const bounds = new maplibregl.LngLatBounds(round.office.point, round.office.point);
  round.plays.forEach((play) => play.pins.forEach((point) => bounds.extend(point)));
  map.fitBounds(bounds, { padding: 66, maxZoom: 15, duration: 0 });
}


const errors = {
  invitacion: 'El código no es válido o fue reemplazado. Pedile el código vigente a Klaus.',
  organizador: 'Esta cuenta de GitHub todavía no tiene acceso de organizador.',
  nombre: 'Ese nombre ya tiene una jugada. Si es otra persona, agregá su apellido.',
  jugada: 'Revisá el nombre y las cinco fichas.',
  cerrada: 'Las apuestas ya se cerraron.',
  ronda: 'Cambió la ronda. Volvé a revisar su estado.',
  fase: 'Esta acción no está disponible en el estado actual de la ronda.',
  fecha: 'Ingresá una fecha y hora válidas.',
  ubicacion: 'Marcá la ubicación en el mapa y revisá la dirección.',
  anticipada: 'Esperá a que termine la cuenta regresiva para revelar.',
};

async function rpc(name, params) {
  const { data, error } = await client.rpc(name, params);
  if (error) throw error;
  return data;
}

function setRound(data) {
  const nextRound = { ...data, revealAt: data.revealAt ? Date.parse(data.revealAt) : null };
  const previous = round;
  const changedRound = previous?.id !== nextRound.id;
  if (previous && JSON.stringify(previous) === JSON.stringify(nextRound)) return;

  round = nextRound;
  if (changedRound || round.phase !== 'open' || round.own) draft = [];
  if (organizer) {
    if (changedRound || round.phase !== 'closed') {
      candidate = null;
      get('office-name').value = '';
    }
    if (changedRound || previous?.revealAt !== round.revealAt) syncRevealDateField();
  }

  render();
  if (round.phase === 'revealed' && (changedRound || previous?.phase !== 'revealed')) fitResult();
}

function forgetInvite() {
  invite = '';
  remember(accessKey + ':invite', '');
}

async function refresh() {
  const checkRevision = revision;
  const isAdmin = adminScreen;
  if (!client || (isAdmin ? !authSession : !isInvite(invite))) return;

  const data = await rpc('oficina_estado', {
    p_codigo: isAdmin ? null : invite,
    p_token: !isAdmin && isToken(token) ? token : null,
    p_admin: isAdmin,
  });
  if (checkRevision !== revision) return;

  organizer = isAdmin && !data.error;
  if (data.error) {
    if (data.error === 'invitacion') forgetInvite();
    round = null;
    render();
    feedback(errors[data.error] || 'No pudimos cargar la ronda.', true);
    return;
  }
  setRound(data);
}

async function poll() {
  if (document.hidden || busy || pollRunning) return;
  pollRunning = true;
  try {
    await refresh();
  } catch (error) {
    console.warn(error);
  } finally {
    pollRunning = false;
  }
}

async function run(action) {
  if (!client || busy) return;
  revision++;
  busy = true;
  render();
  feedback();
  try {
    await action();
  } catch (error) {
    console.warn(error);
    feedback('No pudimos conectar con el juego. Revisá la conexión y volvé a intentar.', true);
  } finally {
    busy = false;
    render();
  }
}

function renderMap() {
  if (!mapReady) return;
  markers.forEach((item) => item.remove());
  markers = [];
  let note = 'Entrá a la ronda para jugar';
  if (!canViewRound()) {
    get('map-note').textContent = note;
    map.getCanvas().style.cursor = '';
    return;
  }
  if (round.phase === 'revealed') {
    const groups = new Map();
    for (const play of round.plays) {
      for (const point of play.pins) {
        const key = point.join(',');
        if (!groups.has(key)) groups.set(key, { point, names: [] });
        groups.get(key).names.push(play.name);
      }
    }
    for (const { point, names } of groups.values()) {
      marker(point, String(names.length), '', names.join(', '));
    }
    marker(round.office.point, 'Oficina', 'office', round.office.label || 'Ubicación real');
    note = 'Verde · oficina | Violeta · fichas';
  } else if (organizer) {
    if (candidate) marker(candidate, 'Ubicación elegida', 'candidate', 'Ubicación elegida');
    note = 'Las jugadas se muestran al revelar la oficina';
    if (round.phase === 'closed') {
      note = candidate ? 'Tocá otro punto para ajustar la ubicación' : 'Marcá dónde queda la oficina';
    }
  } else {
    const pins = round.own?.pins || draft;
    const groups = new Map();
    pins.forEach((point, index) => {
      const key = point.join(',');
      if (!groups.has(key)) groups.set(key, { point, numbers: [] });
      groups.get(key).numbers.push(index + 1);
    });
    for (const { point, numbers } of groups.values()) {
      const label = numbers.length === 1 ? String(numbers[0]) : numbers.length + '×';
      if (canPlay()) marker(point, label, '', 'Sumar una ficha en este punto', () => appendPin(point));
      else marker(point, label, '', 'Tus fichas ' + numbers.join(', '));
    }
    if (round.own) note = 'En violeta, tu jugada guardada';
    else if (round.phase === 'closed') note = 'Apuestas cerradas · esperando la revelación';
    else note = draft.length < 5 ? 'Tocá el mapa para colocar una ficha' : 'Cinco fichas colocadas';
  }
  get('map-note').textContent = note;
  map.getCanvas().style.cursor = (canPlay() || (organizer && round.phase === 'closed')) ? 'crosshair' : '';
}

function refreshRevealButton() {
  if (!organizer || !round) return;
  const waiting = Number.isFinite(round.revealAt) && round.revealAt > Date.now();
  get('reveal').disabled = busy || !candidate || !get('office-name').value.trim() || waiting;
  get('reveal').textContent = waiting ? 'Disponible al terminar la cuenta regresiva' : 'Revelar ubicación';
}

function render() {
  const phase = canViewRound() ? round.phase : null;
  const admin = organizer && Boolean(phase);
  const own = !admin && phase && round.own && phase !== 'revealed';
  const onHold = !admin && phase === 'closed' && !own;
  get('status').textContent = {
    open: 'Apuestas abiertas', closed: 'Apuestas cerradas', revealed: 'Oficina revelada',
  }[phase] || 'Ronda privada';
  get('mode').textContent = adminScreen ? 'Volver al juego' : 'Organizar ronda';
  get('mode').disabled = busy;
  get('gate').hidden = Boolean(phase);
  get('gate-title').textContent = adminScreen ? 'Acceso de organizador' : 'Entrá a la ronda';
  get('gate-help').textContent = !client
    ? connectionError || 'La versión multijugador se activa al conectar Supabase en config.js.'
    : adminScreen ? 'Entrá con la cuenta de GitHub autorizada para organizar el juego.'
      : 'Usá el código que te pasó el equipo.';
  get('join-form').hidden = !client || adminScreen;
  get('join-form').querySelector('button').disabled = busy;
  get('login-actions').hidden = !client || !adminScreen || Boolean(authSession);
  get('login').disabled = busy;
  get('play-panel').hidden = !canPlay();
  get('own-panel').hidden = !own;
  if (own) get('own-message').textContent = round.own.name + ', tus cinco fichas ya están en juego. El ranking se verá al revelar la oficina.';
  get('manage-panel').hidden = !admin && !onHold;
  get('manage-panel').querySelector('h2').textContent = admin ? 'Organizar ronda' : 'Ronda cerrada';
  get('manage-help').textContent = admin
    ? {
      open: 'Dejá que el equipo ponga sus fichas. Cerrá las apuestas cuando llegue el momento de revelar.',
      closed: 'Ingresá la dirección y marcá el punto exacto en el mapa.',
      revealed: 'La ubicación y el ranking ya están disponibles.',
    }[phase]
    : 'El resultado aparecerá cuando se revele la ubicación.';
  get('submission-count').hidden = !admin;
  if (admin) get('submission-count').textContent = round.count + (round.count === 1 ? ' jugada confirmada' : ' jugadas confirmadas');
  get('result-panel').hidden = phase !== 'revealed';
  get('close-round').hidden = !admin || phase !== 'open';
  get('close-round').disabled = busy;
  get('office-field').hidden = !admin || phase !== 'closed';
  get('reveal').hidden = !admin || phase !== 'closed';
  get('reset').hidden = !admin || phase === 'open';
  get('reset').disabled = busy;
  get('reveal-date-form').hidden = !admin || phase === 'revealed';
  get('reveal-date-form').querySelector('button').disabled = busy;
  get('remove-date').disabled = busy;
  get('admin-tools').hidden = !admin;
  get('admin-session').hidden = !adminScreen || !authSession;
  get('logout').disabled = busy;
  get('player-session').hidden = !phase || admin;
  get('leave').disabled = busy;
  get('invite-status').textContent = round?.invitesOpen
    ? 'Hay un código vigente para la ronda.'
    : 'Generá un código y compartilo con el equipo junto al link.';
  get('generate-invite').textContent = round?.invitesOpen ? 'Cambiar código' : 'Generar código';
  get('generate-invite').disabled = busy;
  get('invite-result').hidden = !admin || !newCode;
  get('invite-output').value = newCode;
  renderPlays();
  if (phase === 'revealed') renderRanking();
  renderCountdown();
  renderMap();
}

function enterScreen(isAdmin) {
  adminScreen = isAdmin;
  remember(returnKey, isAdmin ? '1' : '', true);
  organizer = false;
  round = null;
  draft = [];
  candidate = null;
  newCode = '';
  get('name').value = '';
  return refresh();
}

async function adminAction(action, params = {}) {
  if (!organizer || !round) return false;
  const data = await rpc('oficina_organizar', { p_ronda: round.id, p_accion: action, p_datos: params });
  if (data.error) {
    if (['ronda', 'fase', 'organizador'].includes(data.error)) await refresh();
    feedback(errors[data.error] || 'No pudimos guardar el cambio.', true);
    return false;
  }
  if (data.invite) {
    newCode = data.invite;
    await refresh();
  } else {
    if (action === 'reiniciar') newCode = '';
    setRound(data);
  }
  return true;
}

get('name').addEventListener('input', renderPlays);
get('office-name').addEventListener('input', refreshRevealButton);
get('undo').addEventListener('click', () => removePin(draft.length - 1));
get('mode').addEventListener('click', () => {
  if (!client) {
    adminScreen = !adminScreen;
    render();
    return;
  }
  void run(() => enterScreen(!adminScreen));
});

get('join-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const code = get('invite-input').value.trim().toLowerCase();
  if (!isInvite(code)) {
    feedback('Ingresá el código de 32 caracteres que te pasó el equipo.', true);
    return;
  }
  void run(async () => {
    if (!isToken(token)) {
      token = crypto.randomUUID();
      remember(accessKey + ':token', token);
    }
    const data = await rpc('oficina_estado', { p_codigo: code, p_token: token, p_admin: false });
    if (data.error) {
      feedback(errors[data.error] || 'No pudimos validar el código.', true);
      return;
    }
    invite = code;
    remember(accessKey + ':invite', invite);
    get('invite-input').value = '';
    setRound(data);
  });
});

get('leave').addEventListener('click', () => void run(async () => {
  forgetInvite();
  await enterScreen(false);
}));

get('login').addEventListener('click', () => void run(async () => {
  remember(returnKey, '1', true);
  const { error } = await client.auth.signInWithOAuth({
    provider: 'github',
    options: { redirectTo: location.origin + location.pathname },
  });
  if (error) throw error;
}));

get('logout').addEventListener('click', () => void run(async () => {
  const { error } = await client.auth.signOut({ scope: 'local' });
  if (error) throw error;
  authSession = null;
  await enterScreen(false);
}));

get('play-panel').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!canPlay() || draft.length !== 5) return;
  const name = get('name').value.trim().replace(/\s+/g, ' ').normalize('NFC');
  if (!name) return;
  void run(async () => {
    const data = await rpc('oficina_jugar', {
      p_codigo: invite, p_ronda: round.id, p_token: token, p_nombre: name, p_fichas: draft,
    });
    if (data.error) {
      if (['cerrada', 'ronda', 'invitacion'].includes(data.error)) await refresh();
      feedback(errors[data.error] || 'No pudimos guardar tu jugada.', true);
      return;
    }
    get('name').value = '';
    setRound(data);
    feedback('Confirmamos tu jugada.');
  });
});

get('reveal-date-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const date = new Date(get('reveal-date').value);
  if (!Number.isFinite(date.getTime())) {
    feedback(errors.fecha, true);
    return;
  }
  void run(async () => {
    if (await adminAction('fecha', { date: date.toISOString() })) feedback('Guardamos la fecha de la revelación.');
  });
});

get('remove-date').addEventListener('click', () => void run(async () => {
  if (await adminAction('fecha', { date: null })) feedback('La ronda quedó sin fecha de revelación.');
}));

get('confirm-dialog').addEventListener('close', (event) => {
  const action = confirmAction;
  confirmAction = null;
  if (event.target.returnValue === 'confirm' && action) void run(action);
});

get('close-round').addEventListener('click', () => {
  ask('¿Cerrar las apuestas?', 'El equipo dejará de poder confirmar jugadas.', 'Cerrar apuestas', () => adminAction('cerrar'));
});

get('reveal').addEventListener('click', () => {
  const label = get('office-name').value.trim();
  if (!candidate || !label) return;
  const office = { point: candidate, label };
  ask('¿Revelar la oficina?', 'La gente con el código verá la oficina, las fichas y el ranking en el mismo link.', 'Revelar oficina', () => adminAction('revelar', office));
});

get('reset').addEventListener('click', () => {
  ask('¿Empezar una ronda nueva?', 'Se borrarán las jugadas y el resultado de la ronda actual. El código anterior dejará de funcionar.', 'Borrar ronda', () => adminAction('reiniciar'));
});

get('generate-invite').addEventListener('click', () => {
  if (round?.invitesOpen) {
    ask('¿Cambiar el código?', 'El código anterior dejará de servir. Las jugadas guardadas seguirán en la ronda.', 'Cambiar código', () => adminAction('codigo'));
  } else {
    void run(() => adminAction('codigo'));
  }
});

get('copy-invite').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(newCode);
    feedback('Código copiado.');
  } catch {
    get('invite-output').select();
    feedback('Copiá el código seleccionado.');
  }
});

async function initialize() {
  if (!client) return;
  await run(async () => {
    const { data, error } = await client.auth.getSession();
    if (error && adminScreen) throw error;
    authSession = data?.session || null;
    await refresh();
  });
}

function startMap() {
  try {
    map = new maplibregl.Map({
      container: 'map',
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: CITY,
      zoom: 12.1,
      dragRotate: false,
      touchPitch: false,
      cooperativeGestures: true,
      attributionControl: { compact: true },
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    const mapTimer = setTimeout(() => {
      get('map-note').textContent = 'El mapa no cargó. Revisá la conexión y recargá la página.';
      get('map-note').classList.add('error');
    }, 12000);
    map.once('load', () => {
      clearTimeout(mapTimer);
      mapReady = true;
      get('map-note').classList.remove('error');
      renderMap();
      fitResult();
    });
    map.on('click', ({ lngLat }) => {
      if (!mapReady || busy) return;
      const { lng, lat } = lngLat.wrap();
      const point = [Number(lng.toFixed(6)), Number(lat.toFixed(6))];
      if (organizer && round?.phase === 'closed') {
        candidate = point;
        feedback();
        render();
      } else if (canPlay()) {
        appendPin(point);
      }
    });
  } catch (error) {
    console.warn('No se pudo cargar el mapa.', error);
    get('map-note').textContent = 'El mapa no está disponible. Revisá la conexión y abrí el archivo en un navegador actualizado.';
    get('map-note').classList.add('error');
  }
}

render();
startMap();
void initialize();
setInterval(renderCountdown, 1000);
setInterval(poll, 5000);
document.addEventListener('visibilitychange', poll);
